"""Saving what a resume shows, with the version it replaces; keeping what a site showed before a new build.

Everything here runs in the caller's session. `keep_version` adds to the caller's
transaction and never commits; `save_resume` ends the transaction it begins (commit when
something was stored, rollback otherwise, so that the row's lock is let go). The worker's
`_store_site_content` calls `keep_version` for a site, in the transaction that stores the new text.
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
NO_VERSION = "no_version"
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


async def _lock_resume(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID
) -> tuple[Resume | None, str | None, dict]:
    """The person's resume with its row locked, and the text it holds now (brought into shape).

    The outcome is None when the text can be worked on, else NOT_FOUND or REFUSED (the
    transaction is ended then). The profile is only read, and only for a row of revision 0, which
    needs its basics: `write_profile` locks the profile and then the resumes, so locking the
    profile after the resume could make the two wait for each other.
    """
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
        return None, NOT_FOUND, {}
    if openable_refusal(resume) is not None:
        await db.rollback()
        return resume, REFUSED, {}
    profile_data = {}
    if resume.revision < 1:
        profile = (await db.execute(select(Profile).where(Profile.id == resume.profile_id))).scalar_one_or_none()
        profile_data = profile.data if profile else {}
    return resume, None, stored_content(resume.tailored_content, resume.revision, profile_data)


async def _replace_content(
    db: AsyncSession, resume: Resume, stored: dict, new: dict, revision: int, reason: str
) -> tuple[Resume, str]:
    """Make `new` (tidied) the resume's text, in the transaction that holds its lock. UNCHANGED, CONFLICT or SAVED.

    What equals the stored text is a success whatever revision it names, so that a call whose
    answer was lost can be sent again; only a PDF that is behind is asked for again. Another
    revision than the stored one is a conflict. Otherwise the old text is kept as a version and
    the new one takes the next revision, with its PDF asked for. Ends the transaction.
    """
    if new == content_rules.tidied("resume", stored):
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
    resume.tailored_content = new
    resume.revision = resume.revision + 1
    resume.content_saved_at = func.clock_timestamp()
    resume.render_asked_at = func.clock_timestamp()
    resume.render_error = None
    await db.commit()
    await db.refresh(resume)
    return resume, SAVED


async def save_resume(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID, revision: int, content: object, reason: str
) -> tuple[Resume | None, str]:
    """Store a resume's text as the person typed it. Returns the row and what happened.

    The outcome is one of NOT_FOUND, REFUSED, CONFLICT, UNCHANGED, SAVED. Raises
    `content_rules.ContentRefused` for a draft that cannot be saved (nothing is locked yet).
    """
    assert reason in ("edit", "chat")
    draft = content_rules.check("resume", content)
    try:
        resume, outcome, stored = await _lock_resume(db, resume_id, user_id)
        if outcome is not None:
            return resume, outcome
        return await _replace_content(db, resume, stored, draft, revision, reason)
    except BaseException:
        await db.rollback()
        raise


async def list_versions(db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID) -> list[OutputVersion]:
    """The kept earlier texts of the person's resume, newest first, at most 20. Reads only."""
    found = await db.execute(
        select(OutputVersion)
        .where(OutputVersion.resume_id == resume_id, OutputVersion.user_id == user_id)
        .order_by(OutputVersion.created_at.desc(), OutputVersion.id.desc())
        .limit(VERSIONS_KEPT)
    )
    return list(found.scalars().all())


async def get_version(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID, version_id: uuid.UUID
) -> OutputVersion | None:
    """One kept text of the person's resume; None for an unknown one, another person's, or another resume's."""
    return (
        await db.execute(
            select(OutputVersion).where(
                OutputVersion.id == version_id,
                OutputVersion.resume_id == resume_id,
                OutputVersion.user_id == user_id,
            )
        )
    ).scalar_one_or_none()


async def put_back_version(
    db: AsyncSession, resume_id: uuid.UUID, user_id: uuid.UUID, version_id: uuid.UUID, revision: int
) -> tuple[Resume | None, str]:
    """Make an earlier text the resume's text; the present one is kept first. Built like `save_resume`.

    The outcome is one of NOT_FOUND, REFUSED, NO_VERSION, CONFLICT, UNCHANGED, SAVED. The version
    is read after the resume's row is locked, and its text before the new version can push the
    oldest one out. A version with no name in its basics can be put back all the same.
    """
    try:
        resume, outcome, stored = await _lock_resume(db, resume_id, user_id)
        if outcome is not None:
            return resume, outcome
        version = await get_version(db, resume_id, user_id, version_id)
        if version is None:
            await db.rollback()
            return resume, NO_VERSION
        wanted = content_rules.tidied("resume", content_rules.normalise("resume", version.content))
        return await _replace_content(db, resume, stored, wanted, revision, "put_back")
    except BaseException:
        await db.rollback()
        raise
