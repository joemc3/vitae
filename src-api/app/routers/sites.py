import asyncio
import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import case, null, select, update
from sqlalchemy.exc import InvalidRequestError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.middleware.auth import get_current_user
from app.models.job_posting import JobPosting
from app.models.profile import Profile
from app.models.site import Site
from app.models.user import User
from app.routers import refining
from app.routers.ai_stream import refine_stream
from app.routers.document_choice import chosen, require_model
from app.schemas.refine import OutputRefineRequest
from app.schemas.sites import (
    AgainRequest,
    PortfolioGenerateRequest,
    SiteContentResponse,
    SitePutBackRequest,
    SiteResponse,
    SiteSavedResponse,
    SiteSaveRequest,
    SiteVersionItem,
    SiteVersionResponse,
    SiteViewRequest,
    SiteViewResponse,
    TargetedGenerateRequest,
)
from app.services import (
    content_rules,
    output_content,
    output_refiner,
    profile_service,
    site_printed,
    site_refiner,
    site_service,
    site_view,
)
from app.services.llm_service import NoModelConfigured, resolve_model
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
SSE_KEEPALIVE_SECONDS = refining.SSE_KEEPALIVE_SECONDS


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
        revision=site.revision,
        edited=site.content_saved_at is not None,
        build_from=site.build_from,
        **site_service.choice_fields(site),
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


async def _choice(db: AsyncSession, user_id: uuid.UUID, document_ids: object) -> list[dict] | None:
    """The documents a request chose. A model is needed only for a choice: a site without one needs
    none to be made (a targeted site then is built from the whole profile)."""
    if document_ids is not None:
        await require_model(db, user_id)
    return await chosen(db, user_id, document_ids)


@router.post("/portfolio", response_model=SiteResponse, status_code=status.HTTP_201_CREATED)
async def generate_portfolio(
    request: PortfolioGenerateRequest,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    user, profile = await _get_user_and_profile(db, user_id)

    # What makes the request impossible comes first, then the model, then the documents: nothing
    # is written until all have passed.
    try:
        await site_service.check_address(db, user_id, user.username, portfolio=True)
    except site_service.AddressTaken as taken:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(taken))
    behind = site_service.page_is_behind(
        await site_service._own_portfolio(db, user_id), request.model_fields_set, request.documents_seen
    )
    if behind:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=behind)
    documents = await _choice(db, user_id, request.document_ids)

    try:
        site = await site_service.create_portfolio_site(
            db=db,
            user_id=user_id,
            profile_id=profile.id,
            username=user.username,
            theme=request.theme,
            documents=documents,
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
        await site_service.check_address(db, user_id, user.username, portfolio=False)
    except site_service.AddressTaken as taken:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(taken))
    documents = await _choice(db, user_id, request.document_ids)

    try:
        site = await site_service.create_targeted_site(
            db=db,
            user_id=user_id,
            profile_id=profile.id,
            job_posting_id=request.job_posting_id,
            username=user.username,
            theme=request.theme,
            documents=documents,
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


def _printed(site: Site) -> dict[str, list[str]]:
    return {section: list(fields) for section, fields in site_printed.printed(site.theme, site.type).items()}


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
        printed=_printed(site),
    )


async def _saved_answer(db: AsyncSession, site: Site, user_id: uuid.UUID) -> SiteSavedResponse:
    """The text, its numbers and the site as it is now."""
    return SiteSavedResponse(
        content=content_rules.normalise("site", site.content),
        revision=site.revision,
        edited=site.content_saved_at is not None,
        printed=_printed(site),
        site=await _answer(db, site, user_id),
    )


