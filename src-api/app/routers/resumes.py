import logging
import uuid
from datetime import timedelta
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.middleware.auth import get_current_user
from app.models.job_posting import JobPosting
from app.models.profile import Profile
from app.models.resume import Resume
from app.models.user import User
from app.routers.ai_stream import refine_stream
from app.schemas.refine import OutputRefineRequest
from app.schemas.resume import (
    GeneralResumeRequest,
    ResumeContentResponse,
    ResumePutBackRequest,
    ResumeResponse,
    ResumeSaveRequest,
    ResumeVersionItem,
    ResumeVersionResponse,
    ResumeViewRequest,
    ResumeViewResponse,
    TargetedResumeRequest,
)
from app.services import content_rules, document_scope, output_content, output_refiner, profile_service, resume_service, section_rules
from app.services.llm_service import NoModelConfigured, resolve_model
from app.services.job_queue import enqueue_job, enqueue_render, fail_overdue
from app.services.public_files import publish_general_resume
from app.services.resume_generator import VALID_THEMES, render_resume_view, stored_content

router = APIRouter(prefix="/api/resumes", tags=["resumes"])
logger = logging.getLogger(__name__)

# While the AI call runs the stream sends a comment this often, so that no proxy closes it as idle.
SSE_KEEPALIVE_SECONDS = 15.0
CHANGE_FAILED = "The change could not be made because of an unexpected problem. Nothing was changed. Try again."
CONTENT_UNREADABLE = "The text of this page could not be read. Reload the page and ask again."

ENQUEUE_ACTION = "Delete it and make it again"
CHANGED_ELSEWHERE = "This resume was changed somewhere else since you opened it. Your changes were not saved."
# A new PDF that nobody has reported on this long after it was asked for is not coming
# (the worker was killed, or the queue was emptied); the page offers to ask again.
NOT_PUT_BACK_ELSEWHERE = "This resume was changed somewhere else since you opened it. Nothing was put back."
RENDER_LOST_AFTER = timedelta(minutes=10)
RENDER_LOST = "The new PDF was not made. Press Make the PDF again."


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
        pdf_behind=resume.status == "ready" and resume.pdf_revision < resume.revision,
        on_portfolio=on_portfolio,
        newest_general=newest_general,
        job_posting_id=str(resume.job_posting_id) if resume.job_posting_id else None,
        job_posting_title=job_posting_title,
        generated_at=resume.generated_at.isoformat() if resume.generated_at else None,
        created_at=resume.created_at.isoformat(),
        documents=resume.documents,
        left_out=resume.left_out,
        step="reading" if resume.status == "tailoring" and resume.documents is not None and resume.source_read_at is None else None,
    )


async def _chosen(db: AsyncSession, user_id: uuid.UUID, document_ids: object) -> list[dict] | None:
    """The documents a request names, or the sentence for a 422."""
    try:
        return await document_scope.choose(db, user_id, document_ids)
    except document_scope.ChoiceRefused as refused:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(refused)) from None


