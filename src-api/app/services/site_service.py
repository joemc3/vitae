import secrets
import uuid
from datetime import datetime

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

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


async def _requeue(db: AsyncSession, existing: Site, profile_id: uuid.UUID, theme: str) -> Site:
    """Queue the person's portfolio to be built from the profile again.

    Every value is written, whatever the row said when it was read: a save that commits in
    between sets `build_from`, and a value set on the loaded row is not sent when it looks the
    same as before, so the site would be built from the text and never regenerated.
    """
    await db.execute(
        update(Site)
        .where(Site.id == existing.id)
        .values(theme=theme, profile_id=profile_id, status="queued", error_message=None, build_from="profile")
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    await db.refresh(existing)
    return existing


async def _own_portfolio(db: AsyncSession, user_id: uuid.UUID) -> Site | None:
    result = await db.execute(select(Site).where(Site.user_id == user_id, Site.type == "portfolio"))
    return result.scalar_one_or_none()


async def create_portfolio_site(
    db: AsyncSession,
    user_id: uuid.UUID,
    profile_id: uuid.UUID,
    username: str,
    theme: str,
) -> Site:
    """Create or re-queue a portfolio site for generation.

    Raises AddressTaken when /<username> is another person's portfolio. A person whose
    own portfolio exists, at whatever address, regenerates it there.
    """
    existing = await _own_portfolio(db, user_id)
    if existing:
        return await _requeue(db, existing, profile_id, theme)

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
    )
    db.add(site)
    try:
        await db.commit()
    except IntegrityError:
        # Two requests at the same moment: the other one made the row first. Whose is it?
        await db.rollback()
        existing = await _own_portfolio(db, user_id)
        if existing:
            return await _requeue(db, existing, profile_id, theme)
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
    )
    db.add(site)
    await db.commit()
    await db.refresh(site)
    return site


async def get_site(
    db: AsyncSession, site_id: uuid.UUID, user_id: uuid.UUID
) -> Site | None:
    result = await db.execute(
        select(Site).where(Site.id == site_id, Site.user_id == user_id)
    )
    return result.scalar_one_or_none()


async def list_sites(
    db: AsyncSession, user_id: uuid.UUID
) -> list[Site]:
    result = await db.execute(
        select(Site)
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