async def _after_change(
    req: Request, db: AsyncSession, site_id: uuid.UUID, user_id: uuid.UUID, outcome: str, busy: str, changed: str
) -> SiteSavedResponse:
    """The answer to a save or a put back, once `output_content` has ended its transaction."""
    if outcome in (output_content.NOT_FOUND, output_content.REFUSED):
        await _openable_site(db, site_id, user_id)  # raises the answer for it
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=site_service.BEING_MADE)
    if outcome == output_content.BUSY:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=busy)
    if outcome == output_content.CONFLICT:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=changed)
    site = await site_service.get_site(db, site_id, user_id)
    if site is None:  # deleted this moment
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Site not found")
    if outcome in (output_content.SAVED, output_content.REPUBLISH):
        # With no queue the row ends `failed` with the sentence; the answer is still 200 and says so.
        await enqueue_job(req.app, db, site, "generate_site_job", RETRY_ACTION)
    return await _saved_answer(db, site, user_id)


@router.put("/{site_id}/content", response_model=SiteSavedResponse)
async def save_site_content(
    site_id: uuid.UUID,
    request: SiteSaveRequest,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Store the text as typed (the old one is kept as a version) and publish it, with no model.

    The same text again is a success that stores nothing, so that a save whose answer was lost
    can be sent again; another revision than the stored one is a 409, and so is a save while the
    last one is still being published.
    """
    user_id = uuid.UUID(current_user["id"])
    await fail_overdue(db, Site, user_id)
    if await site_service.get_site(db, site_id, user_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Site not found")
    try:
        _, outcome = await output_content.save_site(db, site_id, user_id, request.revision, request.content, request.reason)
    except content_rules.ContentRefused as refused:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=refused.problems)
    return await _after_change(
        req, db, site_id, user_id, outcome, site_service.STILL_PUBLISHING_SAVE, site_service.CHANGED_SAVE
    )


@router.get("/{site_id}/versions", response_model=list[SiteVersionItem])
async def list_site_versions(
    site_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """The earlier texts kept before a save, a put back or a new build replaced them, newest first, at most 20."""
    user_id = uuid.UUID(current_user["id"])
    await _openable_site(db, site_id, user_id)
    return [
        SiteVersionItem(id=str(v.id), reason=v.reason, created_at=v.created_at.isoformat())
        for v in await output_content.list_site_versions(db, site_id, user_id)
    ]


@router.get("/{site_id}/versions/{version_id}", response_model=SiteVersionResponse)
async def get_site_version(
    site_id: uuid.UUID,
    version_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """One earlier text, brought into shape. Reads only."""
    user_id = uuid.UUID(current_user["id"])
    await _openable_site(db, site_id, user_id)
    version = await output_content.get_site_version(db, site_id, user_id, version_id)
    if version is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Version not found")
    return SiteVersionResponse(
        id=str(version.id),
        reason=version.reason,
        created_at=version.created_at.isoformat(),
        content=content_rules.normalise("site", version.content),
    )


@router.post("/{site_id}/versions/{version_id}/put-back", response_model=SiteSavedResponse)
async def put_back_site_version(
    site_id: uuid.UUID,
    version_id: uuid.UUID,
    request: SitePutBackRequest,
    req: Request,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Make an earlier text the site's text (the present one is kept first) and publish it.

    The text it already is is a success that stores nothing; another revision than the stored one
    is a 409.
    """
    user_id = uuid.UUID(current_user["id"])
    await fail_overdue(db, Site, user_id)
    outcome = (await output_content.put_back_site_version(db, site_id, user_id, version_id, request.revision))[1]
    if outcome == output_content.NO_VERSION:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Version not found")
    if outcome == output_content.NOT_FOUND:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Site not found")
    return await _after_change(
        req, db, site_id, user_id, outcome, site_service.STILL_PUBLISHING_PUT_BACK, site_service.CHANGED_PUT_BACK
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
    request: AgainRequest | None = None,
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
    # What is impossible anyway is said before the model and the documents are looked at (the
    # UPDATE below says it again for a request that lost a race).
    if site.status in ("queued", "generating"):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=BEING_MADE_ALREADY)
    if site.job_posting_id is None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=POSTING_GONE)
    behind = site_service.page_is_behind(
        site, request.model_fields_set if request is not None else set(), request.documents_seen if request is not None else None
    )
    if behind:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=behind)
    documents = await _choice(db, user_id, request.document_ids if request is not None else None)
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
        .values(status="queued", error_message=None, build_from="profile", **site_service.choice_values(documents))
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
    # A build from the profile cannot be done for a targeted site whose posting is gone: the
    # text it has is published instead. Any other site is built as it was asked for.
    to_content = (Site.type == "targeted") & Site.job_posting_id.is_(None) & Site.content.is_not(null())
    # When it turns from the profile to its text, the row stops speaking of the documents the
    # text was not made from (`documents` stays as the last choice asked for).
    forgets = (Site.build_from == "profile") & to_content
    # One conditional UPDATE, so that two quick clicks queue one job.
    moved = await db.execute(
        update(Site)
        .where(Site.id == site_id, Site.user_id == user_id, Site.status == "failed")
        .values(
            status="queued",
            error_message=None,
            build_from=case((to_content, "content"), else_=Site.build_from),
            source=case((forgets, null()), else_=Site.source),
            source_read_at=case((forgets, null()), else_=Site.source_read_at),
            left_out=case((forgets, null()), else_=Site.left_out),
        )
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


@router.post("/{site_id}/refine")
async def refine_site(
    site_id: uuid.UUID,
    request: OutputRefineRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """A change to the site's text asked for in a conversation, answered as a stream that ends with
    one `change` or one `error`. Stores nothing and changes no row. Nothing of the message, the
    text or the answer is logged: only the person's id and the kind of failure.

    What the model may use besides the text is told by `site_service.chat_source`: the source of
    the chosen documents, the profile only when the site has no choice of documents, else nothing
    but the site's own text. The profile is never read for a site made from chosen documents."""
    user_id = uuid.UUID(current_user["id"])
    site = await _openable_site(db, site_id, user_id)
    try:
        model = await resolve_model(db, user_id, provider=request.provider)
    except NoModelConfigured as e:
        logger.warning("Site refine refused for user %s: no model", user_id)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    message = refining.read_message(request)
    draft = refining.read_draft("site", request)

    # Everything the call needs is read now, as plain data; the transaction ends before the call.
    # The choice and what it speaks of are read in one query: a making that starts in between must
    # not be able to give the profile to a row that has documents.
    row = (
        await db.execute(
            select(
                Site.documents, Site.source_read_at, Site.source, Site.content, Site.status, Site.build_from
            ).where(Site.id == site.id, Site.user_id == user_id)
        )
    ).first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Site not found")
    if row.status in ("queued", "generating") and row.build_from == "profile":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=site_service.BEING_MADE)
    chat_source = site_service.chat_source(row)
    if chat_source == "documents":
        source = row.source if isinstance(row.source, dict) else {}
    elif chat_source == "text":
        source = content_rules.normalise("site", row.content)
    else:
        source = await profile_service.read_data(db, user_id) or {}
    posting = await refining.read_posting(db, site.job_posting_id, user_id)
    case = output_refiner.Case(
        draft=draft,
        message=message,
        source=source if isinstance(source, dict) else {},
        posting=posting,
        facts={
            "today": output_refiner.today(),
            "kind": site.type,
            "theme": site.theme,
            "source": chat_source,
            "posting_gone": site.type == "targeted" and posting is None,
        },
        before=output_refiner.read_before("site", request.before),
        turns=output_refiner.read_turns(request.turns),
    )
    await db.commit()

    return refine_stream(
        logger=logger,
        log_name="Site refine",
        user_id=user_id,
        statuses=["Reading your site...", "Asking the AI for a change..."],
        start=lambda: output_refiner.propose(db, user_id, model, site_refiner.SITE, case),
        result=refining.change_event,
        keepalive=SSE_KEEPALIVE_SECONDS,
        unexpected=refining.CHANGE_FAILED,
    )
