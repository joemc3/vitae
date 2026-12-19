import asyncio
import copy
import logging
import os
import shutil
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse
from weakref import WeakValueDictionary

from arq.connections import RedisSettings
from sqlalchemy import case, func, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm.attributes import flag_modified
from sqlalchemy.orm.exc import StaleDataError

from app.config import settings
from app.logging_setup import configure_app_logging
from app.models.document import Document
from app.models.job_posting import JobPosting
from app.models.profile import Profile
from app.models.resume import Resume
from app.models.site import Site
from app.services import content_rules, document_scope, output_content
from app.services.document_parser import parse_document
from app.services.job_errors import (
    DOCUMENT_FAILED,
    RESUME_FAILED,
    SITE_FAILED,
    JobError,
    reason_for,
)
from app.services.llm_service import LLMError, NoModelConfigured, resolve_model
from app.services.profile_tailor import tailor_profile
from app.services.public_files import (
    photo_name,
    publish_general_resume,
    publish_pages,
    publish_photo,
    remove_deleted_sites,
    remove_files_of_deleted_site,
    settle_published_resumes,
)
from app.services.resume_service import GENERAL_FOLDER, has_public_resume, resume_pdf_path
from app.services.site_generator import build_input_json, cleanup_generation_dir, run_generator, write_input_file
from app.services.resume_generator import (
    build_general_prompt,
    build_targeted_prompt,
    build_trim_prompt,
    content_from_answer,
    parse_resume_content,
    render_resume_html,
    render_pdf,
    count_pdf_pages,
    stored_content,
    only_from_source,
    with_only_source,
)

configure_app_logging()
logger = logging.getLogger(__name__)

# How long a job may run. Each job ends itself at its own limit, so that it can record
# why: arq cancels a job past `job_timeout` and leaves the row as it was. A site's
# limit counts the wait for another build of the same site. (`next build` has its own,
# in app.services.site_generator.) Two scope calls, two tailoring calls and a build are 25 minutes;
# a test holds the sum.
SITE_SECONDS = 30 * 60
# Two scope calls (document_scope.SCOPE_TIMEOUT_SECONDS) and three resume calls, one render
# in between: 16 minutes and a little; a test holds the sum.
RESUME_SECONDS = 20 * 60
# One call that writes, or trims, the resume.
RESUME_CALL_SECONDS = 120
DOCUMENT_SECONDS = 10 * 60
# A new PDF from stored text: no AI, one render. The wait for another render of the same resume counts.
RENDER_SECONDS = 120


def get_redis_settings() -> RedisSettings:
    parsed = urlparse(settings.redis_url)
    return RedisSettings(
        host=parsed.hostname or "localhost",
        port=parsed.port or 6379,
        password=parsed.password,
    )


async def startup(ctx):
    # hide_parameters: as in database.make_engine, no profile in the text of a database error.
    engine = create_async_engine(settings.database_url, hide_parameters=True)
    ctx["engine"] = engine
    ctx["session_factory"] = async_sessionmaker(engine, expire_on_commit=False)
    for tidy in (remove_deleted_sites, settle_published_resumes):
        try:
            await tidy(ctx["session_factory"])
        except Exception as e:
            # Not worth keeping the worker down: the next start tries again.
            logger.error(f"{tidy.__name__} failed: {type(e).__name__}: {e}")
    logger.info("Worker started")


async def shutdown(ctx):
    if "engine" in ctx:
        await ctx["engine"].dispose()
    logger.info("Worker shut down")


# A job cancelled by the worker's shutdown (a deploy) is run again by arq, so a plain
# CancelledError leaves the row alone. Only our own time limit, which arq does not
# repeat, ends a row as failed.


async def _end_row(session_factory, model, row_id, states: tuple[str, ...], reason: str) -> None:
    """Mark a row failed from one of `states`, in a session of its own (the job's may be cut mid-query)."""
    try:
        async with session_factory() as session:
            await session.execute(
                update(model)
                .where(model.id == row_id, model.status.in_(states))
                .values(status="failed", error_message=reason)
            )
            await session.commit()
    except Exception as e:
        # The API ends rows nobody finishes (app.services.job_queue.fail_overdue).
        logger.error(f"Could not record the failure of {model.__tablename__} {row_id}: {type(e).__name__}: {e}")


async def parse_document_job(ctx, doc_id: str):
    try:
        async with asyncio.timeout(DOCUMENT_SECONDS):
            await _parse_document(ctx, doc_id)
    except TimeoutError:
        logger.error(f"Parsing document {doc_id} took more than {DOCUMENT_SECONDS // 60} minutes")
        await _end_row(
            ctx["session_factory"],
            Document,
            uuid.UUID(doc_id),
            ("processing",),
            f"Reading the file took more than {DOCUMENT_SECONDS // 60} minutes and was stopped. "
            "Delete it and upload it again; if it happens again, try a smaller file.",
        )


