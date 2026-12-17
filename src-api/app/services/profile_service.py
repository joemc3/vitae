import copy
import uuid
from collections.abc import Callable
from datetime import datetime

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.models.profile import Profile
from app.models.profile_version import ProfileVersion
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

# Earlier versions kept for each person.
VERSIONS_KEPT = 20
REASONS = ("refine", "synthesize", "put_back")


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
    keep: str | None = None,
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
    `keep` names why the old data is replaced: when the data changes and there was a profile,
    the stored data goes into a version first, in the same transaction, and the versions
    beyond the newest VERSIONS_KEPT of that person are deleted.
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
                    if keep is not None:
                        await _keep_version(db, user_id, old, keep)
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


async def _keep_version(db: AsyncSession, user_id: uuid.UUID, data: dict, reason: str) -> None:
    """The stored data verbatim as a version, then the versions over the newest VERSIONS_KEPT go.

    Dated with the clock at this moment, as the profile's own change is: `now()` would give
    the start of the transaction.
    """
    assert reason in REASONS
    db.add(
        ProfileVersion(user_id=user_id, data=copy.deepcopy(data), reason=reason, created_at=func.clock_timestamp())
    )
    await db.flush()
    newest = (
        select(ProfileVersion.id)
        .where(ProfileVersion.user_id == user_id)
        .order_by(ProfileVersion.created_at.desc(), ProfileVersion.id.desc())
        .limit(VERSIONS_KEPT)
    )
    await db.execute(
        delete(ProfileVersion).where(ProfileVersion.user_id == user_id, ProfileVersion.id.not_in(newest))
    )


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
        keep="synthesize",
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


class ProfileExists(Exception):
    """A profile already exists, so one is not started by hand."""


async def create_by_hand(db: AsyncSession, user_id: uuid.UUID, name: object) -> Profile:
    """Start a profile with only a name. Never replaces one: `expected=None` means no profile.

    The name goes through the rules of the basics section, so the same sentences come back
    as from saving that section. Two requests at the same moment: one wins the row, the
    other is told a profile exists.
    """
    prepared = section_rules.prepare("basics", {}, {"name": name})
    basics = section_rules.compose(prepared, {})
    if not isinstance(basics.get("name"), str) or not basics["name"].strip():
        # The basics form lets a name be left blank only when none is stored; here there is none.
        raise section_rules.SectionRefused([{"loc": ["name"], "msg": section_rules.MSG_NAME}])
    try:
        return await write_profile(
            db, user_id, lambda old: {"basics": basics}, create=True, expected=None
        )
    except ProfileChanged:
        raise ProfileExists()


# --- A proposal from the text box, and the versions ----------------------------------------


class ProposalConflict(Exception):
    """The stored profile is neither the one a proposal was made from nor what it would make."""


class ProposalRefused(Exception):
    """A proposal that cannot be saved. The message is one sentence, with no text of the person's."""


def describe_refusal(section: str, problems: list[dict], limit: int = 1) -> str:
    """Where and why, for a person or a model, from the problems section_rules found."""
    return " ".join(section_rules.describe_problem(section, p) for p in problems[:limit])


def _proposal_sections(base: object, sections: object) -> dict[str, section_rules.Prepared]:
    if not isinstance(base, dict) or not isinstance(sections, dict) or not sections:
        raise ProposalRefused("This proposal has nothing to save.")
    prepared: dict[str, section_rules.Prepared] = {}
    for name, value in sections.items():
        if name not in SECTIONS:
            raise ProposalRefused("This proposal names a part of the profile that does not exist.")
        base_section = base.get(name)
        if name == "basics":
            # The photo is never part of a proposal: what is stored stays.
            if isinstance(base_section, dict) and isinstance(value, dict):
                value = {k: v for k, v in value.items() if k != "photo"}
                if base_section.get("photo") is not None:
                    value["photo"] = base_section["photo"]
        try:
            prepared[name] = section_rules.prepare(name, base_section, value)
        except section_rules.SectionRefused as refused:
            raise ProposalRefused(f"This proposal cannot be saved. {describe_refusal(name, refused.problems)}")
    return prepared


def _is_base(stored: dict, base: object) -> bool:
    """Every section of the stored profile equals `base`, as a page showed it."""
    base = base if isinstance(base, dict) else {}
    return all(section_rules.same_section(name, stored.get(name), base.get(name)) for name in SECTIONS)


async def accept_proposal(db: AsyncSession, user_id: uuid.UUID, base: object, sections: object) -> Profile:
    """Store what a proposal changed, if the profile is still the one it was made from.

    Every section goes through section_rules, as a save by hand does, and all of them are
    stored together with the old profile kept as a version, in one transaction. Raises
    ProposalRefused (nothing written), ProposalConflict (nothing written), ProfileMissing.
    The answer is worked out from `base` and `sections` alone, so the same request sent
    again finds the stored profile already so and is a success that keeps no second version.
    """
    prepared = _proposal_sections(base, sections)

    def replace(old: dict) -> dict:
        composed = {name: section_rules.compose(prep, old.get(name)) for name, prep in prepared.items()}
        if all(section_rules.same_section(name, old.get(name), value) for name, value in composed.items()):
            return old
        if not _is_base(old, base):
            raise ProposalConflict()
        for name, value in composed.items():
            old[name] = value
        return old

    return await write_profile(db, user_id, replace, keep="refine")


async def list_versions(db: AsyncSession, user_id: uuid.UUID) -> list[ProfileVersion]:
    result = await db.execute(
        select(ProfileVersion)
        .where(ProfileVersion.user_id == user_id)
        .order_by(ProfileVersion.created_at.desc(), ProfileVersion.id.desc())
        .limit(VERSIONS_KEPT)
    )
    return list(result.scalars().all())


async def get_version(db: AsyncSession, user_id: uuid.UUID, version_id: uuid.UUID) -> ProfileVersion | None:
    result = await db.execute(
        select(ProfileVersion).where(ProfileVersion.id == version_id, ProfileVersion.user_id == user_id)
    )
    return result.scalar_one_or_none()


class PutBackConflict(Exception):
    """The stored profile is neither the one the page compared with nor already the version."""


async def put_back(db: AsyncSession, user_id: uuid.UUID, version: ProfileVersion, base: object) -> Profile:
    """The version's data becomes the profile; the profile it replaces is kept first.

    `base` is the profile the page compared the version with: when the stored profile is
    another one by now, PutBackConflict and nothing is written (the check is made under the
    row's lock). When the profile already is that data, nothing is kept and nothing changes,
    whatever `base` is, so an answer that was lost can be asked for again. Photo, guidance
    and the date of the last synthesis are not part of a version and stay.
    """
    data = copy.deepcopy(version.data)

    def replace(old: dict) -> dict:
        if data == old:
            return old
        if not _is_base(old, base):
            raise PutBackConflict()
        return data

    return await write_profile(db, user_id, replace, keep="put_back")
