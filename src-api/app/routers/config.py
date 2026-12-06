from fastapi import APIRouter
from pydantic import BaseModel

from app.config import settings

router = APIRouter(prefix="/api/config", tags=["config"])


class PublicConfig(BaseModel):
    """Settings the sign-in and register pages need before anyone is signed in.

    Add a field here only if it is safe to show to the open internet.
    """

    registration_enabled: bool


@router.get("", response_model=PublicConfig)
async def get_public_config() -> PublicConfig:
    return PublicConfig(registration_enabled=settings.registration_enabled)
