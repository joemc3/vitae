"""Saving what a resume or a site shows, with the version it replaces.

Everything here runs in the caller's session. `keep_version` adds to the caller's
transaction and never commits; `save_resume` ends the transaction it begins (commit when
something was stored, rollback otherwise, so that the row's lock is let go), and so does `save_site`.
The worker's `_store_site_content` calls `keep_version` for a site, in the transaction that stores
the new text. The profile is never locked here: `write_profile` locks the profile and then the
resumes, so a lock taken the other way round could make the two wait for each other.
"""

import copy
import uuid

from sqlalchemy import delete, func, select
from sqlalchemy.exc import InvalidRequestError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.output_version import OutputVersion
from app.models.profile import Profile
from app.models.resume import Resume
from app.models.site import Site
from app.services import content_rules
from app.services.resume_generator import stored_content
from app.services import site_printed, site_service
from app.services.resume_service import openable_refusal

VERSIONS_KEPT = 20
# What replaced the content: the person's typing, the chat, a put back, a make again.
REASONS = ("edit", "chat", "put_back", "again")

NOT_FOUND = "not_found"
REFUSED = "refused"  # being made, or no text: `resume_service.openable_refusal` says which
NO_VERSION = "no_version"
CONFLICT = "conflict"
UNCHANGED = "unchanged"
SAVED = "saved"
# A site only: its last text is still being published, so nothing more can be saved or put back.
BUSY = "busy"
# A site only: the text is what is stored, but its publishing had failed; it is queued again.
REPUBLISH = "republish"


async def keep_version(db: AsyncSession, row, content: dict, reason: str) -> None:
    """`content` as a version of `row` (a Resume or a Site) at its present revision; only the newest 20 stay.

    Dated with the clock at this moment, as the profile's versions are: `now()` would give
    the start of the transaction.
    """
    assert reason in REASONS
    owner = {"resume_id": row.id} if isinstance(row, Resume) else {"site_id": row.id}
    db.add(
        OutputVersion(
            user_id=row.user_id,
            content=copy.deepcopy(content),
            revision=row.revision,
            reason=reason,
            created_at=func.clock_timestamp(),
            **owner,
        )
    )
    await db.flush()
    column = OutputVersion.resume_id if isinstance(row, Resume) else OutputVersion.site_id
    newest = (
        select(OutputVersion.id)
        .where(column == row.id)
        .order_by(OutputVersion.created_at.desc(), OutputVersion.id.desc())
        .limit(VERSIONS_KEPT)
    )
    await db.execute(delete(OutputVersion).where(column == row.id, OutputVersion.id.not_in(newest)))


