import uuid
from typing import Literal

from pydantic import BaseModel

# Every state a site can be in. The admin app has the same list (SiteStatus in
# src-ui/src/types/api.ts) and shows a badge, the polling and the Visit link by it.
SiteStatus = Literal["queued", "generating", "ready", "failed"]


class PortfolioGenerateRequest(BaseModel):
    theme: str


class TargetedGenerateRequest(BaseModel):
    job_posting_id: uuid.UUID
    theme: str


class SiteResponse(BaseModel):
    id: str
    slug: str
    type: str
    theme: str
    status: SiteStatus
    error_message: str | None
    output_path: str
    public_url: str
    stale: bool
    job_posting_id: str | None
    tailored: bool | None = None
    generated_at: str | None
    created_at: str
    updated_at: str
