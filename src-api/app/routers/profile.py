import asyncio
import contextlib
import json
import logging
import uuid

from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse, StreamingResponse
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.middleware.auth import get_current_user
from app.schemas.profile import (
    ProfileData,
    ProfileResponse,
    ProfileStart,
    ProfileVersionDetail,
    ProfileVersionSummary,
    PutBackRequest,
    RefineAcceptRequest,
    RefineRequest,
    SectionUpdate,
    SynthesizeRequest,
)
from app.services import profile_refiner, profile_service, section_rules
from app.services.employers import group_indexes
from app.services.llm_service import LLMError, NoModelConfigured, resolve_model
from app.services.photo_service import delete_photo, resize_photo, save_photo, validate_photo
from app.services.profile_synthesizer import synthesize_profile

router = APIRouter(prefix="/api/profile", tags=["profile"])
logger = logging.getLogger(__name__)

# A synthesis over many documents can run for minutes. While it runs, the stream
# sends an SSE comment this often so that no proxy on the way (the UI's nginx,
# the reverse proxy in front of it) closes the connection as idle.
SSE_KEEPALIVE_SECONDS = 15.0


async def _end(task: asyncio.Task | None) -> None:
    """The stream is over (it ended, or the client went away): do not leave the AI call running.

    A call still running is cancelled and let finish unwinding before the request's database
    session closes. One that has already failed is awaited too, so that its error is retrieved:
    left alone, asyncio logs "Task exception was never retrieved" with the error's text, which
    may hold the person's words.
    """
    if task is None:
        return
    if not task.done():
        task.cancel()
    with contextlib.suppress(BaseException):
        await task


def profile_response(profile) -> ProfileResponse:
    """Every answer that carries the profile is made here, so none of them lacks a field."""
    return ProfileResponse(
        id=str(profile.id),
        data=ProfileData(**profile.data),
        guidance=profile.guidance,
        photo_path=profile.photo_path,
        generated_at=profile.generated_at.isoformat() if profile.generated_at else None,
        created_at=profile.created_at.isoformat(),
        updated_at=profile.updated_at.isoformat(),
        experience_groups=group_indexes(profile.data.get("experience")),
    )


@router.get("", response_model=ProfileResponse)
async def get_profile(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    profile = await profile_service.get_profile(db, user_id)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No profile exists")
    return profile_response(profile)


@router.post("", response_model=ProfileResponse, status_code=status.HTTP_201_CREATED)
async def create_profile_endpoint(
    body: ProfileStart,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Start a profile by hand, with a name. Create only: it never replaces a profile."""
    user_id = uuid.UUID(current_user["id"])
    try:
        profile = await profile_service.create_by_hand(db, user_id, body.name)
    except section_rules.SectionRefused as refused:
        raise HTTPException(status_code=422, detail=refused.problems)
    except profile_service.ProfileExists:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A profile already exists. Nothing was changed.",
        )
    return profile_response(profile)


@router.put("", response_model=ProfileResponse)
async def update_profile_endpoint(
    data: ProfileData,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    profile = await profile_service.update_profile(db, user_id, data.model_dump(exclude_none=True))
    return profile_response(profile)


@router.patch("", response_model=ProfileResponse)
async def patch_profile_endpoint(
    data: ProfileData,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    try:
        profile = await profile_service.patch_profile(db, user_id, data.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    return profile_response(profile)


SectionName = Literal[
    "basics", "skills", "experience", "education", "certifications",
    "projects", "publications", "awards", "volunteer", "languages",
]


@router.put("/sections/{section}", response_model=ProfileResponse)
async def save_section_endpoint(
    section: SectionName,
    body: SectionUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Save one section, if it is still as the page opened it. Other sections are never touched."""
    user_id = uuid.UUID(current_user["id"])
    try:
        profile = await profile_service.save_section(db, user_id, section, body.base, body.value)
    except section_rules.SectionRefused as refused:
        # Places and sentences only: what was typed is not sent back, and not logged.
        raise HTTPException(status_code=422, detail=refused.problems)
    except profile_service.ProfileMissing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No profile exists")
    except profile_service.SectionConflict:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This section was changed somewhere else since you opened it. Nothing was saved.",
        )
    return profile_response(profile)


@router.post("/synthesize")
async def synthesize_profile_endpoint(
    request: SynthesizeRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])

    # Resolved before the stream starts, so a model that is not set up is a plain 400:
    # a page that predates the stream's error handling still shows that.
    try:
        model = await resolve_model(db, user_id, provider=request.provider, model=request.model)
    except NoModelConfigured as e:
        logger.warning("Profile synthesis refused for user %s: %s", user_id, e)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    async def event_stream():
        task: asyncio.Task | None = None
        try:
            yield _sse_event("status", {"message": "Analyzing documents..."})
            yield _sse_event("status", {"message": "Synthesizing profile..."})

            task = asyncio.create_task(
                synthesize_profile(db=db, user_id=user_id, model=model, guidance=request.guidance)
            )
            while True:
                done, _ = await asyncio.wait({task}, timeout=SSE_KEEPALIVE_SECONDS)
                if done:
                    break
                yield ": keepalive\n\n"
            profile_data, profile = task.result()

            yield _sse_event("status", {"message": "Processing response..."})

            # Emit non-empty sections
            profile_dict = profile_data.model_dump(exclude_none=True)
            for section_name, section_content in profile_dict.items():
                yield _sse_event("section", {"section": section_name, "content": section_content})

            yield _sse_event("complete", {"profile_id": str(profile.id)})

        except Exception as e:
            reason = synthesis_failure_reason(e)
            logger.error("Profile synthesis failed for user %s: %s", user_id, reason)
            yield _sse_event("error", {"message": reason if isinstance(e, ValueError) else f"Synthesis failed: {reason}"})
        finally:
            await _end(task)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        # Tell nginx not to buffer the stream, so each event reaches the page as it is sent.
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


