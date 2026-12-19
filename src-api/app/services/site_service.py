import secrets
import uuid
from datetime import datetime

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.models.site import Site


class AddressTaken(Exception):
    """The address /<username> is somebody else's portfolio."""

    def __init__(self, username: str):
        super().__init__(username)
        self.username = username

    def __str__(self) -> str:
        return (
            f"The address /{self.username} already belongs to another portfolio. "
            "Choose another username in Settings."
        )


async def _taken_by_another(db: AsyncSession, user_id: uuid.UUID, username: str) -> bool:
    """Whether /<username> is the portfolio of somebody else.

    A username can be freed (its owner chose another) while their portfolio stays at the
    old address; a portfolio keeps the address it was first made with. A site made for the
    new owner of the name would be written into that portfolio's folder.
    """
    result = await db.execute(
        select(Site.id).where(Site.type == "portfolio", Site.output_path == username, Site.user_id != user_id)
    )
    return result.first() is not None


async def check_address(db: AsyncSession, user_id: uuid.UUID, username: str, portfolio: bool) -> None:
    """Raise AddressTaken when a new site would be written into another person's portfolio.

    Said before anything is written, as the creating functions say it again for a request that
    lost a race. A person who has a portfolio regenerates it at its own address.
    """
    if portfolio and await _own_portfolio(db, user_id) is not None:
        return
    if await _taken_by_another(db, user_id, username):
        raise AddressTaken(username)


def generate_slug() -> str:
    """Generate a short, URL-safe random slug."""
    return secrets.token_urlsafe(8)


def is_portfolio_stale(
    profile_updated_at: datetime, site_generated_at: datetime | None
) -> bool:
    """Check if a portfolio site is out of date relative to the profile.

    A site never generated is not out of date: it does not exist yet.
    """
    if site_generated_at is None:
        return False
    return profile_updated_at > site_generated_at


# What a site that cannot be opened is told; `openable_refusal` picks one.
BEING_MADE = "This site is being made. It can be opened when it is ready."
MADE_BEFORE_PORTFOLIO = "This site was made before its text was kept. Regenerate it once to open it here."
MADE_BEFORE_TARGETED = (
    "This site was made before its text was kept. Make it again to open it here; its text will be written anew."
)
NEVER_MADE = "This site has not been made yet, so there is nothing to open."
STILL_PUBLISHING_SAVE = "Your last changes are still being published. Save again when that is done."
STILL_PUBLISHING_PUT_BACK = "Your last changes are still being published. Put it back when that is done."
CHANGED_SAVE = "This site was changed since you opened it. Nothing was saved."
CHANGED_PUT_BACK = "This site was changed since you opened it. Nothing was put back."


def is_publishing(site: Site) -> bool:
    """The saved text is being put on the public page: queued or running, and built from the text."""
    return site.status in ("queued", "generating") and site.build_from == "content"


def openable_refusal(site: Site) -> tuple[int, str] | None:
    """Why a site's text cannot be opened: the HTTP status and the sentence; None when it can.

    A site that failed and has text is openable: a build that failed leaves the old text, and
    the old page stays public. A site that is being published (its saved text is going on the
    public page) can be opened: its text is stored. One place for `content` and `view`, so that
    they answer alike.
    """
    if site.status in ("queued", "generating") and not is_publishing(site):
        return 409, BEING_MADE
    if site.content is None:
        if site.generated_at is None:
            return 404, NEVER_MADE
        return 404, MADE_BEFORE_PORTFOLIO if site.type == "portfolio" else MADE_BEFORE_TARGETED
    return None


def choice_values(documents: list[dict] | None) -> dict:
    """What a request that asks for a making writes about the choice: the choice, and nothing of an earlier one.

    A source of an earlier request is never used by a new one. None is SQL NULL (the columns
    are `none_as_null`), which is what "not made yet" and "the whole profile" are.
    """
    return {"documents": documents, "source": None, "source_read_at": None, "left_out": None}


def forget_source(site: Site) -> None:
    """The stored text is not made from the row's documents (any more): the row stops saying so.

    `documents` stays as the last choice asked for, so that the next Regenerate opens with it
    and one press does not publish the whole profile of a site made from two documents. A text
    published as it is (a save, a put back, "Publish this text") after a making that failed, or
    an earlier text put back from before the last new build, comes here.
    """
    site.source = None
    site.source_read_at = None
    site.left_out = None


def chat_source(site: Site) -> str:
    """What a conversation beside the site may use besides its text, its posting and the person's words.

    `profile`: the row has no choice of documents. `documents`: what was read from the chosen
    ones is there (its date says so; the column `source` is deferred and is not touched here).
    `text`: documents were chosen but nothing read from them is there (a making failed, or an
    earlier text was put back or published): only the site's last saved text, never the profile.
    """
    if site.documents is None:
        return "profile"
    return "documents" if site.source_read_at is not None else "text"


def choice_fields(site: Site) -> dict:
    """What a site's answer says about documents. Needs no `source`: its date says it is there.

    `documents` is the choice while the site is made from the profile, or such a making failed;
    otherwise the choice the stored text was made from, which is there only when its source is.
    """
    making = site.build_from == "profile" and site.status in ("queued", "generating", "failed")
    documents = site.documents if making or site.source_read_at is not None else None
    return {
        "chat_source": chat_source(site),
        "documents": documents,
        "documents_asked": site.documents,
        "left_out": site.left_out if documents is not None else None,
        "step": "reading"
        if site.status == "generating" and site.build_from == "profile" and site.documents is not None and site.source_read_at is None
        else None,
    }


