import asyncio
import logging
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse
from weakref import WeakValueDictionary

from arq.connections import RedisSettings
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.logging_setup import configure_app_logging
from app.models.document import Document
from app.models.job_posting import JobPosting
from app.models.profile import Profile
from app.models.resume import Resume
from app.models.site import Site
from app.models.user import User
from app.services.document_parser import parse_document
from app.services.llm_service import NoModelConfigured, resolve_model
from app.services.profile_tailor import tailor_profile
from app.services.site_generator import build_input_json, cleanup_generation_dir, run_generator, write_input_file
from app.services.resume_generator import (
    build_general_prompt,
    build_targeted_prompt,
    build_trim_prompt,
    parse_resume_content,
    render_resume_html,
    render_pdf,
    count_pdf_pages,
)

configure_app_logging()
logger = logging.getLogger(__name__)


def get_redis_settings() -> RedisSettings:
    parsed = urlparse(settings.redis_url)
    return RedisSettings(
        host=parsed.hostname or "localhost",
        port=parsed.port or 6379,
        password=parsed.password,
    )


async def startup(ctx):
    engine = create_async_engine(settings.database_url)
    ctx["engine"] = engine
    ctx["session_factory"] = async_sessionmaker(engine, expire_on_commit=False)
    logger.info("Worker started")


async def shutdown(ctx):
    if "engine" in ctx:
        await ctx["engine"].dispose()
    logger.info("Worker shut down")


async def parse_document_job(ctx, doc_id: str):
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
            document.error_message = f"{document.filename}: {e}"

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


async def generate_site_job(ctx, site_id: str):
    # A portfolio can be regenerated while it is being generated. The second job waits
    # here before it touches the row or the site's files, and the row stays `queued`.
    async with _site_locks.setdefault(site_id, asyncio.Lock()):
        await _generate_site(ctx, site_id)


async def _finish_site(session, site_id: uuid.UUID, status: str, **values) -> None:
    """Record how a generation ended, unless the site has been requested again since.

    Then the row says `queued` for the job that is waiting, and it has to stay so: the
    admin app stops asking once it sees a site that is done.
    """
    await session.execute(
        update(Site).where(Site.id == site_id, Site.status == "generating").values(status=status, **values)
    )


async def _generate_site(ctx, site_id: str):
    session_factory = ctx["session_factory"]
    async with session_factory() as session:
        result = await session.execute(
            select(Site).where(Site.id == uuid.UUID(site_id))
        )
        site = result.scalar_one_or_none()
        if site is None:
            logger.error(f"Site {site_id} not found")
            return

        site.status = "generating"
        await session.commit()

        try:
            # Load profile
            result = await session.execute(
                select(Profile).where(Profile.id == site.profile_id)
            )
            profile = result.scalar_one()
            profile_data = profile.data

            # Load user for username
            result = await session.execute(
                select(User).where(User.id == site.user_id)
            )
            user = result.scalar_one()

            job_posting_dict = None

            # For targeted sites, tailor the profile
            if site.type == "targeted" and site.job_posting_id:
                result = await session.execute(
                    select(JobPosting).where(JobPosting.id == site.job_posting_id)
                )
                job_posting = result.scalar_one()
                job_posting_dict = {
                    "title": job_posting.title,
                    "company": job_posting.company,
                    "description": job_posting.description,
                    "requirements": job_posting.requirements,
                }

                # Tailor with the user's chosen model; with none set up, the
                # site is built from the untailored profile.
                try:
                    model = await resolve_model(session, site.user_id)
                except NoModelConfigured:
                    model = None
                if model is not None:
                    profile_data = await tailor_profile(
                        profile_data=profile_data,
                        job_posting=job_posting_dict,
                        model=model,
                        user_id=site.user_id,
                        db=session,
                    )

            # Check if user has a non-stale general resume
            result = await session.execute(
                select(Resume).where(
                    Resume.user_id == site.user_id,
                    Resume.job_posting_id.is_(None),
                    Resume.status == "ready",
                    Resume.stale == False,
                )
            )
            has_resume = result.scalar_one_or_none() is not None

            # Set photo URL for generator (relative to site root)
            if profile.photo_path:
                src_photo = Path(settings.upload_dir) / profile.photo_path
                if src_photo.exists():
                    if "basics" not in profile_data:
                        profile_data["basics"] = {}
                    profile_data["basics"]["photo"] = f"profile-photo/{src_photo.name}"

            # Build and write input
            output_dir = str(Path(settings.output_dir) / site.output_path)
            input_data = build_input_json(
                site_id=site.id,
                site_type=site.type,
                theme=site.theme,
                profile_data=profile_data,
                output_dir=output_dir,
                base_path=f"/{site.output_path}",
                job_posting=job_posting_dict,
                has_resume=has_resume,
            )
            input_path = write_input_file(site.id, input_data)

            # Run generator
            await run_generator(input_path)

            # Copy profile photo to output if it exists
            if profile.photo_path:
                src_photo = Path(settings.upload_dir) / profile.photo_path
                if src_photo.exists():
                    dst_photo = Path(output_dir) / "profile-photo" / src_photo.name
                    dst_photo.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(str(src_photo), str(dst_photo))

            # Success
            await _finish_site(session, site.id, "ready", generated_at=datetime.now(timezone.utc))
            logger.info(f"Generated site {site_id} at {site.output_path}")

        except Exception as e:
            logger.error(f"Failed to generate site {site_id}: {e}")
            await _finish_site(session, site.id, "failed", error_message=str(e))

        finally:
            cleanup_generation_dir(uuid.UUID(site_id))
            await session.commit()


