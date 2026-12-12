from fastapi import APIRouter
from pydantic import BaseModel

from app.config import settings
from app.services.document_parser import UPLOAD_EXTENSIONS

router = APIRouter(prefix="/api/config", tags=["config"])


class PublicConfig(BaseModel):
    """Settings the sign-in and register pages need before anyone is signed in.

    Add a field here only if it is safe to show to the open internet.
    """

    registration_enabled: bool
    # What the document upload accepts, so the upload screen offers exactly that.
    upload_extensions: list[str]
    max_upload_size_mb: int


@router.get("", response_model=PublicConfig)
async def get_public_config() -> PublicConfig:
    return PublicConfig(
        registration_enabled=settings.registration_enabled,
        upload_extensions=UPLOAD_EXTENSIONS,
        max_upload_size_mb=settings.max_upload_size_mb,
    )