async def _lock_resume(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID
) -> tuple[Resume | None, str | None, dict]:
    """The person's resume with its row locked, and the text it holds now (brought into shape).

    The outcome is None when the text can be worked on, else NOT_FOUND or REFUSED (the
    transaction is ended then). The profile is only read, and only for a row of revision 0, which
    needs its basics: `write_profile` locks the profile and then the resumes, so locking the
    profile after the resume could make the two wait for each other.
    """
    resume = (
        await db.execute(
            select(Resume)
            .where(Resume.id == resume_id, Resume.user_id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if resume is None:
        await db.rollback()
        return None, NOT_FOUND, {}
    if openable_refusal(resume) is not None:
        await db.rollback()
        return resume, REFUSED, {}
    profile_data = {}
    if resume.revision < 1:
        profile = (await db.execute(select(Profile).where(Profile.id == resume.profile_id))).scalar_one_or_none()
        profile_data = profile.data if profile else {}
    return resume, None, stored_content(resume.tailored_content, resume.revision, profile_data)


async def _replace_content(
    db: AsyncSession, resume: Resume, stored: dict, new: dict, revision: int, reason: str
) -> tuple[Resume, str]:
    """Make `new` (tidied) the resume's text, in the transaction that holds its lock. UNCHANGED, CONFLICT or SAVED.

    What equals the stored text is a success whatever revision it names, so that a call whose
    answer was lost can be sent again; only a PDF that is behind is asked for again. Another
    revision than the stored one is a conflict. Otherwise the old text is kept as a version and
    the new one takes the next revision, with its PDF asked for. Ends the transaction.
    """
    if new == content_rules.tidied("resume", stored):
        if resume.pdf_revision < resume.revision:
            resume.render_error = None
            resume.render_asked_at = func.clock_timestamp()
            await db.commit()
            await db.refresh(resume)
        else:
            await db.rollback()
        return resume, UNCHANGED

    if revision != resume.revision:
        await db.rollback()
        return resume, CONFLICT

    await keep_version(db, resume, stored, reason)
    resume.tailored_content = new
    resume.revision = resume.revision + 1
    resume.content_saved_at = func.clock_timestamp()
    resume.render_asked_at = func.clock_timestamp()
    resume.render_error = None
    await db.commit()
    await db.refresh(resume)
    return resume, SAVED


async def save_resume(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID, revision: int, content: object, reason: str
) -> tuple[Resume | None, str]:
    """Store a resume's text as the person typed it. Returns the row and what happened.

    The outcome is one of NOT_FOUND, REFUSED, CONFLICT, UNCHANGED, SAVED. Raises
    `content_rules.ContentRefused` for a draft that cannot be saved (nothing is locked yet).
    """
    assert reason in ("edit", "chat")
    draft = content_rules.check("resume", content)
    try:
        resume, outcome, stored = await _lock_resume(db, resume_id, user_id)
        if outcome is not None:
            return resume, outcome
        return await _replace_content(db, resume, stored, draft, revision, reason)
    except BaseException:
        await db.rollback()
        raise


async def _versions(db: AsyncSession, column, owner_id: uuid.UUID, user_id: uuid.UUID) -> list[OutputVersion]:
    found = await db.execute(
        select(OutputVersion)
        .where(column == owner_id, OutputVersion.user_id == user_id)
        .order_by(OutputVersion.created_at.desc(), OutputVersion.id.desc())
        .limit(VERSIONS_KEPT)
    )
    return list(found.scalars().all())


async def _version(
    db: AsyncSession, column, owner_id: uuid.UUID, user_id: uuid.UUID, version_id: uuid.UUID
) -> OutputVersion | None:
    return (
        await db.execute(
            select(OutputVersion).where(
                OutputVersion.id == version_id, column == owner_id, OutputVersion.user_id == user_id
            )
        )
    ).scalar_one_or_none()


async def list_versions(db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID) -> list[OutputVersion]:
    """The kept earlier texts of the person's resume, newest first, at most 20. Reads only."""
    return await _versions(db, OutputVersion.resume_id, resume_id, user_id)


async def get_version(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID, version_id: uuid.UUID
) -> OutputVersion | None:
    """One kept text of the person's resume; None for an unknown one, another person's, or another resume's."""
    return await _version(db, OutputVersion.resume_id, resume_id, user_id, version_id)


async def list_site_versions(db: AsyncSession, site_id: uuid.UUID, user_id: uuid.UUID) -> list[OutputVersion]:
    """The kept earlier texts of the person's site, newest first, at most 20. Reads only."""
    return await _versions(db, OutputVersion.site_id, site_id, user_id)


async def get_site_version(
    db: AsyncSession, site_id: uuid.UUID, user_id: uuid.UUID, version_id: uuid.UUID
) -> OutputVersion | None:
    """One kept text of the person's site; None for an unknown one, another person's, or another site's."""
    return await _version(db, OutputVersion.site_id, site_id, user_id, version_id)


async def put_back_version(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID, version_id: uuid.UUID, revision: int
) -> tuple[Resume | None, str]:
    """Make an earlier text the resume's text; the present one is kept first. Built like `save_resume`.

    The outcome is one of NOT_FOUND, REFUSED, NO_VERSION, CONFLICT, UNCHANGED, SAVED. The version
    is read after the resume's row is locked, and its text before the new version can push the
    oldest one out. A version with no name in its basics can be put back all the same.
    """
    try:
        resume, outcome, stored = await _lock_resume(db, resume_id, user_id)
        if outcome is not None:
            return resume, outcome
        version = await get_version(db, resume_id, user_id, version_id)
        if version is None:
            await db.rollback()
            return resume, NO_VERSION
        wanted = content_rules.tidied("resume", content_rules.normalise("resume", version.content))
        return await _replace_content(db, resume, stored, wanted, revision, "put_back")
    except BaseException:
        await db.rollback()
        raise


# --- A site -----------------------------------------------------------------------------------


async def _lock_site(db: AsyncSession, site_id: uuid.UUID, user_id: uuid.UUID) -> tuple[Site | None, str | None]:
    """The person's site with its row locked. The outcome is None when its text can be worked on.

    Else NOT_FOUND or REFUSED (a site being made from the profile, or with no text); the
    transaction is ended then. A site that is being published can be worked on: BUSY is said later,
    after what is unchanged has been answered.
    """
    site = (
        await db.execute(
            select(Site)
            .where(Site.id == site_id, Site.user_id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if site is None:
        await db.rollback()
        return None, NOT_FOUND
    if site_service.openable_refusal(site) is not None:
        await db.rollback()
        return site, REFUSED
    return site, None


async def _replace_site_content(
    db: AsyncSession,
    site: Site,
    stored: dict,
    new: dict | None,
    problems: list[dict] | None,
    revision: int,
    reason: str,
    before_last_build: bool = False,
) -> tuple[Site, str]:
    """Make `new` (tidied) the site's text, to be published, in the transaction that holds its lock.

    UNCHANGED, REPUBLISH, BUSY, CONFLICT or SAVED; raises `ContentRefused` with `problems` (then
    `new` is None). In this order: what equals the stored text is a success whatever revision it
    names (a call whose answer was lost can be sent again; on a failed site it is published,
    from the text); a text still being published is BUSY; another revision than the stored one is a
    CONFLICT, before the problems, so that what another tab stored does not turn this person's
    untouched texts into typed ones; then problems. Otherwise the old text is kept as a version and
    the new one takes the next revision, queued to be published from the text, with no model.
    `generated_at`, `tailored`, the theme and the address are not touched. Ends the transaction.

    The row stops speaking of documents (`site_service.forget_source`) when the text published is
    not made from them: after a making from the profile that failed, whatever the saved text is,
    and when `before_last_build` says an earlier text is put back from before the last new build.
    A save on a site that is ready keeps them: its text still is made from those documents.
    """
    not_from_them = before_last_build or (site.status == "failed" and site.build_from == "profile")
    if new is not None and new == content_rules.tidied("site", stored):
        if site.status == "failed":
            # Whatever the last try was: the text may never have become public (its publish failed,
            # then a build from the profile failed too), and saving it again means to publish it.
            if not_from_them:
                site_service.forget_source(site)
            site.status = "queued"
            site.error_message = None
            site.build_from = "content"
            return await _committed(db, site, REPUBLISH)
        await db.rollback()
        return site, UNCHANGED

    if site_service.is_publishing(site):
        await db.rollback()
        return site, BUSY
    if revision != site.revision:
        await db.rollback()
        return site, CONFLICT
    if problems or new is None:
        raise content_rules.ContentRefused(problems or [])

    await keep_version(db, site, stored, reason)
    site.content = new
    site.revision = site.revision + 1
    site.content_saved_at = func.clock_timestamp()
    if not_from_them:
        site_service.forget_source(site)
    site.build_from = "content"
    site.status = "queued"
    site.error_message = None
    return await _committed(db, site, SAVED)


async def _committed(db: AsyncSession, site: Site, outcome: str) -> tuple[Site | None, str]:
    """End the transaction. A site deleted the moment after is NOT_FOUND: nothing is left to publish."""
    await db.commit()
    try:
        await db.refresh(site)
    except InvalidRequestError:
        return None, NOT_FOUND
    return site, outcome


async def save_site(
    db: AsyncSession, site_id: uuid.UUID, user_id: uuid.UUID, revision: int, content: object, reason: str
) -> tuple[Site | None, str]:
    """Store a site's text as the person typed it, to be published. Returns the row and what happened.

    The outcome is one of NOT_FOUND, REFUSED, UNCHANGED, REPUBLISH, BUSY, CONFLICT, SAVED; the
    caller queues the job after SAVED and REPUBLISH. Raises `content_rules.ContentRefused` for a
    draft that cannot be saved (a wrong shape before anything is locked; the rules after the checks
    for a conflict).
    """
    assert reason in ("edit", "chat")
    draft = content_rules.shape("site", content)
    try:
        site, outcome = await _lock_site(db, site_id, user_id)
        if outcome is not None:
            return site, outcome
        stored = content_rules.normalise("site", site.content)
        new, problems = None, None
        try:
            printed = site_printed.printed(site.theme, site.type)
            new = content_rules.check_site(stored, draft, printed)
        except content_rules.ContentRefused as refused:
            problems = refused.problems
        return await _replace_site_content(db, site, stored, new, problems, revision, reason)
    except BaseException:
        await db.rollback()
        raise


async def put_back_site_version(
    db: AsyncSession, site_id: uuid.UUID, user_id: uuid.UUID, version_id: uuid.UUID, revision: int
) -> tuple[Site | None, str]:
    """Make an earlier text the site's text, to be published; the present one is kept first.

    The outcome is one of NOT_FOUND, REFUSED, NO_VERSION, UNCHANGED, REPUBLISH, BUSY, CONFLICT,
    SAVED. The version is read after the row is locked, and brought into shape and tidied; the
    rules for typing do not apply to it, since it already was the text of this site.
    """
    try:
        site, outcome = await _lock_site(db, site_id, user_id)
        if outcome is not None:
            return site, outcome
        version = await get_site_version(db, site_id, user_id, version_id)
        if version is None:
            await db.rollback()
            return site, NO_VERSION
        stored = content_rules.normalise("site", site.content)
        wanted = content_rules.tidied("site", content_rules.normalise("site", version.content))
        # The versions of a site cross builds: a text kept before a new build ("again") was made
        # from what the row said then, not from what it says now.
        older = (
            await db.execute(
                select(OutputVersion.id)
                .where(
                    OutputVersion.site_id == site_id,
                    OutputVersion.reason == "again",
                    OutputVersion.created_at >= version.created_at,
                )
                .limit(1)
            )
        ).first()
        return await _replace_site_content(db, site, stored, wanted, None, revision, "put_back", older is not None)
    except BaseException:
        await db.rollback()
        raise
