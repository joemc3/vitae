import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.middleware.auth import get_current_user
from app.models.job_posting import JobPosting
from app.models.profile import Profile
from app.models.resume import Resume
from app.models.user import User
from app.schemas.resume import (
    GeneralResumeRequest,
    ResumeContentResponse,
    ResumeResponse,
    ResumeViewRequest,
    ResumeViewResponse,
    TargetedResumeRequest,
)
from app.services import content_rules, resume_service
from app.services.llm_service import NoModelConfigured, resolve_model
from app.services.job_queue import enqueue_job, fail_overdue
from app.services.public_files import publish_general_resume
from app.services.resume_generator import render_resume_view, stored_content

router = APIRouter(prefix="/api/resumes", tags=["resumes"])

ENQUEUE_ACTION = "Delete it and make it again"
# The states of a resume a worker is still on (app.worker.RESUME_ACTIVE).
BEING_MADE = ("queued", "tailoring", "rendering")


def _to_response(
    resume, job_posting_title: str | None = None, on_portfolio: bool = False, newest_general: bool = False
) -> ResumeResponse:
    resume_type = "general" if resume.job_posting_id is None else "targeted"
    return ResumeResponse(
        id=str(resume.id),
        type=resume_type,
        theme=resume.theme,
        page_target=resume.page_target,
        actual_pages=resume.actual_pages,
        status=resume.status,
        error_message=resume.error_message,
        stale=resume.stale,
        on_portfolio=on_portfolio,
        newest_general=newest_general,
        job_posting_id=str(resume.job_posting_id) if resume.job_posting_id else None,
        job_posting_title=job_posting_title,
        generated_at=resume.generated_at.isoformat() if resume.generated_at else None,
        created_at=resume.created_at.isoformat(),
    )


async def _get_user_and_profile(db: AsyncSession, user_id: uuid.UUID):
    """Load user and profile, raising if not set."""
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one()

    result = await db.execute(select(Profile).where(Profile.user_id == user_id))
    profile = result.scalar_one_or_none()
    if profile is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Synthesize a profile before generating resumes.",
        )

    return user, profile


async def _require_model(db: AsyncSession, user_id: uuid.UUID) -> None:
    """The check the worker makes, made first: with no model the resume would only fail."""
    try:
        await resolve_model(db, user_id)
    except NoModelConfigured as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@router.post("/general", response_model=ResumeResponse, status_code=status.HTTP_201_CREATED)