async def _parse_document(ctx, doc_id: str):
    session_factory = ctx["session_factory"]
    async with session_factory() as session:
        result = await session.execute(
            select(Document).where(Document.id == uuid.UUID(doc_id))
        )
        document = result.scalar_one_or_none()
        if document is None:
            logger.error(f"Document {doc_id} not found")
            return

        try:
            full_path = str(Path(settings.upload_dir) / document.file_path)
            parsed_text = await asyncio.to_thread(parse_document, full_path, document.content_type)
            document.parsed_text = parsed_text
            document.status = "completed"
            logger.info(f"Parsed document {doc_id}: {len(parsed_text)} chars")
        except Exception as e:
            logger.error(f"Failed to parse document {doc_id}: {e}")
            document.status = "failed"
            # Named, so a list of failures says which file each reason belongs to.
            document.error_message = f"{document.filename}: {reason_for(e, DOCUMENT_FAILED)}"

        try:
            await session.commit()
        except Exception as e:
            # The parsed text could not be stored: record the failure rather than
            # leaving the document "processing" for ever.
            logger.error(f"Failed to store parsed document {doc_id}: {type(e).__name__}")
            await session.rollback()
            document = (
                await session.execute(select(Document).where(Document.id == uuid.UUID(doc_id)))
            ).scalar_one()
            document.status = "failed"
            document.parsed_text = None
            document.error_message = "The document's text could not be stored."
            await session.commit()


# One lock per site being generated, gone again when no job holds it.
_site_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()

SITE_TOO_LONG = (
    "The site was not finished after 30 minutes, the wait for other builds included, and was stopped. "
    "Press Retry; if it happens again, the server's log has the details."
)
SITE_NEVER_STARTED = (
    "This site waited more than 30 minutes behind other builds and was never started. "
    "Press Retry."
)
SITE_ANSWER_UNUSABLE = (
    "The AI's answer could not be read in full, so nothing was published. "
    "Press Retry; if it happens again, the server's log has the details."
)
POSTING_DELETED = (
    "The job posting this site was made for has been deleted, so it cannot be built. "
    "Delete the site and make a new one for another posting."
)
# The same for a site that has a text: Retry publishes that one, so nobody should delete it.
POSTING_DELETED_HAS_TEXT = (
    "The job posting this site was made for has been deleted, so its text cannot be written anew. "
    "Press Retry to publish the text it has."
)


@dataclass
class _SiteRun:
    site_id: uuid.UUID
    holding: bool = False
    output_path: str | None = None


async def generate_site_job(ctx, site_id: str):
    run = _SiteRun(uuid.UUID(site_id))
    try:
        try:
            async with asyncio.timeout(SITE_SECONDS):
                # A portfolio can be regenerated while it is being generated. The second job
                # waits here before it touches the row or the site's files, and the row stays
                # `queued`.
                async with _site_locks.setdefault(site_id, asyncio.Lock()):
                    run.holding = True
                    await _generate_site(ctx, run)
        except TimeoutError:
            logger.error(f"Site {site_id} ran out of time ({'building' if run.holding else 'waiting'})")
            # Holding the lock the row says `generating`; still waiting, `queued`. Moving
            # only that state keeps a row that has been requested again as it is.
            await _end_row(
                ctx["session_factory"],
                Site,
                run.site_id,
                ("generating",) if run.holding else ("queued",),
                SITE_TOO_LONG if run.holding else SITE_NEVER_STARTED,
            )
    finally:
        # Whatever happened, and after the last write. The API commits a deletion before
        # it removes the folder, so one of the two always comes second.
        if run.output_path:
            await remove_files_of_deleted_site(ctx["session_factory"], run.site_id, run.output_path)


def _site_ending(site: Site) -> str:
    """What a person can do with a site whose making ended, for the sentences of `document_scope`."""
    if site.type == "portfolio":
        return "Regenerate the portfolio"
    return "Make the site again" if site.content is not None else "Delete this site and make a new one"


async def _finish_site(session, site_id: uuid.UUID, status: str, **values) -> None:
    """Record how a generation ended, unless the site has been requested again since.

    Then the row says `queued` for the job that is waiting, and it has to stay so: the
    admin app stops asking once it sees a site that is done.
    """
    await session.execute(
        update(Site).where(Site.id == site_id, Site.status == "generating").values(status=status, **values)
    )