NO_PROFILE_TO_CHANGE = "There is no profile to change yet."
PROPOSAL_STALE = "Your profile was changed since this was proposed. Nothing was saved."
PUT_BACK_STALE = "Your profile was changed since this was shown. Nothing was put back."
REFINE_FAILED = "The change could not be proposed because of an unexpected problem. Nothing was changed. Try again."


@router.post("/refine")
async def refine_profile_endpoint(
    request: RefineRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """A change asked for in plain words, answered as a stream that ends with a proposal or an
    error. Nothing is saved. Nothing of the instruction, the profile or the answer is logged:
    only the person's id and the kind of failure."""
    user_id = uuid.UUID(current_user["id"])

    try:
        model = await resolve_model(db, user_id, provider=request.provider)
    except NoModelConfigured as e:
        logger.warning("Profile refine refused for user %s: no model", user_id)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    data = await profile_service.read_data(db, user_id)
    if data is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NO_PROFILE_TO_CHANGE)

    instruction = request.instruction.strip()
    if not instruction:
        raise HTTPException(status_code=422, detail="Write what should change.")
    if len(instruction) > profile_refiner.MAX_INSTRUCTION:
        raise HTTPException(status_code=422, detail=f"Use at most {profile_refiner.MAX_INSTRUCTION:,} characters.")

    # What the page is shown and sends back: in the shape of an answer's `data`.
    base = ProfileData(**data).model_dump(mode="json")

    async def event_stream():
        task: asyncio.Task | None = None
        try:
            yield _sse_event("status", {"message": "Reading your profile..."})
            yield _sse_event("status", {"message": "Asking the AI for a proposal..."})
            task = asyncio.create_task(profile_refiner.propose(db, user_id, model, instruction, data))
            while True:
                done, _ = await asyncio.wait({task}, timeout=SSE_KEEPALIVE_SECONDS)
                if done:
                    break
                yield ": keepalive\n\n"
            proposal = task.result()
            yield _sse_event("proposal", {"base": base, "sections": proposal.sections, "note": proposal.note})
        except profile_refiner.RefineFailed as e:
            logger.error("Profile refine failed for user %s: %s", user_id, e.kind)
            yield _sse_event("error", {"message": str(e)})
        except LLMError as e:
            logger.error("Profile refine failed for user %s: %s", user_id, e.kind)
            said = str(e).rstrip()
            end = "" if said.endswith((".", "!", "?")) else "."
            yield _sse_event("error", {"message": f"{said}{end} Nothing was changed."})
        except Exception as e:
            # The type only: what an unexpected error says may hold the person's text.
            logger.error("Profile refine failed for user %s: %s", user_id, type(e).__name__)
            yield _sse_event("error", {"message": REFINE_FAILED})
        finally:
            await _end(task)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/refine/accept", response_model=ProfileResponse)
