import copy
import uuid
from collections.abc import Callable
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.models.profile import Profile
from app.services import section_rules
from app.services.resume_service import mark_resumes_stale


# Sections where the value is a dict (merged key-by-key on patch)
DICT_SECTIONS = section_rules.DICT_SECTIONS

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


class ProfileChanged(ValueError):
    """The profile's data is no longer what a long-running job started from; its message is for a person."""


PROFILE_CHANGED_MEANWHILE = (
    "Your profile was changed while this was running, so the new one was not saved. "
    "Start again if you still want to replace it."
)

_ANY = object()


async def read_data(db: AsyncSession, user_id: uuid.UUID) -> dict | None:
    """A copy of the profile's data as committed now, or None when there is no profile.

    Fresh from the database, not from what the session read before.
    """
    result = await db.execute(
        select(Profile).where(Profile.user_id == user_id).execution_options(populate_existing=True)
    )
    profile = result.scalar_one_or_none()
    return None if profile is None else copy.deepcopy(profile.data or {})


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
    expected: object = _ANY,
) -> Profile:
    """The one way profile data is written: save, section, patch and synthesis all come here.

    The row is locked, `change` gets a copy of what is stored and returns the new data (it
    may raise to refuse; nothing is written then), and when the data differs, resumes are
    marked stale in the same transaction. A write that changes nothing leaves `updated_at`
    alone, because the portfolio looks out of date by it. A write that changes something
    dates it with the clock at that moment, after the lock is taken: `now()` would give the
    start of the transaction, and a synthesis keeps one open during its whole AI call.
    `fields` sets other columns (guidance, generated_at) with the same data. `expected`
    is what the caller read before it began a long job (`read_data`: the data, or None for
    no profile): when the locked row is not that, nothing is written (ProfileChanged).
    """
    for attempt in range(2):
        profile = await _lock_profile(db, user_id)
        try:
            if expected is not _ANY and (None if profile is None else (profile.data or {})) != expected:
                raise ProfileChanged(PROFILE_CHANGED_MEANWHILE)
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
    db: AsyncSession,
    user_id: uuid.UUID,
    data: dict,
    guidance: str | None,
    generated_at: datetime,
    expected: object = _ANY,
) -> Profile:
    """A synthesis result: the whole profile, with the guidance it was made with.

    `expected`: the data the synthesis started from (`read_data`); changed meanwhile, nothing is stored.
    """
    return await write_profile(
        db,
        user_id,
        lambda old: data,
        create=True,
        fields={"guidance": guidance, "generated_at": generated_at},
        expected=expected,
    )


class SectionConflict(Exception):
    """The stored section is neither what the page opened with nor what it wants to save."""


async def save_section(db: AsyncSession, user_id: uuid.UUID, section: str, base: object, value: object) -> Profile:
    """Save one section if it is still as the page opened it (`base`), or already as it wants it.

    Raises section_rules.SectionRefused (nothing written) for what is typed wrongly. The
    answer to a request is worked out from `base` and `value` alone, plus the stored
    entries that stay as they are, so sending the same request again is a success.
    """
    prepared = section_rules.prepare(section, base, value)

    def replace(old: dict) -> dict:
        stored = old.get(section)
        result = section_rules.compose(prepared, stored)
        if section_rules.same_section(section, stored, result):
            return old
        if not section_rules.same_section(section, stored, prepared.base):
            raise SectionConflict()
        old[section] = result
        return old

    return await write_profile(db, user_id, replace)
