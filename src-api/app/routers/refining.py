"""What the two conversation routes (`/api/resumes/:id/refine`, `/api/sites/:id/refine`) have in common.

The message, the draft as the page sends it, the posting, and the `change` event. What is read
here is plain data; nothing of the person's text is logged.
"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.job_posting import JobPosting
from app.schemas.refine import OutputRefineRequest
from app.services import content_rules, output_refiner, section_rules

# While the AI call runs the stream sends a comment this often, so that no proxy closes it as idle.
SSE_KEEPALIVE_SECONDS = 15.0
CHANGE_FAILED = "The change could not be made because of an unexpected problem. Nothing was changed. Try again."
CONTENT_UNREADABLE = "The text of this page could not be read. Reload the page and ask again."


def read_message(request: OutputRefineRequest) -> str:
    """The message trimmed, or the 422 with a sentence."""
    message = request.message.strip()
    if not message:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Write what should change.")
    if len(message) > output_refiner.MAX_MESSAGE:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Use at most {output_refiner.MAX_MESSAGE:,} characters.",
        )
    if output_refiner.has_bad_character(message):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=section_rules.MSG_CHARACTER)
    return message


def read_draft(kind: str, request: OutputRefineRequest) -> dict:
    """The draft the page sends, in shape, or the 422 with a sentence."""
    try:
        return content_rules.shape(kind, request.content)
    except content_rules.ContentRefused as refused:
        too_big = any(not p["loc"] and p["msg"] == content_rules.MSG_TOO_BIG for p in refused.problems)
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=content_rules.MSG_TOO_BIG if too_big else CONTENT_UNREADABLE,
        ) from None


async def read_posting(db: AsyncSession, posting_id: uuid.UUID | None, user_id: uuid.UUID) -> dict | None:
    """The person's own posting as the model gets it; None for none, or one that is gone (or not theirs)."""
    if posting_id is None:
        return None
    row = (
        await db.execute(select(JobPosting).where(JobPosting.id == posting_id, JobPosting.user_id == user_id))
    ).scalar_one_or_none()
    if row is None:
        return None
    return {"title": row.title, "company": row.company, "description": row.description, "requirements": row.requirements}


def change_event(change: output_refiner.Change) -> tuple[str, dict]:
    """The one `change` event, the same six fields for a resume and a site."""
    return (
        "change",
        {
            "sections": change.sections,
            "note": change.note,
            "check": change.check,
            "renamed": change.renamed,
            "unmarked": change.unmarked,
            "not_shown": change.not_shown,
        },
    )
