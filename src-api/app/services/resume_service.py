import asyncio
import uuid
from pathlib import Path

from sqlalchemy import select, update
from sqlalchemy.orm import defer
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.resume import Resume
from app.models.site import Site

# A general resume's PDF is kept in this folder under the user's, a targeted one beside
# it. The row alone cannot say which is which: deleting a targeted resume's job posting
# empties its job_posting_id and it would look general.
GENERAL_FOLDER = "general"


# The states of a resume a worker is still on (app.worker.RESUME_ACTIVE).
BEING_MADE = ("queued", "tailoring", "rendering")
STILL_BEING_MADE = "This resume is still being made."
NO_TEXT = "This resume has no text to show. Delete it and make it again."


def openable_refusal(resume: Resume) -> tuple[int, str] | None:
    """Why a resume's text cannot be opened or saved: the HTTP status and the sentence; None when it can.

    One place for the page's calls (`GET`/`PUT` content, view, render), so that they answer alike.
    """
    if resume.status in BEING_MADE:
        return 409, STILL_BEING_MADE
    if resume.status != "ready" or resume.tailored_content is None:
        return 404, NO_TEXT
    return None


def resume_pdf_path(user_id: uuid.UUID, resume_id: uuid.UUID, general: bool) -> Path:
    folder = Path(settings.output_dir) / "resumes" / str(user_id)
    if general:
        folder = folder / GENERAL_FOLDER
    return folder / f"{resume_id}.pdf"


async def newest_general_resume(db: AsyncSession, user_id: uuid.UUID) -> Resume | None:
    """The general resume the portfolio's download link is made from: the newest ready one."""
    result = await db.execute(
        select(Resume)
        .where(
            Resume.user_id == user_id,
            Resume.status == "ready",
            Resume.file_path.contains(f"/{GENERAL_FOLDER}/"),
        )
        .order_by(Resume.generated_at.desc().nulls_last(), Resume.created_at.desc(), Resume.id)
        .limit(1)
        .options(defer(Resume.source))
        # The publisher asks again after it has written, to see what changed meanwhile.
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


# How every theme writes the download link: a relative address, so it works under any base path.
RESUME_LINK = 'href="resume.pdf"'


def _page_links_to_resume(folder: Path) -> bool:
    """Whether the generated portfolio page has the download link and its PDF is published."""
    try:
        if not (folder / "resume.pdf").is_file():
            return False
        return RESUME_LINK in (folder / "index.html").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False


async def portfolio_resume_id(db: AsyncSession, user_id: uuid.UUID) -> uuid.UUID | None:
    """The resume whose PDF visitors can download from the person's portfolio, if any.

    It is the one the publisher picks (newest_general_resume), its PDF is published in the
    portfolio's folder, and the page that was generated really links to it: a portfolio
    made before any resume existed has no link until it is generated again.
    """
    output_path = (
        await db.execute(
            select(Site.output_path).where(
                Site.user_id == user_id, Site.type == "portfolio", Site.generated_at.is_not(None)
            )
        )
    ).scalar_one_or_none()
    if output_path is None:
        return None
    resume = await newest_general_resume(db, user_id)
    if resume is None:
        return None
    folder = Path(settings.output_dir) / output_path
    return resume.id if await asyncio.to_thread(_page_links_to_resume, folder) else None


def _folder_has_pdf(folder: Path) -> bool:
    return (folder / "resume.pdf").is_file()


async def is_public(db: AsyncSession, resume: Resume) -> bool:
    """Whether this resume's PDF is what stands at the public address of the person's portfolio.

    A new PDF of such a resume becomes public at once. It is looser than `portfolio_resume_id`:
    a portfolio made before its resume has the PDF at its address without a link to it.
    """
    output_path = (
        await db.execute(select(Site.output_path).where(Site.user_id == resume.user_id, Site.type == "portfolio"))
    ).scalar_one_or_none()
    if output_path is None:
        return False
    newest = await newest_general_resume(db, resume.user_id)
    if newest is None or newest.id != resume.id:
        return False
    return await asyncio.to_thread(_folder_has_pdf, Path(settings.output_dir) / output_path)


async def has_public_resume(db: AsyncSession, user_id: uuid.UUID) -> bool:
    """Whether the portfolio links to a resume: one is published.

    The publisher (app.services.public_files) puts the same row's PDF on the site, so the
    link is never dead. A resume older than the profile still counts: its PDF is public at
    its address either way, and dropping the link after every small correction would
    punish editing. `stale` is for the person, on the Resumes page.
    """
    resume = await newest_general_resume(db, user_id)
    return resume is not None and Path(resume.file_path).is_file()


async def create_general_resume(
    db: AsyncSession,
    user_id: uuid.UUID,
    profile_id: uuid.UUID,
    theme: str,
    page_target: int,
    documents: list[dict] | None = None,
) -> Resume:
    """Create a general resume record for generation. `documents`: the choice, or None for the whole profile."""
    resume = Resume(
        user_id=user_id,
        profile_id=profile_id,
        job_posting_id=None,
        theme=theme,
        page_target=page_target,
        status="queued",
        stale=False,
        documents=documents,
    )
    db.add(resume)
    await db.commit()
    await db.refresh(resume)
    return resume


async def create_targeted_resume(
    db: AsyncSession,
    user_id: uuid.UUID,
    profile_id: uuid.UUID,
    job_posting_id: uuid.UUID,
    theme: str,
    page_target: int,
    documents: list[dict] | None = None,
) -> Resume:
    """Create a targeted resume record for generation. `documents`: the choice, or None for the whole profile."""
    resume = Resume(
        user_id=user_id,
        profile_id=profile_id,
        job_posting_id=job_posting_id,
        theme=theme,
        page_target=page_target,
        status="queued",
        stale=False,
        documents=documents,
    )
    db.add(resume)
    await db.commit()
    await db.refresh(resume)
    return resume


async def get_resume(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID
) -> Resume | None:
    result = await db.execute(
        select(Resume)
        .where(Resume.id == resume_id, Resume.user_id == user_id)
        .options(defer(Resume.source))
        # After a rollback or another request's write the object may be old.
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def list_resumes(
    db: AsyncSession, user_id: uuid.UUID
) -> list[Resume]:
    result = await db.execute(
        select(Resume)
        .where(Resume.user_id == user_id)
        .order_by(Resume.created_at.desc())
        .options(defer(Resume.source))
    )
    return list(result.scalars().all())


async def delete_resume(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID
) -> str | None:
    """Delete a resume. Returns the file_path for cleanup. Raises if not found."""
    result = await db.execute(
        select(Resume).where(Resume.id == resume_id, Resume.user_id == user_id)
    )
    resume = result.scalar_one_or_none()
    if resume is None:
        raise ValueError("Resume not found")

    file_path = resume.file_path
    await db.delete(resume)
    await db.commit()
    return file_path


async def mark_resumes_stale(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Mark a user's resumes as made before the latest profile change.

    Part of the caller's transaction (profile_service.write_profile). A resume still
    waiting in the queue, or already marked, is left alone: the worker locks the profile row
    (FOR SHARE) as it starts, so it waits for a change still being made and then reads the new
    profile. It clears the mark in that same transaction, so a change made later, while it
    works, marks the resume again.
    """
    await db.execute(
        update(Resume)
        .where(Resume.user_id == user_id, Resume.stale.is_(False), Resume.status != "queued")
        .values(stale=True)
    )