async def _requeue(
    db: AsyncSession, existing: Site, profile_id: uuid.UUID, theme: str, documents: list[dict] | None = None
) -> Site:
    """Queue the person's portfolio to be built from the profile again.

    Every value is written, whatever the row said when it was read: a save that commits in
    between sets `build_from`, and a value set on the loaded row is not sent when it looks the
    same as before, so the site would be built from the text and never regenerated. The same for
    the choice, null included: asking for the whole profile must clear what was chosen.
    """
    await db.execute(
        update(Site)
        .where(Site.id == existing.id)
        .values(
            theme=theme,
            profile_id=profile_id,
            status="queued",
            error_message=None,
            build_from="profile",
            **choice_values(documents),
        )
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    await db.refresh(existing)
    return existing


STALE_SEEN = "What this site is made from was changed since you opened this. Nothing was started. Look at the choice again."
STALE_PAGE = "This page is older than the site's last choice of documents. Reload it and try again. Nothing was started."


def page_is_behind(site: Site | None, fields_set: set[str], seen: object) -> str | None:
    """The sentence for a 409 when a request comes from a page that does not know the site's choice; else None.

    `fields_set` is what the body held (an `again` without a body holds nothing). Present and
    different from the row's ids as a set: the page showed another choice. No `document_ids` at all,
    and the row has a choice: an older page, or another tab, that cannot know of it, and whose
    press would publish the whole profile. An explicit null without `documents_seen` is the whole
    profile, as it always was. No site yet, or none with a choice: nothing to be behind.
    """
    if site is None:
        return None
    row = {str(d.get("id")) for d in site.documents if isinstance(d, dict)} if site.documents is not None else None
    if "documents_seen" in fields_set:
        shown = {str(x) for x in seen} if isinstance(seen, list) else None
        if shown != row:
            return STALE_SEEN
    if "document_ids" not in fields_set and row is not None:
        return STALE_PAGE
    return None


async def _own_portfolio(db: AsyncSession, user_id: uuid.UUID) -> Site | None:
    result = await db.execute(select(Site).where(Site.user_id == user_id, Site.type == "portfolio"))
    return result.scalar_one_or_none()


async def create_portfolio_site(
    db: AsyncSession,
    user_id: uuid.UUID,
    profile_id: uuid.UUID,
    username: str,
    theme: str,
    documents: list[dict] | None = None,
) -> Site:
    """Create or re-queue a portfolio site for generation.

    Raises AddressTaken when /<username> is another person's portfolio. A person whose
    own portfolio exists, at whatever address, regenerates it there.
    """
    existing = await _own_portfolio(db, user_id)
    if existing:
        return await _requeue(db, existing, profile_id, theme, documents)

    if await _taken_by_another(db, user_id, username):
        raise AddressTaken(username)

    site = Site(
        user_id=user_id,
        profile_id=profile_id,
        slug=username,
        type="portfolio",
        theme=theme,
        status="queued",
        output_path=username,
        documents=documents,
    )
    db.add(site)
    try:
        await db.commit()
    except IntegrityError:
        # Two requests at the same moment: the other one made the row first. Whose is it?
        await db.rollback()
        existing = await _own_portfolio(db, user_id)
        if existing:
            return await _requeue(db, existing, profile_id, theme, documents)
        if await _taken_by_another(db, user_id, username):
            raise AddressTaken(username) from None
        raise
    await db.refresh(site)
    return site


async def create_targeted_site(
    db: AsyncSession,
    user_id: uuid.UUID,
    profile_id: uuid.UUID,
    job_posting_id: uuid.UUID,
    username: str,
    theme: str,
    documents: list[dict] | None = None,
) -> Site:
    """Create a targeted site for generation.

    Raises AddressTaken when /<username> is another person's portfolio: the site would be
    written inside that portfolio's folder.
    """
    if await _taken_by_another(db, user_id, username):
        raise AddressTaken(username)
    slug = generate_slug()
    site = Site(
        user_id=user_id,
        profile_id=profile_id,
        job_posting_id=job_posting_id,
        slug=slug,
        type="targeted",
        theme=theme,
        status="queued",
        output_path=f"{username}/{slug}",
        documents=documents,
    )
    db.add(site)
    await db.commit()
    await db.refresh(site)
    return site


async def get_site(
    db: AsyncSession, site_id: uuid.UUID, user_id: uuid.UUID
) -> Site | None:
    result = await db.execute(
        select(Site).options(defer(Site.source)).where(Site.id == site_id, Site.user_id == user_id)
    )
    return result.scalar_one_or_none()


async def list_sites(
    db: AsyncSession, user_id: uuid.UUID
) -> list[Site]:
    result = await db.execute(
        select(Site)
        .options(defer(Site.source))
        .where(Site.user_id == user_id)
        .order_by(Site.created_at.desc())
    )
    return result.scalars().all()


async def delete_site(
    db: AsyncSession, site_id: uuid.UUID, user_id: uuid.UUID
) -> str:
    """Delete a targeted site. Returns the output_path for file cleanup. Raises for portfolio."""
    result = await db.execute(
        select(Site).where(Site.id == site_id, Site.user_id == user_id)
    )
    site = result.scalar_one_or_none()
    if site is None:
        raise ValueError("Site not found")

    if site.type == "portfolio":
        raise ValueError("Cannot delete portfolio site. Regenerate instead.")

    output_path = site.output_path
    await db.delete(site)
    await db.commit()
    return output_path