async def _store_site_content(session, site_id: uuid.UUID, content: dict, tailored: bool | None, read_at) -> bool:
    """Store the text that has just become public, keeping the old one as a version when it cannot be had again.

    Called by `_publish_site`, in the transaction that holds the row's lock and has just copied the
    pages into the public folder, so that the stored text is what visitors see, or the app would show
    one text and say it is another. The status is not touched; `_finish_site` does that. The old
    text is kept when the person saved changes to it (`content_saved_at`) or when it was a
    model's (another build would give another answer: a tailored site, or a portfolio made from
    chosen documents). A portfolio nobody edited is only the profile, which has its own versions.
    False when the row is gone.

    Only a job that builds from the profile comes here. `_publish_site` has already refused a row that
    says it is built from its text (a saved text waits to be published): this job's own text must
    not replace it. The same check is made again here, for any other caller.
    """
    site = (
        await session.execute(
            select(Site).where(Site.id == site_id).with_for_update().execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if site is None:
        await session.rollback()
        return False
    if site.build_from == "content" and site.content is not None:
        logger.info(f"Site {site_id}: a saved text is waiting to be published; this build's own is not stored")
        await session.rollback()
        return True
    old = site.content
    # `tailored` says a model wrote the text: a tailored targeted site, or a portfolio made from chosen documents.
    made_by_a_model = bool(site.tailored)
    if old is not None and old != content and (site.content_saved_at is not None or made_by_a_model):
        await output_content.keep_version(session, site, old, "again")
    site.generated_at = read_at
    site.tailored = tailored
    site.content = content
    site.revision = site.revision + 1
    site.content_saved_at = None
    await session.commit()
    return True


async def _still_this_making(
    session, run: _SiteRun, site_id: uuid.UUID, began_with, from_content: bool, lock: bool = False
) -> bool:
    """Whether the row still is the making this job began: it exists, its choice is the one the job
    began with and, for a build from the text, it still says it is built from the text.

    The same choice, or none and none, goes on. A build from the text that finds the row built from
    the profile again must not go on even with the same choice: the text it holds may be an older
    one than the person's last request wants public, and that request has a job of its own. With
    `lock` the row is locked and stays so until the caller's transaction ends. When it is not, the
    transaction is ended here, so that nothing stays open or locked.
    """
    query = select(Site.documents, Site.build_from).where(Site.id == site_id)
    found = (await session.execute(query.with_for_update() if lock else query)).first()
    if found is None:
        await session.rollback()
        logger.info(f"Site {run.site_id} was deleted while it was made; nothing is published")
        return False
    if found[0] != began_with:
        await session.rollback()
        logger.info(f"Site {run.site_id} was asked for again with another choice; this build is not published")
        return False
    if from_content and found[1] != "content":
        await session.rollback()
        logger.info(f"Site {run.site_id} was asked for again while its text was published; this build is not published")
        return False
    return True


async def _publish_site(
    session, run: _SiteRun, site_id, began_with, from_content: bool, built: Path, public: Path,
    content: dict, tailored: bool | None, read_at,
) -> bool:
    """Make a finished build public, in one transaction that holds the site's row. False: nothing was published.

    Nothing is published when the row is gone, when its choice is not the one this job began with, when
    a build from the text finds the row built from the profile again, or, for a build from the profile,
    when the row says `content` with a text there: a saved text waits to be published. The request that
    changed the row has a job of its own, or the row ended and says so. Otherwise the pages are copied
    into the public folder with the lock held and, for a build from the profile, the text is stored
    before the transaction ends.
    """
    if not await _still_this_making(session, run, site_id, began_with, from_content, lock=True):
        return False
    site = (
        await session.execute(select(Site).where(Site.id == site_id).execution_options(populate_existing=True))
    ).scalar_one()
    if not from_content and site.build_from == "content" and site.content is not None:
        await session.rollback()
        logger.info(f"Site {run.site_id}: a saved text is waiting to be published; this build is not")
        return False
    await asyncio.to_thread(publish_pages, built, public)
    if from_content:
        # Nothing to store: the pages now show the text that is stored.
        await session.commit()
        return True
    return await _store_site_content(session, site_id, content, tailored, read_at)


async def _shielded(work):
    """Run `work` to its end even when this job is cancelled meanwhile, then let the cancellation through.

    The copy into the public folder runs in a thread that nothing can stop, and the text is stored
    with it: the public pages and the stored text must never differ, and no thread may go on copying
    after the job has ended the row.
    """
    task = asyncio.ensure_future(work)
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        while not task.done():
            try:
                await asyncio.wait({task})
            except asyncio.CancelledError:
                pass
        if not task.cancelled() and task.exception() is not None:
            logger.error(f"Publishing failed after its job was ended: {type(task.exception()).__name__}")
        raise


async def _generate_site(ctx, run: _SiteRun):
    session_factory = ctx["session_factory"]
    async with session_factory() as session:
        # The site may have been deleted since the job was queued, or ended as failed by
        # the API (nobody was working on it): then there is nothing to do.
        claimed = await session.execute(
            update(Site)
            .where(Site.id == run.site_id, Site.status.in_(("queued", "generating")))
            .values(status="generating")
        )
        await session.commit()
        if claimed.rowcount == 0:
            logger.info(f"Site {run.site_id} is gone or already ended; nothing to generate")
            return
        site = await session.get(Site, run.site_id)
        if site is None:
            return
        run.output_path = site.output_path

        try:
            from_content = site.build_from == "content" and site.content is not None
            # The choice this job began with: a request that replaces it while the job runs is a
            # different making, and this one must not publish what the person has just taken out.
            began_with = copy.deepcopy(site.documents)
            job_posting_dict = None
            tailored: bool | None = None

            if from_content:
                # What the person saved is published as it is: no model, and the stored text is
                # never touched. The profile is read for its photo only; a posting that is gone
                # stops nothing, its line is left off.
                photo_path = (
                    await session.execute(select(Profile.photo_path).where(Profile.id == site.profile_id))
                ).scalar_one()
                content = content_rules.normalise("site", site.content)
                await session.commit()
                if site.type == "targeted" and site.job_posting_id:
                    found = (
                        await session.execute(
                            select(JobPosting.title, JobPosting.company).where(JobPosting.id == site.job_posting_id)
                        )
                    ).first()
                    if found is not None:
                        job_posting_dict = {"title": found.title, "company": found.company}
            else:
                # The site shows the profile as it is now. A change made while it is built is newer
                # than the site, so this moment, not the end of the build, is its date. By the
                # database's clock, which also dates the profile's changes. The read and the
                # clock go together under a short share lock: an edit being saved holds the row
                # until it commits, so this reads that edit, and its date is before ours. The
                # lock is let go at once: never held over the AI call or the build.
                result = await session.execute(
                    select(Profile)
                    .where(Profile.id == site.profile_id)
                    .with_for_update(read=True)
                    .execution_options(populate_existing=True)
                )
                profile = result.scalar_one()
                read_at = (await session.execute(select(func.clock_timestamp()))).scalar_one()
                profile_data = copy.deepcopy(profile.data)
                photo_path = profile.photo_path
                await session.commit()

                chosen = began_with is not None

                # A targeted site needs its posting, looked for before any call is paid.
                if site.type == "targeted":
                    job_posting = None
                    if site.job_posting_id:
                        result = await session.execute(
                            select(JobPosting).where(JobPosting.id == site.job_posting_id)
                        )
                        job_posting = result.scalar_one_or_none()
                    if job_posting is None:
                        # Building it from the whole profile would publish what was meant to be tailored.
                        raise JobError(POSTING_DELETED if site.content is None else POSTING_DELETED_HAS_TEXT)
                    job_posting_dict = {
                        "title": job_posting.title,
                        "company": job_posting.company,
                        "description": job_posting.description,
                        "requirements": job_posting.requirements,
                    }

                # With a choice the site is made by a model or not at all: never from the whole
                # profile, which is public at once. Without one, a targeted site is tailored with
                # the user's chosen model and, with none set up, built from the untailored profile.
                # A portfolio whose source is there already (a Retry) has nothing left to ask a model.
                model = None
                if chosen:
                    if site.source is None or site.type == "targeted":
                        model = await resolve_model(session, site.user_id)
                elif site.type == "targeted":
                    try:
                        model = await resolve_model(session, site.user_id)
                    except NoModelConfigured:
                        model = None

                basis = profile_data
                if chosen:
                    if site.source is None:
                        ending = _site_ending(site)
                        documents = await document_scope.texts(
                            session, site.user_id, began_with, gone=document_scope.site_documents_deleted(ending)
                        )
                        words = document_scope.site_words(ending, SITE_ANSWER_UNUSABLE)
                        source = await document_scope.scope(session, site.user_id, model, profile_data, documents, words)
                        left_out = document_scope.left_out(profile_data, source, documents)
                        # Kept at once, so that a job run again (a Retry, or arq after a restart) does not
                        # pay twice. Only while the row is still this making: asked for again, taken
                        # over or deleted meanwhile, this source would be written into the row of
                        # another request, and the next job would build from the wrong documents.
                        kept = await session.execute(
                            update(Site)
                            .where(
                                Site.id == site.id,
                                Site.status == "generating",
                                Site.build_from == "profile",
                                Site.documents == began_with,
                            )
                            .values(source=source, source_read_at=read_at, left_out=left_out)
                            .execution_options(synchronize_session=False)
                        )
                        if kept.rowcount == 0:
                            await session.rollback()
                            logger.info(f"Site {run.site_id} was asked for again or ended while its documents were read; nothing built")
                            return
                        await session.commit()
                    else:
                        # What an earlier run of this making kept, with its own date: a profile edit
                        # made since then leaves a portfolio out of date.
                        # Its contact details are today's: a phone number removed since is not published.
                        source = document_scope.with_contact(copy.deepcopy(site.source), profile_data)
                        read_at = site.source_read_at
                    basis = source

                # For targeted sites, tailor what the site is made from.
                if site.type == "targeted":
                    tailored = model is not None
                    if model is not None:
                        # Without a choice, the call is as it always was.
                        held = {"only": True} if chosen else {}
                        profile_data = await tailor_profile(
                            profile_data=basis,
                            job_posting=job_posting_dict,
                            model=model,
                            user_id=site.user_id,
                            db=session,
                            **held,
                        )
                        if chosen:
                            profile_data, made_up = only_from_source(
                                profile_data, basis, job_posting_dict["company"], kind="site"
                            )
                            if made_up:
                                logger.warning(
                                    f"Site {run.site_id}: {made_up} things in the model's answer were not in the source and were left out"
                                )
                else:
                    profile_data = basis
                    # A model wrote a portfolio's text only from chosen documents.
                    tailored = True if chosen else None

                # What the site is built from, and what is stored with it: the same, so that what is
                # shown is what the person can open later. A tailored answer with nothing usable in it
                # fails the site; an untailored profile that is nearly empty still builds.
                content = content_rules.normalise("site", profile_data)
                # So does one with a whole section in a shape nobody can read: it would be missing on a
                # public page without a word.
                if tailored:
                    lost = content_rules.lost_sections("site", profile_data, content)
                    if lost or not content:
                        logger.error(f"Site {run.site_id}: the tailored answer is unusable: {', '.join(lost) or 'empty'}")
                        raise JobError(SITE_ANSWER_UNUSABLE)

            # An early look, to save a build: the person may have asked for another choice (or none)
            # while the model worked. The one that counts is made under the row's lock after the build.
            if not await _still_this_making(session, run, site.id, began_with, from_content):
                return

            # The link to the general resume, if one is published for the portfolio.
            has_resume = await has_public_resume(session, site.user_id)

            # The photo is published under a name made from its content (relative to the
            # site root), so a replaced photo never shows an old copy a browser kept.
            photo_source = None
            published_name = None
            # Only an uploaded photo is published; an address typed into the profile is not.
            photo_address = None
            if photo_path:
                candidate = Path(settings.upload_dir) / photo_path
                if candidate.is_file():
                    photo_source = candidate
                    published_name = await asyncio.to_thread(photo_name, candidate)
                    photo_address = f"profile-photo/{published_name}"

            # Build and write input
            # The build goes into a folder of this job, never into the public one: the wait behind other
            # builds and the build itself come after any look at the row, and a making that has been
            # replaced by then must not become public. The pages are copied over when it is done, under
            # the row's lock. A killed run may have left files there.
            output_dir = str(Path(settings.generation_dir) / str(site.id) / "site")
            await asyncio.to_thread(shutil.rmtree, output_dir, True)
            public_dir = Path(settings.output_dir) / site.output_path
            input_data = build_input_json(
                site_id=site.id,
                site_type=site.type,
                theme=site.theme,
                profile_data=content,
                output_dir=output_dir,
                base_path=f"/{site.output_path}",
                job_posting=job_posting_dict,
                has_resume=has_resume,
                photo=photo_address,
            )
            input_path = write_input_file(site.id, input_data)

            # Run generator
            await run_generator(input_path)

            # Public from here on: under the row's lock the pages are copied over and, for a build from
            # the profile, their text is stored in the same transaction, the old one going into a
            # version. Never held over the AI call or the build. What fails after this leaves the text
            # that visitors see.
            published = await _shielded(
                _publish_site(
                    session, run, site.id, began_with, from_content, Path(output_dir), public_dir, content, tailored,
                    None if from_content else read_at,
                )
            )
            if not published:
                return

            await asyncio.to_thread(publish_photo, public_dir, photo_source, published_name)
            if site.type == "portfolio":
                await publish_general_resume(session, site.user_id)

            # Success
            await _finish_site(session, site.id, "ready")
            await session.commit()
            logger.info(f"Generated site {run.site_id} at {site.output_path}")

        except Exception as e:
            if isinstance(e, LLMError):
                # The provider's words may quote the prompt, a document among it: id and kind only.
                logger.error(f"Failed to generate site {run.site_id}: the AI call failed ({e.kind})")
            else:
                logger.error(f"Failed to generate site {run.site_id}: {e}", exc_info=not isinstance(e, JobError))
            await session.rollback()
            await _finish_site(session, run.site_id, "failed", error_message=reason_for(e, SITE_FAILED))
            await session.commit()

        finally:
            cleanup_generation_dir(run.site_id)


RESUME_TOO_LONG = (
    f"Making the resume took more than {RESUME_SECONDS // 60} minutes and was stopped. "
    "Delete it and make it again; if it happens again, the server's log has the details."
)
RESUME_POSTING_DELETED = (
    "The job posting this resume was made for has been deleted, so it cannot be made. "
    "Delete the resume and make a new one for another posting."
)
RESUME_ACTIVE = ("queued", "tailoring", "rendering")


@dataclass
class _ResumeRun:
    resume_id: uuid.UUID
    user_id: uuid.UUID | None = None
    general: bool | None = None
    pdf_path: Path | None = None
    # A render job: the revision it set out to make a PDF of.
    revision: int | None = None
    # A render job that made a PDF: its revision, until the PDF is also public.
    made: int | None = None


async def generate_resume_job(ctx, resume_id: str, general: bool | None = None):
    # `general` comes with the request. The row cannot be trusted for it: deleting the job
    # posting empties job_posting_id, and a targeted resume would be made, and published,
    # as a general one. None: a job queued before the request said so.
    run = _ResumeRun(uuid.UUID(resume_id), general=general)
    try:
        try:
            async with asyncio.timeout(RESUME_SECONDS):
                await _generate_resume(ctx, run)
        except TimeoutError:
            logger.error(f"Resume {resume_id} ran out of time")
            await _end_row(ctx["session_factory"], Resume, run.resume_id, RESUME_ACTIVE, RESUME_TOO_LONG)
    finally:
        await _settle_resume(ctx, run)


async def _settle_resume(ctx, run: _ResumeRun) -> None:
    """After the last write: keep nothing for a resume that was deleted or did not finish, and republish.

    The API removes a resume's row before its PDF and then publishes again; the job does
    the same after its own last write, so whichever comes second leaves the right state.
    """
    try:
        async with ctx["session_factory"]() as session:
            current = (
                await session.execute(select(Resume.status).where(Resume.id == run.resume_id))
            ).scalar_one_or_none()
            if run.pdf_path is not None and current != "ready":
                run.pdf_path.unlink(missing_ok=True)
            if run.general and run.user_id is not None:
                await publish_general_resume(session, run.user_id)
    except Exception as e:
        logger.error(f"Could not settle resume {run.resume_id}: {type(e).__name__}: {e}")
        if run.general and run.made is not None and run.user_id is not None:
            await _publish_failed(ctx, run)


RENDER_NOT_PUBLISHED = (
    "The new PDF was made but could not be put on your portfolio, so visitors still get the old one. "
    "Press Make the PDF again."
)


async def _publish_failed(ctx, run: _ResumeRun) -> None:
    """The PDF is made but the portfolio still has the old one: take the row back to "PDF behind", with the reason.

    One UPDATE, only where the row still says this revision is the PDF's. The button then
    does the work again. Only said where there is a portfolio to publish to.
    """
    try:
        async with ctx["session_factory"]() as session:
            portfolio = (
                await session.execute(
                    select(Site.id).where(Site.user_id == run.user_id, Site.type == "portfolio")
                )
            ).first()
            if portfolio is None:
                return
            await session.execute(
                update(Resume)
                .where(Resume.id == run.resume_id, Resume.status == "ready", Resume.pdf_revision == run.made)
                .values(pdf_revision=run.made - 1, render_error=RENDER_NOT_PUBLISHED)
            )
            await session.commit()
    except Exception as e:
        logger.error(f"Could not record the unpublished PDF of resume {run.resume_id}: {type(e).__name__}")


def _content_from(
    resume_id: uuid.UUID, response_text: str, profile_data: dict, *, chosen: bool = False, job: dict | None = None
) -> dict:
    """`profile_data` is the profile, or (`chosen`) the source made of the chosen documents."""
    answer = parse_resume_content(response_text)
    if chosen:
        answer, made_up = only_from_source(answer, profile_data, job["company"] if job else None)
        if made_up:
            logger.warning(f"Resume {resume_id}: {made_up} things in the model's answer were not in the source and were left out")
    content = content_from_answer(answer, profile_data)
    lost = content_rules.lost_sections("resume", answer, content)
    if lost:
        # The person sees the resume before anybody else does, so it is made; the log says why
        # a section is missing (its name only).
        logger.warning(f"Resume {resume_id}: in the model's answer these could not be read: {', '.join(lost)}")
    return content


async def _generate_resume(ctx, run: _ResumeRun):
    session_factory = ctx["session_factory"]
    async with session_factory() as session:
        # Wait for an edit in progress (it holds the profile row; its marking skips a queued
        # resume), then read the profile and claim in the same short transaction: what is
        # read below is then the edited profile, and a later edit marks the resume. Profile
        # first, then resume, as in write_profile, so the two cannot wait for each other. The
        # lock is let go at the commit: never held over an AI call.
        locked = await session.execute(
            select(Profile)
            .join(Resume, Resume.profile_id == Profile.id)
            .where(Resume.id == run.resume_id)
            .with_for_update(read=True, of=Profile)
            .execution_options(populate_existing=True)
        )
        profile = locked.scalar_one_or_none()
        # By the database's clock, which also dates the profile's changes.
        read_at = (await session.execute(select(func.clock_timestamp()))).scalar_one()
        profile_data = copy.deepcopy(profile.data) if profile is not None else None
        changed_at = profile.updated_at if profile is not None else None
        claimed = await session.execute(
            update(Resume)
            .where(Resume.id == run.resume_id, Resume.status.in_(RESUME_ACTIVE))
            # stale is cleared at the moment the profile is read: a change made while the resume
            # is made then marks it again (profile_service.write_profile). A source kept from an
            # earlier run is as old as its own date: a change since then is not forgotten.
            .values(
                status="tailoring",
                stale=False
                if changed_at is None
                else case((Resume.source_read_at.is_(None), False), else_=Resume.source_read_at < changed_at),
            )
        )
        await session.commit()
        if claimed.rowcount == 0:
            logger.info(f"Resume {run.resume_id} is gone or already ended; nothing to generate")
            return
        resume = await session.get(Resume, run.resume_id)
        if resume is None:
            return
        run.user_id = resume.user_id
        if run.general is None:
            run.general = resume.job_posting_id is None

        try:
            if profile_data is None:
                raise LookupError("the profile is gone")

            model = await resolve_model(session, resume.user_id)

            # The posting is looked for before any document is read: no call is paid for a job
            # that will fail anyway.
            job_dict = None
            if not run.general:
                result = await session.execute(
                    select(JobPosting).where(JobPosting.id == resume.job_posting_id)
                )
                job_posting = result.scalar_one_or_none()
                if job_posting is None:
                    raise JobError(RESUME_POSTING_DELETED)
                job_dict = {
                    "title": job_posting.title,
                    "company": job_posting.company,
                    "description": job_posting.description,
                    "requirements": job_posting.requirements,
                }

            # Made from chosen documents: what the resume is written from is the source, not
            # the profile. The source is kept at once, so that a job run again (the worker was
            # restarted) does not pay for it twice.
            chosen = resume.documents is not None
            if chosen:
                if resume.source is None:
                    documents = await document_scope.texts(session, resume.user_id, resume.documents)
                    source = await document_scope.scope(session, resume.user_id, model, profile_data, documents)
                    resume.source = source
                    resume.source_read_at = read_at
                    resume.left_out = document_scope.left_out(profile_data, source, documents)
                    await session.commit()
                basis = copy.deepcopy(resume.source)
            else:
                basis = profile_data

            # Build prompt
            if run.general:
                messages = build_general_prompt(basis, resume.page_target)
            else:
                messages = build_targeted_prompt(basis, job_dict, resume.page_target)
            if chosen:
                messages = with_only_source(messages)

            # LLM call
            from app.services import llm_service

            response_text = await llm_service.complete(
                model, messages, resume.user_id, session, timeout=RESUME_CALL_SECONDS
            )
            resume_content = _content_from(run.resume_id, response_text, basis, chosen=chosen, job=job_dict)

            # Render. Only the status moves now: what is stored is stored together with the PDF
            # it shows, in the last transaction.
            resume.status = "rendering"
            await session.commit()

            html = render_resume_html(resume_content, resume_content.get("basics") or {}, resume.theme)
            pdf_bytes = await asyncio.to_thread(render_pdf, html)
            actual_pages = count_pdf_pages(pdf_bytes)

            # Trim loop (max 2 attempts)
            trim_attempts = 0
            while actual_pages > resume.page_target and trim_attempts < 2:
                trim_attempts += 1
                logger.info(
                    f"Resume {run.resume_id}: {actual_pages} pages > target {resume.page_target}, "
                    f"trim attempt {trim_attempts}"
                )
                trim_messages = build_trim_prompt(resume_content, actual_pages, resume.page_target)
                if chosen:
                    trim_messages = with_only_source(trim_messages)
                response_text = await llm_service.complete(
                    model, trim_messages, resume.user_id, session, timeout=RESUME_CALL_SECONDS
                )
                resume_content = _content_from(run.resume_id, response_text, basis, chosen=chosen, job=job_dict)

                html = render_resume_html(resume_content, resume_content.get("basics") or {}, resume.theme)
                pdf_bytes = await asyncio.to_thread(render_pdf, html)
                actual_pages = count_pdf_pages(pdf_bytes)

            # Save PDF to disk (never in a site's folder: _settle_resume publishes a general one)
            pdf_path = resume_pdf_path(resume.user_id, resume.id, run.general)
            pdf_path.parent.mkdir(parents=True, exist_ok=True)
            pdf_path.write_bytes(pdf_bytes)
            run.pdf_path = pdf_path

            # Success
            resume.file_path = str(pdf_path)
            resume.actual_pages = actual_pages
            resume.status = "ready"
            resume.tailored_content = resume_content
            resume.revision = Resume.revision + 1
            resume.pdf_revision = Resume.revision + 1
            resume.content_saved_at = None
            resume.render_error = None
            # Marked as changed: the API may have written a reason since the row was read.
            resume.error_message = None
            flag_modified(resume, "error_message")
            resume.generated_at = datetime.now(timezone.utc)
            await session.commit()
            logger.info(f"Generated resume {run.resume_id}: {actual_pages} pages")

        except StaleDataError:
            # Deleted while it was made: _settle_resume removes the PDF.
            logger.info(f"Resume {run.resume_id} was deleted while it was made")
            await session.rollback()

        except Exception as e:
            if isinstance(e, LLMError):
                # The provider's words may quote the prompt, a document among it: id and kind only.
                logger.error(f"Failed to generate resume {run.resume_id}: the AI call failed ({e.kind})")
            else:
                logger.error(f"Failed to generate resume {run.resume_id}: {e}", exc_info=not isinstance(e, JobError))
            await session.rollback()
            await session.execute(
                update(Resume)
                .where(Resume.id == run.resume_id, Resume.status.in_(RESUME_ACTIVE))
                .values(status="failed", error_message=reason_for(e, RESUME_FAILED))
            )
            await session.commit()


RENDER_FAILED = (
    "The new PDF could not be made because of an unexpected problem. "
    "Press Make the PDF again; if it fails again, the server's log has the details."
)
RENDER_TOO_LONG = "Making the new PDF took more than 2 minutes and was stopped. Press Make the PDF again."
_render_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()


async def render_resume_job(ctx, resume_id: str):
    """Make a resume's PDF again from the text it holds. No AI call, and `status` stays `ready`.

    The old PDF, and the public copy of it, stay until the new one is made; a failure only
    writes `render_error`.
    """
    run = _ResumeRun(uuid.UUID(resume_id))
    try:
        try:
            async with asyncio.timeout(RENDER_SECONDS):
                # A save made while the PDF is made queues another job; this one waits its turn.
                async with _render_locks.setdefault(resume_id, asyncio.Lock()):
                    await _render_resume(ctx, run)
        except TimeoutError:
            logger.error(f"The new PDF of resume {resume_id} ran out of time")
            await _record_render_failure(ctx, run, RENDER_TOO_LONG)
        except Exception as e:
            # The class only: WeasyPrint's or Jinja's message may quote the person's text.
            logger.error(f"The new PDF of resume {resume_id} failed: {type(e).__name__}")
            await _record_render_failure(ctx, run, RENDER_FAILED)
    finally:
        await _settle_resume(ctx, run)


async def _record_render_failure(ctx, run: _ResumeRun, sentence: str) -> None:
    """Say why, only where the row is still at the revision that was tried and its PDF is behind it.

    A newer save has its own job; its answer is not covered by an older one's failure.
    """
    try:
        async with ctx["session_factory"]() as session:
            if run.revision is None:
                # Never got to start (it waited for another render of this resume the whole time):
                # whatever is behind and has no reason yet gets this one.
                condition = [Resume.pdf_revision < Resume.revision, Resume.render_error.is_(None)]
            else:
                condition = [Resume.revision == run.revision, Resume.pdf_revision < run.revision]
            await session.execute(
                update(Resume)
                .where(Resume.id == run.resume_id, Resume.status == "ready", *condition)
                .values(render_error=sentence)
            )
            await session.commit()
    except Exception as e:
        logger.error(f"Could not record the failed PDF of resume {run.resume_id}: {type(e).__name__}")


async def _render_resume(ctx, run: _ResumeRun) -> None:
    session_factory = ctx["session_factory"]
    async with session_factory() as session:
        found = (
            await session.execute(
                select(
                    Resume.user_id,
                    Resume.status,
                    Resume.revision,
                    Resume.pdf_revision,
                    Resume.tailored_content,
                    Resume.theme,
                    Resume.file_path,
                )
                .where(Resume.id == run.resume_id)
            )
        ).first()
    if found is None or found.status != "ready" or found.pdf_revision >= found.revision:
        logger.info(f"Resume {run.resume_id} is gone, not ready or has its PDF; nothing to render")
        return
    run.user_id = found.user_id
    # General or targeted is read from where the file is: the row's job_posting_id is emptied
    # when a posting is deleted.
    run.general = found.file_path is not None and Path(found.file_path).parent.name == GENERAL_FOLDER
    run.revision = found.revision
    path = Path(found.file_path) if found.file_path else resume_pdf_path(found.user_id, run.resume_id, False)

    content = stored_content(found.tailored_content, found.revision, {})
    html = render_resume_html(content, content.get("basics") or {}, found.theme)
    pdf_bytes = await asyncio.to_thread(render_pdf, html)
    actual_pages = count_pdf_pages(pdf_bytes)

    path.parent.mkdir(parents=True, exist_ok=True)
    # Beside the old file (one disk, so the replace is one step), under a name no one serves.
    temporary = path.parent / f".render-{uuid.uuid4().hex}.tmp"
    try:
        temporary.write_bytes(pdf_bytes)
        async with session_factory() as session:
            # The row's lock holds across the numbers, the file and the row: two processes
            # (a deploy) cannot leave an older PDF under a newer number.
            row = (
                await session.execute(
                    select(Resume)
                    .where(Resume.id == run.resume_id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).scalar_one_or_none()
            if row is None or row.status != "ready" or row.pdf_revision >= found.revision:
                logger.info(f"The new PDF of resume {run.resume_id} is not needed any more")
                return
            os.replace(temporary, path)
            run.pdf_path = path
            row.actual_pages = actual_pages
            row.pdf_revision = found.revision
            if row.revision == found.revision:
                row.render_error = None
            if row.file_path is None:
                row.file_path = str(path)
            await session.commit()
        run.made = found.revision
        logger.info(f"Made the new PDF of resume {run.resume_id} (revision {found.revision}): {actual_pages} pages")
    finally:
        temporary.unlink(missing_ok=True)


class WorkerSettings:
    functions = [parse_document_job, generate_site_job, generate_resume_job, render_resume_job]
    # arq's default is 300 s per job, and a job past it is cancelled without its status
    # being set to failed. Each job ends itself at its own limit above, so this only
    # catches a job that cannot: a minute more than the longest of them.
    job_timeout = max(SITE_SECONDS, RESUME_SECONDS, DOCUMENT_SECONDS) + 60
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = get_redis_settings()
