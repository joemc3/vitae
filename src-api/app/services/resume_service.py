import uuid
from datetime import datetime
from pathlib import Path

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.resume import Resume

# A general resume's PDF is kept in this folder under the user's, a targeted one beside
# it. The row alone cannot say which is which: deleting a targeted resume's job posting
# empties its job_posting_id and it would look general.
GENERAL_FOLDER = "general"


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
        # The publisher asks again after it has written, to see what changed meanwhile.
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def has_public_resume(db: AsyncSession, user_id: uuid.UUID) -> bool:
    """Whether the portfolio links to a resume: one is published and it is current.

    The publisher (app.services.public_files) puts the same row's PDF on the site, so the
    link is never dead.
    """
    resume = await newest_general_resume(db, user_id)
    return resume is not None and not resume.stale and Path(resume.file_path).is_file()


def is_resume_stale(
    profile_updated_at: datetime, resume_generated_at: datetime | None
) -> bool:
    """Check if a resume is out of date relative to the profile."""
    if resume_generated_at is None:
        return True
    return profile_updated_at > resume_generated_at


async def create_general_resume(
    db: AsyncSession,
    user_id: uuid.UUID,
    profile_id: uuid.UUID,
    theme: str,
    page_target: int,
) -> Resume:
    """Create a general resume record for generation."""
    resume = Resume(
        user_id=user_id,
        profile_id=profile_id,
        job_posting_id=None,
        theme=theme,
        page_target=page_target,
        status="queued",
        stale=False,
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
) -> Resume:
    """Create a targeted resume record for generation."""
    resume = Resume(
        user_id=user_id,
        profile_id=profile_id,
        job_posting_id=job_posting_id,
        theme=theme,
        page_target=page_target,
        status="queued",
        stale=False,
    )
    db.add(resume)
    await db.commit()
    await db.refresh(resume)
    return resume


async def get_resume(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID
) -> Resume | None:
    result = await db.execute(
        select(Resume).where(Resume.id == resume_id, Resume.user_id == user_id)
    )
    return result.scalar_one_or_none()


async def list_resumes(
    db: AsyncSession, user_id: uuid.UUID
) -> list[Resume]:
    result = await db.execute(
        select(Resume)
        .where(Resume.user_id == user_id)
        .order_by(Resume.created_at.desc())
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
    """Mark all resumes for a user as stale."""
    await db.execute(
        update(Resume)
        .where(Resume.user_id == user_id, Resume.stale.is_(False))
        .values(stale=True)
    )
