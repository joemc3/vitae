import asyncio
import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select, update
from sqlalchemy.exc import InvalidRequestError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.middleware.auth import get_current_user
from app.models.job_posting import JobPosting
from app.models.profile import Profile
from app.models.site import Site
from app.models.user import User
from app.schemas.sites import (
    PortfolioGenerateRequest,
    SiteContentResponse,
    SiteResponse,
    SiteViewRequest,
    SiteViewResponse,
    TargetedGenerateRequest,
)
from app.services import content_rules, site_service, site_view
from app.services.job_queue import enqueue_job, fail_overdue
from app.services.public_files import remove_site_files
from app.services.resume_service import has_public_resume

router = APIRouter(prefix="/api/sites", tags=["sites"])

logger = logging.getLogger(__name__)

RETRY_ACTION = "Press Retry"
DRAW_FAILED = "The page could not be drawn. Try again."
ONLY_TARGETED_AGAIN = "Only a site made for a job posting can be made again. Regenerate the portfolio instead."
POSTING_GONE = (
    "The job posting this site was made for has been deleted, so it cannot be made again. "
    "The site stays as it is."
)
BEING_MADE_ALREADY = "This site is being made already."


def _to_response(site, stale: bool = False, posting: tuple[str, str] | None = None) -> SiteResponse:
    public_url = f"{settings.site_url}/{site.output_path}"
    return SiteResponse(
        id=str(site.id),
        slug=site.slug,
        type=site.type,
        theme=site.theme,
        status=site.status,
        error_message=site.error_message,
        output_path=site.output_path,
        public_url=public_url,
        stale=stale,
        job_posting_id=str(site.job_posting_id) if site.job_posting_id else None,
        tailored=site.tailored,
        job_posting_title=posting[0] if posting else None,
        job_posting_company=posting[1] if posting else None,
        has_content=site.content is not None,
        generated_at=site.generated_at.isoformat() if site.generated_at else None,
        created_at=site.created_at.isoformat(),
        updated_at=site.updated_at.isoformat(),
    )


async def _postings(db: AsyncSession, user_id: uuid.UUID, sites) -> dict[uuid.UUID, tuple[str, str]]:
    """The title and company of the person's postings that `sites` were made for: one query."""
    ids = {s.job_posting_id for s in sites if s.job_posting_id}
    if not ids:
        return {}
    found = await db.execute(
        select(JobPosting.id, JobPosting.title, JobPosting.company).where(
            JobPosting.id.in_(ids), JobPosting.user_id == user_id
        )
    )
    return {row.id: (row.title, row.company) for row in found}


async def _answer(db: AsyncSession, site: Site, user_id: uuid.UUID) -> SiteResponse:
    """The site as the app gets it: with its staleness and the posting's words."""
    postings = await _postings(db, user_id, [site])
    return _to_response(site, stale=await _is_stale(db, site, user_id), posting=postings.get(site.job_posting_id))


async def _get_user_and_profile(db: AsyncSession, user_id: uuid.UUID):
    """Load user and profile, raising if username or profile not set."""
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one()
    if not user.username:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Set a username before generating sites.",
        )

    result = await db.execute(select(Profile).where(Profile.user_id == user_id))
    profile = result.scalar_one_or_none()
    if profile is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Synthesize a profile before generating sites.",
        )

    return user, profile


@router.post("/portfolio", response_model=SiteResponse, status_code=status.HTTP_201_CREATED)
async def generate_portfolio(
    request: PortfolioGenerateRequest,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    user, profile = await _get_user_and_profile(db, user_id)

    try:
        site = await site_service.create_portfolio_site(
            db=db,
            user_id=user_id,
            profile_id=profile.id,
            username=user.username,
            theme=request.theme,
        )
    except site_service.AddressTaken as taken:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(taken))

    await enqueue_job(req.app, db, site, "generate_site_job", RETRY_ACTION)

    return await _answer(db, site, user_id)


@router.post("/targeted", response_model=SiteResponse, status_code=status.HTTP_201_CREATED)
async def generate_targeted(
    request: TargetedGenerateRequest,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    user, profile = await _get_user_and_profile(db, user_id)

    # The posting must be the user's own: its title and company go on the public page.
    result = await db.execute(
        select(JobPosting.id).where(JobPosting.id == request.job_posting_id, JobPosting.user_id == user_id)
    )
    if result.first() is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job posting not found")

    try:
        site = await site_service.create_targeted_site(
            db=db,
            user_id=user_id,
            profile_id=profile.id,
            job_posting_id=request.job_posting_id,
            username=user.username,
            theme=request.theme,
        )
    except site_service.AddressTaken as taken:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(taken))

    await enqueue_job(req.app, db, site, "generate_site_job", RETRY_ACTION)

    return await _answer(db, site, user_id)


