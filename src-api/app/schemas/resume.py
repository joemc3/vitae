import uuid
from typing import Any, Literal

from pydantic import BaseModel, Field


class GeneralResumeRequest(BaseModel):
    theme: str
    page_target: int = Field(default=2, ge=1, le=4)


class TargetedResumeRequest(BaseModel):
    job_posting_id: uuid.UUID
    theme: str
    page_target: int = Field(default=1, ge=1, le=4)


class ResumeResponse(BaseModel):
    id: str
    type: str  # "general" or "targeted"
    theme: str
    page_target: int
    actual_pages: int | None
    status: str
    error_message: str | None
    stale: bool
    # This is the PDF the person's portfolio offers.
    on_portfolio: bool = False
    # The newest ready general resume: the PDF a portfolio offers once it is generated.
    newest_general: bool = False
    # The PDF is older than the text: a save or an edit is waiting for its new PDF (or it failed).
    pdf_behind: bool = False
    job_posting_id: str | None
    job_posting_title: str | None
    generated_at: str | None
    created_at: str


class ResumeContentResponse(BaseModel):
    """The resume's own text, and where its PDF stands."""

    content: dict
    revision: int
    pdf_revision: int
    render_error: str | None
    pages: int | None
    page_target: int
    # This resume's PDF is what stands at the public address of the person's portfolio, so a new
    # PDF becomes public as soon as it is made.
    public: bool = False


class ResumeViewRequest(BaseModel):
    # Anything: `content_rules.shape` answers a wrong form with the places and sentences.
    content: Any = None


class ResumeViewResponse(BaseModel):
    html: str


class ResumeSaveRequest(BaseModel):
    revision: int = Field(ge=0)
    # Anything: `content_rules.check` answers a wrong form with the places and sentences.
    content: Any = None
    reason: Literal["edit", "chat"] = "edit"
