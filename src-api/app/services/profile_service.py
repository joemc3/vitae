import copy
import uuid
from collections.abc import Callable
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.models.profile import Profile
from app.services.resume_service import mark_resumes_stale


# Sections where the value is a dict (merged key-by-key on patch)
DICT_SECTIONS = {"basics"}

# The sections a person can save one at a time.
LIST_SECTIONS = (
    "skills",
    "experience",
    "education",
    "certifications",
    "projects",
    "publications",
    "awards",
    "volunteer",
    "languages",
)
SECTIONS = ("basics", *LIST_SECTIONS)


class ProfileMissing(ValueError):
    """The profile to change does not exist."""


async def get_profile(db: AsyncSession, user_id: uuid.UUID) -> Profile | None:
    result = await db.execute(
        select(Profile).where(Profile.user_id == user_id)
    )
    return result.scalar_one_or_none()


async def _lock_profile(db: AsyncSession, user_id: uuid.UUID) -> Profile | None:
    # populate_existing: a row this session read before the lock was taken may be older
    # than what another request has committed since.
    result = await db.execute(
        select(Profile)
        .where(Profile.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def write_profile(
    db: AsyncSession,
    user_id: uuid.UUID,
    change: Callable[[dict], dict],
    *,
    create: bool = False,
    fields: dict | None = None,
) -> Profile:
    """The one way profile data is written: save, section, patch and synthesis all come here.

    The row is locked, `change` gets a copy of what is stored and returns the new data (it
    may raise to refuse; nothing is written then), and when the data differs, resumes are
    marked stale in the same transaction. A write that changes nothing leaves `updated_at`
    alone, because the portfolio looks out of date by it. A write that changes something
    dates it with the clock at that moment, after the lock is taken: `now()` would give the
    start of the transaction, and a synthesis keeps one open during its whole AI call.
    `fields` sets other columns (guidance, generated_at) with the same data.
    """
    for attempt in range(2):
        profile = await _lock_profile(db, user_id)
        try:
            if profile is None:
                if not create:
                    raise ProfileMissing("No profile exists to change")
                profile = Profile(user_id=user_id, data=change({}), updated_at=func.clock_timestamp())
                for name, value in (fields or {}).items():
                    setattr(profile, name, value)
                db.add(profile)
            else:
                old = profile.data or {}
                new = change(copy.deepcopy(old))
                changed = new != old
                if changed:
                    # A new object: JSONB columns do not see changes made inside the old one.
                    profile.data = new
                    profile.updated_at = func.clock_timestamp()
                for name, value in (fields or {}).items():
                    if getattr(profile, name) != value:
                        setattr(profile, name, value)
                if not changed:
                    if db.is_modified(profile):
                        # Only the extra fields moved: not a change of the profile, so
                        # updated_at keeps its value (a named column is not touched by onupdate).
                        flag_modified(profile, "updated_at")
                else:
                    await db.flush()
                    await mark_resumes_stale(db, user_id)
            await db.commit()
        except IntegrityError:
            # Two first writes at the same moment: the other one won the row; this one
            # goes round again and finds it.
            await db.rollback()
            if attempt == 1:
                raise
            continue
        except BaseException:
            await db.rollback()
            raise
        await db.refresh(profile)
        return profile
    raise AssertionError("unreachable")


async def update_profile(db: AsyncSession, user_id: uuid.UUID, data: dict) -> Profile:
    return await write_profile(db, user_id, lambda old: data, create=True)


async def patch_profile(db: AsyncSession, user_id: uuid.UUID, patch: dict) -> Profile:
    def merge(old: dict) -> dict:
        merged = old
        for key, value in patch.items():
            if key in DICT_SECTIONS and key in merged and isinstance(merged[key], dict) and isinstance(value, dict):
                merged[key] = {**merged[key], **value}
            else:
                merged[key] = value
        return merged

    return await write_profile(db, user_id, merge)


async def replace_generated(
    db: AsyncSession, user_id: uuid.UUID, data: dict, guidance: str | None, generated_at: datetime
) -> Profile:
    """A synthesis result: the whole profile, with the guidance it was made with."""
    return await write_profile(
        db,
        user_id,
        lambda old: data,
        create=True,
        fields={"guidance": guidance, "generated_at": generated_at},
    )


class SectionConflict(Exception):
    """The stored section is neither what the page opened with nor what it wants to save."""


def normalise_section(section: str, value: object) -> object:
    """Missing, null and empty are equal (an entry with nothing in it too); compared this way on both sides."""

    def clean(v: object) -> object:
        if isinstance(v, dict):
            out = {k: clean(x) for k, x in v.items()}
            return {k: x for k, x in out.items() if x is not None and x != [] and x != {}}
        if isinstance(v, list):
            items = [clean(x) for x in v]
            return [x for x in items if x is not None and x != {}]
        return v

    cleaned = clean(value)
    if cleaned is None or cleaned == [] or cleaned == {}:
        return {} if section in DICT_SECTIONS else []
    return cleaned


async def save_section(db: AsyncSession, user_id: uuid.UUID, section: str, base: object, value: object) -> Profile:
    """Save one section if it is still as the page opened it (`base`), or already as it wants it."""

    def replace(old: dict) -> dict:
        stored = normalise_section(section, old.get(section))
        if stored == normalise_section(section, value):
            return old
        if stored != normalise_section(section, base):
            raise SectionConflict()
        old[section] = value
        return old

    return await write_profile(db, user_id, replace)
