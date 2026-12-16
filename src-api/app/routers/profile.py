import asyncio
import contextlib
import json
import logging
import uuid

from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.middleware.auth import get_current_user
from pydantic import TypeAdapter, ValidationError

from app.schemas.profile import (
    Award,
    Basics,
    Certification,
    Education,
    Experience,
    LanguageSkill,
    ProfileData,
    ProfileResponse,
    Project,
    Publication,
    SectionUpdate,
    Skill,
    SynthesizeRequest,
    Volunteer,
)
from app.services import profile_service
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

SECTION_TYPES: dict[str, TypeAdapter] = {
    "basics": TypeAdapter(Basics),
    "skills": TypeAdapter(list[Skill]),
    "experience": TypeAdapter(list[Experience]),
    "education": TypeAdapter(list[Education]),
    "certifications": TypeAdapter(list[Certification]),
    "projects": TypeAdapter(list[Project]),
    "publications": TypeAdapter(list[Publication]),
    "awards": TypeAdapter(list[Award]),
    "volunteer": TypeAdapter(list[Volunteer]),
    "languages": TypeAdapter(list[LanguageSkill]),
}


def _checked_section(section: str, raw: object) -> object:
    """A section as it is stored: validated, without empty fields. Null is the empty section."""
    adapter = SECTION_TYPES[section]
    if raw is None:
        raw = {} if section in profile_service.DICT_SECTIONS else []
    try:
        return adapter.dump_python(adapter.validate_python(raw), exclude_none=True, mode="json")
    except ValidationError as e:
        # Fields and reasons only: the input is the person's own text.
        problems = [{"loc": list(err["loc"]), "msg": err["msg"]} for err in e.errors(include_input=False, include_url=False)]
        raise HTTPException(status_code=422, detail=problems)


@router.put("/sections/{section}", response_model=ProfileResponse)
async def save_section_endpoint(
    section: SectionName,
    body: SectionUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Save one section, if it is still as the page opened it. Other sections are never touched."""
    user_id = uuid.UUID(current_user["id"])
    base = _checked_section(section, body.base)
    value = _checked_section(section, body.value)
    try:
        profile = await profile_service.save_section(db, user_id, section, base, value)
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
            # The client went away mid-synthesis: do not leave the AI call running.
            if task is not None and not task.done():
                task.cancel()
                # Let it finish unwinding before the request's database session closes.
                with contextlib.suppress(BaseException):
                    await task

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        # Tell nginx not to buffer the stream, so each event reaches the page as it is sent.
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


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
    resized = resize_photo(data, file.content_type or "image/jpeg")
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

    return FileResponse(str(full_path))
