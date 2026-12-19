import uuid
from typing import Any, Literal

from pydantic import BaseModel, Field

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
    # The posting a targeted site was made for, as the person has it now; null for a portfolio and
    # when the posting was deleted.
    job_posting_title: str | None = None
    job_posting_company: str | None = None
    # A page can be opened (the text was kept when it was built); false for a site made before.
    has_content: bool = False
    generated_at: str | None
    created_at: str
    updated_at: str
    # The revision of the stored text (0 when it has none), whether the person saved changes since
    # the last build from the profile, and what the next or running build uses: the profile (and a
    # model, for a targeted site) or the stored text.
    revision: int = 0
    edited: bool = False
    build_from: Literal["profile", "content"] = "profile"


class SiteContentResponse(BaseModel):
    content: dict
    revision: int
    # The person saved changes since the site was made (a new build starts from the profile).
    edited: bool
    # What the site's page shows with a place to edit it: section -> fields (`site_printed.printed`).
    printed: dict[str, list[str]] = {}


class SiteSavedResponse(SiteContentResponse):
    # The site as it is now: the page learns at once that its text is being published.
    site: SiteResponse


class SiteSaveRequest(BaseModel):
    revision: int = Field(ge=0)
    # Anything: `content_rules.shape` answers a wrong form with the places and sentences.
    content: Any = None
    reason: Literal["edit", "chat"] = "edit"


class SitePutBackRequest(BaseModel):
    # The revision the page opened; the put back is refused when the site has moved on.
    revision: int = Field(ge=0)


class SiteVersionItem(BaseModel):
    id: str
    # What replaced it: edit, chat, put_back or again.
    reason: str
    created_at: str


class SiteVersionResponse(SiteVersionItem):
    content: dict


class SiteViewRequest(BaseModel):
    content: dict


class SiteViewResponse(BaseModel):
    html: str