async def generate_resume_job(ctx, resume_id: str):
    session_factory = ctx["session_factory"]
    async with session_factory() as session:
        result = await session.execute(
            select(Resume).where(Resume.id == uuid.UUID(resume_id))
        )
        resume = result.scalar_one_or_none()
        if resume is None:
            logger.error(f"Resume {resume_id} not found")
            return

        resume.status = "tailoring"
        await session.commit()

        try:
            # Load profile
            result = await session.execute(
                select(Profile).where(Profile.id == resume.profile_id)
            )
            profile = result.scalar_one()
            profile_data = profile.data

            model = await resolve_model(session, resume.user_id)

            # Build prompt
            if resume.job_posting_id:
                result = await session.execute(
                    select(JobPosting).where(JobPosting.id == resume.job_posting_id)
                )
                job_posting = result.scalar_one()
                job_dict = {
                    "title": job_posting.title,
                    "company": job_posting.company,
                    "description": job_posting.description,
                    "requirements": job_posting.requirements,
                }
                messages = build_targeted_prompt(profile_data, job_dict, resume.page_target)
            else:
                messages = build_general_prompt(profile_data, resume.page_target)

            # LLM call
            from app.services import llm_service

            response_text = await llm_service.complete(
                model, messages, resume.user_id, session, timeout=120
            )
            resume_content = parse_resume_content(response_text)
            resume.tailored_content = resume_content

            # Render
            resume.status = "rendering"
            await session.commit()

            basics = profile_data.get("basics", {})
            html = render_resume_html(resume_content, basics, resume.theme)
            pdf_bytes = await asyncio.to_thread(render_pdf, html)
            actual_pages = count_pdf_pages(pdf_bytes)

            # Trim loop (max 2 attempts)
            trim_attempts = 0
            while actual_pages > resume.page_target and trim_attempts < 2:
                trim_attempts += 1
                logger.info(
                    f"Resume {resume_id}: {actual_pages} pages > target {resume.page_target}, "
                    f"trim attempt {trim_attempts}"
                )
                trim_messages = build_trim_prompt(resume_content, actual_pages, resume.page_target)
                response_text = await llm_service.complete(
                    model, trim_messages, resume.user_id, session, timeout=120
                )
                resume_content = parse_resume_content(response_text)
                resume.tailored_content = resume_content

                html = render_resume_html(resume_content, basics, resume.theme)
                pdf_bytes = await asyncio.to_thread(render_pdf, html)
                actual_pages = count_pdf_pages(pdf_bytes)

            # Save PDF to disk
            resume_dir = Path(settings.output_dir) / "resumes" / str(resume.user_id)
            resume_dir.mkdir(parents=True, exist_ok=True)
            pdf_path = resume_dir / f"{resume.id}.pdf"
            pdf_path.write_bytes(pdf_bytes)

            # If general resume, also copy to portfolio output for public download
            if resume.job_posting_id is None:
                result = await session.execute(
                    select(User).where(User.id == resume.user_id)
                )
                user = result.scalar_one()
                if user.username:
                    public_dir = Path(settings.output_dir) / user.username
                    public_dir.mkdir(parents=True, exist_ok=True)
                    public_pdf = public_dir / "resume.pdf"
                    public_pdf.write_bytes(pdf_bytes)
                    logger.info(f"Copied general resume to {public_pdf}")

            # Success
            resume.file_path = str(pdf_path)
            resume.actual_pages = actual_pages
            resume.status = "ready"
            resume.generated_at = datetime.now(timezone.utc)
            logger.info(f"Generated resume {resume_id}: {actual_pages} pages")

        except Exception as e:
            logger.error(f"Failed to generate resume {resume_id}: {e}")
            resume.status = "failed"
            resume.error_message = str(e)

        finally:
            await session.commit()


class WorkerSettings:
    functions = [parse_document_job, generate_site_job, generate_resume_job]
    # arq's default is 300 s per job, and a job past it is cancelled without its
    # status being set to failed. A targeted site can spend two tailoring calls of up
    # to TAILOR_TIMEOUT_SECONDS (300 s) before `next build`; a résumé up to three AI
    # calls of 120 s plus rendering. 15 minutes covers both.
    job_timeout = 900
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = get_redis_settings()