async def generate_general(
    request: GeneralResumeRequest,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    user, profile = await _get_user_and_profile(db, user_id)
    await _require_model(db, user_id)

    resume = await resume_service.create_general_resume(
        db=db,
        user_id=user_id,
        profile_id=profile.id,
        theme=request.theme,
        page_target=request.page_target,
    )

    await enqueue_job(req.app, db, resume, "generate_resume_job", ENQUEUE_ACTION, general=True)

    return _to_response(resume)


@router.post("/targeted", response_model=ResumeResponse, status_code=status.HTTP_201_CREATED)
async def generate_targeted(
    request: TargetedResumeRequest,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    user, profile = await _get_user_and_profile(db, user_id)

    # Verify job posting exists and belongs to user
    result = await db.execute(
        select(JobPosting).where(
            JobPosting.id == request.job_posting_id, JobPosting.user_id == user_id
        )
    )
    job_posting = result.scalar_one_or_none()
    if job_posting is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Job posting not found"
        )
    await _require_model(db, user_id)

    resume = await resume_service.create_targeted_resume(
        db=db,
        user_id=user_id,
        profile_id=profile.id,
        job_posting_id=request.job_posting_id,
        theme=request.theme,
        page_target=request.page_target,
    )

    await enqueue_job(req.app, db, resume, "generate_resume_job", ENQUEUE_ACTION, general=False)

    return _to_response(resume, job_posting_title=job_posting.title)


@router.get("", response_model=list[ResumeResponse])
async def list_resumes(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    await fail_overdue(db, Resume, user_id)
    resumes = await resume_service.list_resumes(db, user_id)

    # Batch-load job posting titles
    job_ids = {r.job_posting_id for r in resumes if r.job_posting_id}
    job_titles: dict[uuid.UUID, str] = {}
    if job_ids:
        result = await db.execute(
            select(JobPosting.id, JobPosting.title).where(JobPosting.id.in_(job_ids))
        )
        job_titles = {row.id: row.title for row in result.all()}

    offered = await resume_service.portfolio_resume_id(db, user_id)
    newest = await resume_service.newest_general_resume(db, user_id)
    return [
        _to_response(
            r,
            job_posting_title=job_titles.get(r.job_posting_id),
            on_portfolio=r.id == offered,
            newest_general=newest is not None and r.id == newest.id,
        )
        for r in resumes
    ]


@router.get("/{resume_id}", response_model=ResumeResponse)
async def get_resume(
    resume_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    await fail_overdue(db, Resume, user_id)
    resume = await resume_service.get_resume(db, resume_id, user_id)
    if resume is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resume not found")

    job_title = None
    if resume.job_posting_id:
        result = await db.execute(
            select(JobPosting.title).where(JobPosting.id == resume.job_posting_id)
        )
        row = result.first()
        job_title = row.title if row else None

    offered = await resume_service.portfolio_resume_id(db, user_id)
    newest = await resume_service.newest_general_resume(db, user_id)
    return _to_response(
        resume,
        job_posting_title=job_title,
        on_portfolio=resume.id == offered,
        newest_general=newest is not None and resume.id == newest.id,
    )


async def _openable_resume(db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID) -> Resume:
    """The person's resume when there is a text to show; the answer for the page's calls otherwise."""
    await fail_overdue(db, Resume, user_id)
    resume = await resume_service.get_resume(db, resume_id, user_id)
    if resume is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resume not found")
    if resume.status in BEING_MADE:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This resume is still being made.")
    if resume.status != "ready" or resume.tailored_content is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="This resume has no text to show. Delete it and make it again.",
        )
    return resume


@router.get("/{resume_id}/content", response_model=ResumeContentResponse)
async def get_resume_content(
    resume_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """The resume's own text. Reads only: a row made before contents were kept is completed here, not stored."""
    user_id = uuid.UUID(current_user["id"])
    resume = await _openable_resume(db, resume_id, user_id)
    profile = (await db.execute(select(Profile).where(Profile.id == resume.profile_id))).scalar_one_or_none()
    return ResumeContentResponse(
        content=stored_content(resume.tailored_content, resume.revision, profile.data if profile else {}),
        revision=resume.revision,
        pdf_revision=resume.pdf_revision,
        render_error=resume.render_error,
        pages=resume.actual_pages,
        page_target=resume.page_target,
    )


@router.post("/{resume_id}/view", response_model=ResumeViewResponse)
async def view_resume_draft(
    resume_id: uuid.UUID,
    request: ResumeViewRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """A draft as HTML with marks, in the resume's theme. Stores nothing."""
    user_id = uuid.UUID(current_user["id"])
    resume = await _openable_resume(db, resume_id, user_id)
    try:
        draft = content_rules.shape("resume", request.content)
    except content_rules.ContentRefused as refused:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=refused.problems)
    return ResumeViewResponse(html=render_resume_view(draft, resume.theme))


@router.get("/{resume_id}/download")
async def download_resume(
    resume_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    resume = await resume_service.get_resume(db, resume_id, user_id)
    if resume is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resume not found")

    if resume.status != "ready" or not resume.file_path:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Resume is not ready for download",
        )

    file_path = Path(resume.file_path)
    if not file_path.exists():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Resume file not found on disk"
        )

    return FileResponse(
        path=str(file_path),
        media_type="application/pdf",
        filename=f"resume-{resume.theme}.pdf",
    )


@router.delete("/{resume_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_resume(
    resume_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    try:
        file_path = await resume_service.delete_resume(db, resume_id, user_id)
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(e)
        )

    # The row is gone (committed above); now its PDF, then the portfolio's copy. A job
    # still making this resume settles up the same way after its last write.
    if file_path:
        Path(file_path).unlink(missing_ok=True)
    await publish_general_resume(db, user_id)

    return None