@router.get("", response_model=list[SiteResponse])
async def list_sites(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    await fail_overdue(db, Site, user_id)
    sites = await site_service.list_sites(db, user_id)

    # Check staleness for portfolio
    result = await db.execute(select(Profile).where(Profile.user_id == user_id))
    profile = result.scalar_one_or_none()

    postings = await _postings(db, user_id, sites)
    responses = []
    for s in sites:
        stale = False
        if s.type == "portfolio" and profile:
            stale = site_service.is_portfolio_stale(profile.updated_at, s.generated_at)
        responses.append(_to_response(s, stale=stale, posting=postings.get(s.job_posting_id)))
    return responses


async def _is_stale(db: AsyncSession, site, user_id: uuid.UUID) -> bool:
    if site.type != "portfolio":
        return False
    result = await db.execute(select(Profile).where(Profile.user_id == user_id))
    profile = result.scalar_one_or_none()
    return profile is not None and site_service.is_portfolio_stale(profile.updated_at, site.generated_at)


@router.get("/{site_id}", response_model=SiteResponse)
async def get_site(
    site_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    await fail_overdue(db, Site, user_id)
    site = await site_service.get_site(db, site_id, user_id)
    if site is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Site not found")

    return await _answer(db, site, user_id)


async def _openable_site(db: AsyncSession, site_id: uuid.UUID, user_id: uuid.UUID) -> Site:
    """The person's site when its text can be opened; else the HTTP answer for why not."""
    await fail_overdue(db, Site, user_id)
    site = await site_service.get_site(db, site_id, user_id)
    if site is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Site not found")
    refusal = site_service.openable_refusal(site)
    if refusal is not None:
        raise HTTPException(status_code=refusal[0], detail=refusal[1])
    return site


@router.get("/{site_id}/content", response_model=SiteContentResponse)
async def get_site_content(
    site_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """What the site says, brought into shape. Stores nothing."""
    site = await _openable_site(db, site_id, uuid.UUID(current_user["id"]))
    return SiteContentResponse(
        content=content_rules.normalise("site", site.content),
        revision=site.revision,
        edited=site.content_saved_at is not None,
    )


@router.post("/{site_id}/view", response_model=SiteViewResponse)
async def view_site_draft(
    site_id: uuid.UUID,
    request: SiteViewRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """A draft as the site's page, with marks, in the site's theme. Stores nothing."""
    user_id = uuid.UUID(current_user["id"])
    site = await _openable_site(db, site_id, user_id)
    try:
        draft = content_rules.shape("site", request.content)
    except content_rules.ContentRefused as refused:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=refused.problems)

    # What the next build would find, read now; the transaction ends before node runs.
    has_resume = await has_public_resume(db, user_id)
    photo_path = (await db.execute(select(Profile.photo_path).where(Profile.id == site.profile_id))).scalar_one_or_none()
    posting = None
    if site.job_posting_id:
        row = (
            await db.execute(
                select(JobPosting.title, JobPosting.company).where(
                    JobPosting.id == site.job_posting_id, JobPosting.user_id == user_id
                )
            )
        ).first()
        if row is not None:
            posting = {"title": row.title, "company": row.company}
    # Let go of the row's state first: a rollback expires what is loaded, and drawing reads the site.
    db.expunge(site)
    await db.rollback()

    try:
        html = await site_view.draw(draft, site, posting, has_resume, bool(photo_path))
    except site_view.DrawFailed:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=DRAW_FAILED)
    return SiteViewResponse(html=html)


@router.post("/{site_id}/again", response_model=SiteResponse)
async def make_site_again(
    site_id: uuid.UUID,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Build a targeted site anew from the profile and the posting: same address and theme."""
    user_id = uuid.UUID(current_user["id"])
    await fail_overdue(db, Site, user_id)
    site = await site_service.get_site(db, site_id, user_id)
    if site is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Site not found")
    if site.type != "targeted":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=ONLY_TARGETED_AGAIN)
    # One conditional UPDATE, so that two quick presses queue one job. A deleted posting
    # empties job_posting_id: the build would have nothing to tailor to.
    moved = await db.execute(
        update(Site)
        .where(
            Site.id == site_id,
            Site.user_id == user_id,
            Site.status.in_(("ready", "failed")),
            Site.job_posting_id.is_not(None),
        )
        .values(status="queued", error_message=None, build_from="profile")
    )
    await db.commit()
    try:
        await db.refresh(site)
    except InvalidRequestError:  # deleted this moment
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Site not found") from None
    if moved.rowcount == 0:
        if site.status in ("queued", "generating"):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=BEING_MADE_ALREADY)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=POSTING_GONE)

    await enqueue_job(req.app, db, site, "generate_site_job", RETRY_ACTION)
    return await _answer(db, site, user_id)


@router.post("/{site_id}/retry", response_model=SiteResponse)
async def retry_site(
    site_id: uuid.UUID,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Run a failed site again, portfolio or targeted."""
    user_id = uuid.UUID(current_user["id"])
    # One conditional UPDATE, so that two quick clicks queue one job.
    moved = await db.execute(
        update(Site)
        .where(Site.id == site_id, Site.user_id == user_id, Site.status == "failed")
        .values(status="queued", error_message=None)
    )
    await db.commit()
    site = await site_service.get_site(db, site_id, user_id)
    if site is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Site not found")
    if moved.rowcount == 0:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Only a site that failed can be retried.")

    await enqueue_job(req.app, db, site, "generate_site_job", RETRY_ACTION)
    return await _answer(db, site, user_id)


@router.delete("/{site_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_site(
    site_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    try:
        output_path = await site_service.delete_site(db, site_id, user_id)
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        )

    # The row went first (committed above), then the files. A build still running checks
    # for its row after its last write, so whichever of the two comes second removes them.
    await asyncio.to_thread(remove_site_files, output_path)

    return None
