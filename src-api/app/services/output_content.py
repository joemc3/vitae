"""Saving what a resume (and later a site) shows, with the version it replaces.

Everything here runs in the caller's session. `keep_version` adds to the caller's
transaction and never commits; `save_resume` ends the transaction it begins (commit when
something was stored, rollback otherwise, so that the row's lock is let go).
"""

import copy
import uuid

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.output_version import OutputVersion
from app.models.profile import Profile
from app.models.resume import Resume
from app.services import content_rules
from app.services.resume_generator import stored_content
from app.services.resume_service import openable_refusal

VERSIONS_KEPT = 20
# What replaced the content: the person's typing, the chat, a put back, a make again.
REASONS = ("edit", "chat", "put_back", "again")

NOT_FOUND = "not_found"
REFUSED = "refused"  # being made, or no text: `resume_service.openable_refusal` says which
CONFLICT = "conflict"
UNCHANGED = "unchanged"
SAVED = "saved"


async def keep_version(db: AsyncSession, row, content: dict, reason: str) -> None:
    """`content` as a version of `row` (a Resume or a Site) at its present revision; only the newest 20 stay.

    Dated with the clock at this moment, as the profile's versions are: `now()` would give
    the start of the transaction.
    """
    assert reason in REASONS
    owner = {"resume_id": row.id} if isinstance(row, Resume) else {"site_id": row.id}
    db.add(
        OutputVersion(
            user_id=row.user_id,
            content=copy.deepcopy(content),
            revision=row.revision,
            reason=reason,
            created_at=func.clock_timestamp(),
            **owner,
        )
    )
    await db.flush()
    column = OutputVersion.resume_id if isinstance(row, Resume) else OutputVersion.site_id
    newest = (
        select(OutputVersion.id)
        .where(column == row.id)
        .order_by(OutputVersion.created_at.desc(), OutputVersion.id.desc())
        .limit(VERSIONS_KEPT)
    )
    await db.execute(delete(OutputVersion).where(column == row.id, OutputVersion.id.not_in(newest)))


async def save_resume(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID, revision: int, content: object, reason: str
) -> tuple[Resume | None, str]:
    """Store a resume's text as the person typed it. Returns the row and what happened.

    The outcome is one of NOT_FOUND, REFUSED, CONFLICT, UNCHANGED, SAVED. Raises
    `content_rules.ContentRefused` for a draft that cannot be saved (nothing is locked yet).

    The resume row is locked and the profile only read (a row of revision 0 needs its
    basics): `write_profile` locks the profile and then the resumes, so locking the profile
    after the resume could make the two wait for each other.
    """
    assert reason in ("edit", "chat")
    draft = content_rules.check("resume", content)
    try:
        resume = (
            await db.execute(
                select(Resume)
                .where(Resume.id == resume_id, Resume.user_id == user_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if resume is None:
            await db.rollback()
            return None, NOT_FOUND
        if openable_refusal(resume) is not None:
            await db.rollback()
            return resume, REFUSED

        profile_data = {}
        if resume.revision < 1:
            profile = (await db.execute(select(Profile).where(Profile.id == resume.profile_id))).scalar_one_or_none()
            profile_data = profile.data if profile else {}
        stored = stored_content(resume.tailored_content, resume.revision, profile_data)

        if draft == content_rules.tidied("resume", stored):
            # Success whatever revision the page names: a save whose answer was lost is sent
            # again. Only a PDF that is behind is asked for again.
            if resume.pdf_revision < resume.revision:
                resume.render_error = None
                resume.render_asked_at = func.clock_timestamp()
                await db.commit()
                await db.refresh(resume)
            else:
                await db.rollback()
            return resume, UNCHANGED

        if revision != resume.revision:
            await db.rollback()
            return resume, CONFLICT

        await keep_version(db, resume, stored, reason)
        resume.tailored_content = draft
        resume.revision = resume.revision + 1
        resume.content_saved_at = func.clock_timestamp()
        resume.render_asked_at = func.clock_timestamp()
        resume.render_error = None
        await db.commit()
        await db.refresh(resume)
        return resume, SAVED
    except BaseException:
        await db.rollback()
        raise
