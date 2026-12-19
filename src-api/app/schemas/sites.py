import uuid
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.schemas.resume import DocumentRef, LeftOut

# Every state a site can be in. The admin app has the same list (SiteStatus in
# src-ui/src/types/api.ts) and shows a badge, the polling and the Visit link by it.
SiteStatus = Literal["queued", "generating", "ready", "failed"]


class PortfolioGenerateRequest(BaseModel):
    theme: str
    # Ids of the documents to make it from; null: the whole profile. Anything is taken here:
    # `document_scope.choose` answers a wrong choice with one sentence. A body without the field
    # at all, for a site that has a choice, is a page older than that choice (`model_fields_set`).
    document_ids: Any = None
    # The ids of the choice the dialog opened with (null: none). A press from a page that is behind
    # the site's row is refused instead of publishing something else than was asked for.
    documents_seen: Any = None


class TargetedGenerateRequest(BaseModel):
    job_posting_id: uuid.UUID
    theme: str
    document_ids: Any = None


class AgainRequest(BaseModel):
    # The whole body is optional; see `PortfolioGenerateRequest` for the two fields.
    document_ids: Any = None
    documents_seen: Any = None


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
    # The documents the row speaks of: while it is made from the profile, or such a making failed,
    # the choice of that making; otherwise the documents the stored text was made from (null when
    # it was not, or that is not known any more). `documents_asked` is the last choice asked for,
    # whether or not the text came from it, which is what a dialog opens with; null is the whole
    # profile. `left_out` is null whenever `documents` is. `step` is "reading" while the chosen
    # documents are read, before the site itself is written.
    documents: list[DocumentRef] | None = None
    documents_asked: list[DocumentRef] | None = None
    left_out: list[LeftOut] | None = None
    step: Literal["reading"] | None = None
    # What a conversation beside the page may use besides its text, the posting and the person's
    # words: what was read from the chosen documents, the profile as it is now (no choice of
    # documents), or only the site's last saved text (documents were chosen, nothing read from
    # them is there; the profile is never used then).
    chat_source: Literal["profile", "documents", "text"] = "profile"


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
