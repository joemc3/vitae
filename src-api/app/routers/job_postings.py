import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.middleware.auth import get_current_user
from app.schemas.job_postings import (
    JobPostingCreate,
    JobPostingDraft,
    JobPostingResponse,
    JobPostingUpdate,
    ParseRequest,
    ScrapeRequest,
)
from app.services import job_posting_service
from app.services.job_posting_extractor import (
    ExtractionFailed,
    extract_from_text,
    extract_from_url,
    log_failure,
)
from app.services.job_posting_service import InvalidPosting
from app.services.llm_service import NoModelConfigured, resolve_model

router = APIRouter(prefix="/api/job-postings", tags=["job-postings"])
logger = logging.getLogger(__name__)


def _to_response(posting) -> JobPostingResponse:
    return JobPostingResponse(
        id=str(posting.id),
        title=posting.title,
        company=posting.company,
        description=posting.description,
        source_url=posting.source_url,
        raw_text=posting.raw_text,
        requirements=posting.requirements,
        created_at=posting.created_at.isoformat(),
        updated_at=posting.updated_at.isoformat(),
    )


async def _get_selected_model(db: AsyncSession, user_id: uuid.UUID) -> str:
    """The user's chosen model in LiteLLM form. Raises 400 if none is set up."""
    try:
        return await resolve_model(db, user_id)
    except NoModelConfigured as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


def _refusal(failure: ExtractionFailed) -> HTTPException:
    """422 with the sentence (a 502 can be replaced by a proxy's own page); 500 for what nobody foresaw."""
    code = status.HTTP_500_INTERNAL_SERVER_ERROR if failure.kind == "other" else status.HTTP_422_UNPROCESSABLE_ENTITY
    return HTTPException(status_code=code, detail=failure.sentence)


def _draft(draft: dict, source: str, user_id: uuid.UUID) -> JobPostingDraft:
    try:
        return JobPostingDraft(**draft)
    except Exception as e:  # pydantic's error would print the posting
        failure = ExtractionFailed("other", error_class=type(e).__name__)
        log_failure(source, user_id, failure)
        raise _refusal(failure) from None


@router.post("", response_model=JobPostingResponse, status_code=status.HTTP_201_CREATED)
async def create_job_posting(
    request: JobPostingCreate,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    try:
        posting = await job_posting_service.create_job_posting(
            db=db,
            user_id=user_id,
            title=request.title,
            company=request.company,
            description=request.description,
            source_url=request.source_url,
            raw_text=request.raw_text,
            requirements=request.requirements,
        )
    except InvalidPosting as e:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(e)) from None
    return _to_response(posting)


@router.post("/from-url", response_model=JobPostingDraft)
async def scrape_job_posting(
    request: ScrapeRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    model = await _get_selected_model(db, user_id)

    try:
        draft = await extract_from_url(url=request.url, model=model, user_id=user_id, db=db)
    except ExtractionFailed as e:
        raise _refusal(e) from None

    return _draft(draft, "from-url", user_id)


@router.post("/from-text", response_model=JobPostingDraft)
async def parse_job_posting(
    request: ParseRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    model = await _get_selected_model(db, user_id)

    try:
        draft = await extract_from_text(raw_text=request.raw_text, model=model, user_id=user_id, db=db)
    except ExtractionFailed as e:
        raise _refusal(e) from None

    return _draft(draft, "from-text", user_id)


@router.get("", response_model=list[JobPostingResponse])
async def list_job_postings(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    postings = await job_posting_service.list_job_postings(db, user_id)
    return [_to_response(p) for p in postings]


@router.get("/{posting_id}", response_model=JobPostingResponse)
async def get_job_posting(
    posting_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    posting = await job_posting_service.get_job_posting(db, posting_id, user_id)
    if posting is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job posting not found")
    return _to_response(posting)


@router.put("/{posting_id}", response_model=JobPostingResponse)
async def update_job_posting(
    posting_id: uuid.UUID,
    request: JobPostingUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    try:
        posting = await job_posting_service.update_job_posting(
            db, posting_id, user_id, **request.model_dump(exclude_none=True)
        )
    except InvalidPosting as e:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(e)) from None
    if posting is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job posting not found")
    return _to_response(posting)


@router.delete("/{posting_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_job_posting(
    posting_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    deleted = await job_posting_service.delete_job_posting(db, posting_id, user_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job posting not found")
    return None