def _require_theme(theme: str) -> None:
    if theme not in VALID_THEMES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="This theme does not exist. Choose another."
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
    _require_theme(request.theme)
    user_id = uuid.UUID(current_user["id"])
    user, profile = await _get_user_and_profile(db, user_id)
    await _require_model(db, user_id)
    documents = await _chosen(db, user_id, request.document_ids)

    resume = await resume_service.create_general_resume(
        db=db,
        user_id=user_id,
        profile_id=profile.id,
        theme=request.theme,
        page_target=request.page_target,
        documents=documents,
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
    _require_theme(request.theme)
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
    documents = await _chosen(db, user_id, request.document_ids)

    resume = await resume_service.create_targeted_resume(
        db=db,
        user_id=user_id,
        profile_id=profile.id,
        job_posting_id=request.job_posting_id,
        theme=request.theme,
        page_target=request.page_target,
        documents=documents,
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
    refusal = resume_service.openable_refusal(resume)
    if refusal is not None:
        raise HTTPException(status_code=refusal[0], detail=refusal[1])
    return resume


async def _content_answer(db: AsyncSession, resume: Resume) -> ResumeContentResponse:
    """What the page's calls answer with: the text, the numbers, where the PDF stands. Reads only."""
    profile_data: object = {}
    if resume.revision < 1:  # only a row made before contents were kept needs the profile
        profile = (await db.execute(select(Profile).where(Profile.id == resume.profile_id))).scalar_one_or_none()
        profile_data = profile.data if profile else {}
    render_error = resume.render_error
    if render_error is None and resume.pdf_revision < resume.revision:
        # Computed, stored nowhere: no job reported, and none has been asked for lately.
        now = (await db.execute(select(func.clock_timestamp()))).scalar_one()
        if resume.render_asked_at is None or now - resume.render_asked_at > RENDER_LOST_AFTER:
            render_error = RENDER_LOST
    return ResumeContentResponse(
        content=stored_content(resume.tailored_content, resume.revision, profile_data),
        revision=resume.revision,
        pdf_revision=resume.pdf_revision,
        render_error=render_error,
        pages=resume.actual_pages,
        page_target=resume.page_target,
        public=await resume_service.is_public(db, resume),
    )


@router.get("/{resume_id}/content", response_model=ResumeContentResponse)
async def get_resume_content(
    resume_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """The resume's own text. Reads only: a row made before contents were kept is completed here, not stored."""
    user_id = uuid.UUID(current_user["id"])
    resume = await _openable_resume(db, resume_id, user_id)
    return await _content_answer(db, resume)


@router.put("/{resume_id}/content", response_model=ResumeContentResponse)
async def save_resume_content(
    resume_id: uuid.UUID,
    request: ResumeSaveRequest,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Store the text as typed (the old one is kept as a version), then ask for the new PDF.

    The same text again is a success that stores nothing, so that a save whose answer was
    lost can be sent again; another revision than the stored one is a 409.
    """
    user_id = uuid.UUID(current_user["id"])
    try:
        _, outcome = await output_content.save_resume(
            db, resume_id, user_id, request.revision, request.content, request.reason
        )
    except content_rules.ContentRefused as refused:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=refused.problems)
    if outcome in (output_content.NOT_FOUND, output_content.REFUSED):
        await _openable_resume(db, resume_id, user_id)  # raises the answer for it
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=resume_service.STILL_BEING_MADE)
    if outcome == output_content.CONFLICT:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=CHANGED_ELSEWHERE)
    resume = await resume_service.get_resume(db, resume_id, user_id)
    if resume is None:  # deleted this moment
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resume not found")
    if resume.pdf_revision < resume.revision:
        await enqueue_render(req.app, db, resume)
        resume = await resume_service.get_resume(db, resume_id, user_id) or resume
    return await _content_answer(db, resume)


@router.get("/{resume_id}/versions", response_model=list[ResumeVersionItem])
async def list_resume_versions(
    resume_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """The earlier texts kept before a save or a put back replaced them, newest first, at most 20."""
    user_id = uuid.UUID(current_user["id"])
    await _openable_resume(db, resume_id, user_id)
    return [
        ResumeVersionItem(id=str(v.id), reason=v.reason, created_at=v.created_at.isoformat())
        for v in await output_content.list_versions(db, resume_id, user_id)
    ]


@router.get("/{resume_id}/versions/{version_id}", response_model=ResumeVersionResponse)
async def get_resume_version(
    resume_id: uuid.UUID,
    version_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """One earlier text, brought into shape. Reads only."""
    user_id = uuid.UUID(current_user["id"])
    await _openable_resume(db, resume_id, user_id)
    version = await output_content.get_version(db, resume_id, user_id, version_id)
    if version is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Version not found")
    return ResumeVersionResponse(
        id=str(version.id),
        reason=version.reason,
        created_at=version.created_at.isoformat(),
        content=content_rules.normalise("resume", version.content),
    )


@router.post("/{resume_id}/versions/{version_id}/put-back", response_model=ResumeContentResponse)
async def put_back_resume_version(
    resume_id: uuid.UUID,
    version_id: uuid.UUID,
    request: ResumePutBackRequest,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Make an earlier text the resume's text (the present one is kept first), then ask for the new PDF.

    The text it already is is a success that stores nothing; another revision than the stored one
    is a 409.
    """
    user_id = uuid.UUID(current_user["id"])
    _, outcome = await output_content.put_back_version(db, resume_id, user_id, version_id, request.revision)
    if outcome in (output_content.NOT_FOUND, output_content.REFUSED):
        await _openable_resume(db, resume_id, user_id)  # raises the answer for it
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=resume_service.STILL_BEING_MADE)
    if outcome == output_content.NO_VERSION:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Version not found")
    if outcome == output_content.CONFLICT:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=NOT_PUT_BACK_ELSEWHERE)
    resume = await resume_service.get_resume(db, resume_id, user_id)
    if resume is None:  # deleted this moment
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resume not found")
    if resume.pdf_revision < resume.revision:
        await enqueue_render(req.app, db, resume)
        resume = await resume_service.get_resume(db, resume_id, user_id) or resume
    return await _content_answer(db, resume)


@router.post("/{resume_id}/render", response_model=ResumeContentResponse)
async def render_resume_again(
    resume_id: uuid.UUID,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Make the PDF again from the stored text (after it failed, or was lost). Nothing when it is up to date."""
    user_id = uuid.UUID(current_user["id"])
    resume = await _openable_resume(db, resume_id, user_id)
    if resume.pdf_revision < resume.revision:
        await db.execute(
            update(Resume)
            .where(Resume.id == resume.id, Resume.user_id == user_id)
            .values(render_error=None, render_asked_at=func.clock_timestamp())
        )
        await db.commit()
        await db.refresh(resume)
        await enqueue_render(req.app, db, resume)
        resume = await resume_service.get_resume(db, resume_id, user_id) or resume
    return await _content_answer(db, resume)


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


@router.post("/{resume_id}/refine")
async def refine_resume(
    resume_id: uuid.UUID,
    request: OutputRefineRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """A change to the resume asked for in a conversation, answered as a stream that ends with
    one `change` or one `error`. Stores nothing and changes no row. Nothing of the message, the
    text or the answer is logged: only the person's id and the kind of failure."""
    user_id = uuid.UUID(current_user["id"])
    resume = await _openable_resume(db, resume_id, user_id)
    try:
        model = await resolve_model(db, user_id, provider=request.provider)
    except NoModelConfigured as e:
        logger.warning("Resume refine refused for user %s: no model", user_id)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    message = request.message.strip()
    if not message:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Write what should change.")
    if len(message) > output_refiner.MAX_MESSAGE:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Use at most {output_refiner.MAX_MESSAGE:,} characters.",
        )
    if output_refiner.has_bad_character(message):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=section_rules.MSG_CHARACTER)
    try:
        draft = content_rules.shape("resume", request.content)
    except content_rules.ContentRefused as refused:
        too_big = any(not p["loc"] and p["msg"] == content_rules.MSG_TOO_BIG for p in refused.problems)
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=content_rules.MSG_TOO_BIG if too_big else CONTENT_UNREADABLE,
        ) from None

    # Everything the call needs is read now, as plain data; the transaction ends before the call.
    if resume.documents is not None:
        source = (await db.execute(select(Resume.source).where(Resume.id == resume.id))).scalar_one_or_none() or {}
    else:
        source = await profile_service.read_data(db, user_id) or {}
    posting = None
    if resume.job_posting_id is not None:
        row = (
            await db.execute(
                select(JobPosting).where(JobPosting.id == resume.job_posting_id, JobPosting.user_id == user_id)
            )
        ).scalar_one_or_none()
        if row is not None:
            posting = {
                "title": row.title,
                "company": row.company,
                "description": row.description,
                "requirements": row.requirements,
            }
    case = output_refiner.Case(
        draft=draft,
        message=message,
        source=source if isinstance(source, dict) else {},
        posting=posting,
        facts={
            "today": output_refiner.today(),
            "pages_asked": resume.page_target,
            "pages_of_pdf": resume.actual_pages,
            "theme": resume.theme,
        },
        before=output_refiner.read_before("resume", request.before),
        turns=output_refiner.read_turns(request.turns),
    )
    await db.commit()

    return refine_stream(
        logger=logger,
        log_name="Resume refine",
        user_id=user_id,
        statuses=["Reading your resume...", "Asking the AI for a change..."],
        start=lambda: output_refiner.propose(db, user_id, model, output_refiner.RESUME, case),
        result=lambda change: ("change", {"sections": change.sections, "note": change.note, "check": change.check, "renamed": change.renamed}),
        keepalive=SSE_KEEPALIVE_SECONDS,
        unexpected=CHANGE_FAILED,
    )