async def accept_refinement_endpoint(
    body: RefineAcceptRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Store a proposal, with the old profile kept as a version, if the profile is still the
    one it was made from (or already is what it would make)."""
    user_id = uuid.UUID(current_user["id"])
    try:
        profile = await profile_service.accept_proposal(db, user_id, body.base, body.sections)
    except profile_service.ProposalRefused as e:
        raise HTTPException(status_code=422, detail=str(e))
    except profile_service.ProfileMissing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NO_PROFILE_TO_CHANGE)
    except profile_service.ProposalConflict:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=PROPOSAL_STALE)
    return profile_response(profile)


def _version_id(text: str) -> uuid.UUID:
    try:
        return uuid.UUID(text)
    except ValueError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="There is no such earlier version.")


async def _own_version(db: AsyncSession, user_id: uuid.UUID, text: str):
    version = await profile_service.get_version(db, user_id, _version_id(text))
    if version is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="There is no such earlier version.")
    return version


@router.get("/versions", response_model=list[ProfileVersionSummary])
async def list_versions_endpoint(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    versions = await profile_service.list_versions(db, user_id)
    return [
        ProfileVersionSummary(id=str(v.id), reason=v.reason, created_at=v.created_at.isoformat()) for v in versions
    ]


@router.get("/versions/{version_id}", response_model=ProfileVersionDetail)
async def get_version_endpoint(
    version_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    version = await _own_version(db, uuid.UUID(current_user["id"]), version_id)
    return ProfileVersionDetail(
        id=str(version.id),
        reason=version.reason,
        created_at=version.created_at.isoformat(),
        data=ProfileData(**version.data),
    )


@router.post("/versions/{version_id}/put-back", response_model=ProfileResponse)
async def put_back_endpoint(
    version_id: str,
    body: PutBackRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    version = await _own_version(db, user_id, version_id)
    try:
        profile = await profile_service.put_back(db, user_id, version, body.base)
    except profile_service.ProfileMissing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NO_PROFILE_TO_CHANGE)
    except profile_service.PutBackConflict:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=PUT_BACK_STALE)
    return profile_response(profile)


def synthesis_failure_reason(e: Exception) -> str:
    """A one-line reason safe for the log: no API key (LLMError messages are redacted
    in llm_service) and no document text (only our own messages, or the first line of
    an unexpected error, which for database errors leaves out the bound parameters)."""
    if isinstance(e, (LLMError, ValueError)):
        text = str(e)
    else:
        first_line = (str(e).splitlines() or [""])[0]
        text = f"{type(e).__name__}: {first_line}" if first_line else type(e).__name__
    return " ".join(text.split())[:500]


def _sse_event(event_type: str, data: dict) -> str:
    return f"event: {event_type}\ndata: {json.dumps(data)}\n\n"


@router.post("/photo", response_model=ProfileResponse)
async def upload_photo(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    profile = await profile_service.get_profile(db, user_id)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No profile exists")

    try:
        validate_photo(file.content_type or "", file.size or 0)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    data = await file.read()
    try:
        resized = resize_photo(data, file.content_type or "image/jpeg")
    except (OSError, ValueError, Image.DecompressionBombError):
        # Cut short, damaged or not an image at all: nothing is stored.
        raise HTTPException(
            status_code=422,
            detail="This image could not be read. It may be damaged or cut short. Try another file.",
        )
    rel_path = save_photo(user_id, resized, file.content_type or "image/jpeg")

    profile.photo_path = rel_path
    await db.commit()
    await db.refresh(profile)

    return profile_response(profile)


@router.delete("/photo", response_model=ProfileResponse)
async def remove_photo(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    profile = await profile_service.get_profile(db, user_id)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No profile exists")

    if profile.photo_path:
        delete_photo(profile.photo_path)
        profile.photo_path = None
        await db.commit()
        await db.refresh(profile)

    return profile_response(profile)


@router.get("/photo/file")
async def get_photo_file(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_id = uuid.UUID(current_user["id"])
    profile = await profile_service.get_profile(db, user_id)
    if profile is None or not profile.photo_path:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No photo")

    full_path = Path(settings.upload_dir) / profile.photo_path
    if not full_path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Photo file missing")

    return FileResponse(str(full_path), headers={"Cache-Control": "no-store"})
