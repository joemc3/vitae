"""What goes into the folder nginx serves, and what is taken out of it again.

Everything under the output folder is public except `resumes/`, which nginx answers 404.
The API and the worker both write here, so every removal has to cope with the other side
writing at the same moment.
"""

import asyncio
import hashlib
import logging
import os
import re
import shutil
import time
import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import settings
from app.models.site import Site
from app.services.resume_service import newest_general_resume

logger = logging.getLogger(__name__)

# The shape of a targeted site's slug (secrets.token_urlsafe(8)).
SLUG_SHAPE = re.compile(r"^[A-Za-z0-9_-]{11}$")
PHOTO_FOLDER = "profile-photo"


def remove_site_files(output_path: str) -> None:
    """Remove a site's folder. Never raises: a build may still be adding files to it."""
    target = Path(settings.output_dir) / output_path
    try:
        for _ in range(5):
            shutil.rmtree(target, ignore_errors=True)
            if not target.exists():
                return
            time.sleep(0.2)
        logger.error(f"Files of the deleted site {output_path} could not all be removed")
    except Exception as e:
        logger.error(f"Removing {output_path} failed: {type(e).__name__}: {e}")


async def remove_files_of_deleted_site(
    session_factory: async_sessionmaker, site_id: uuid.UUID, output_path: str
) -> None:
    """Call after the last write of a build: if the site was deleted meanwhile, remove what it wrote.

    The API commits the deletion of the row before it removes the folder, so of the API
    and the build, whichever runs second sees the other's work and cleans up. The row is
    read in a transaction of its own, never in the one the build used.
    """
    try:
        async with session_factory() as session:
            found = (await session.execute(select(Site.id).where(Site.id == site_id))).first()
        if found is None:
            logger.info(f"Site {site_id} was deleted while it was built; removing {output_path}")
            await asyncio.to_thread(remove_site_files, output_path)
    except Exception as e:
        logger.error(f"Could not check whether site {site_id} was deleted: {type(e).__name__}: {e}")


def _slug_folders(root: Path) -> set[str]:
    """`<owner>/<slug>` for every folder that looks like a generated targeted site."""
    found = set()
    if not root.is_dir():
        return found
    for owner in root.iterdir():
        # resumes/ holds PDFs, never sites.
        if owner.name == "resumes" or owner.is_symlink() or not owner.is_dir():
            continue
        for child in owner.iterdir():
            if SLUG_SHAPE.match(child.name) and not child.is_symlink() and (child / "index.html").is_file():
                found.add(f"{owner.name}/{child.name}")
    return found


async def remove_deleted_sites(session_factory: async_sessionmaker) -> None:
    """Remove the folders of targeted sites whose row is gone (a build wrote them after the deletion).

    Folders are listed first and rows read second: a site created in between has its row
    already, so it is never taken for a deleted one. Next.js's own folders in a site
    (`_next`, `404`, `themes`, ...) and a portfolio's folder do not have a slug's shape.
    """
    folders = await asyncio.to_thread(_slug_folders, Path(settings.output_dir))
    async with session_factory() as session:
        known = set((await session.execute(select(Site.output_path))).scalars().all())
    for path in sorted(folders - known):
        logger.warning(f"Removing {path}: no site has this address")
        await asyncio.to_thread(remove_site_files, path)


def photo_name(source: Path) -> str:
    """The published photo's file name: made from its content, so a new photo has a new address."""
    return f"{hashlib.sha256(source.read_bytes()).hexdigest()[:16]}{source.suffix.lower()}"


def publish_photo(site_dir: Path, source: Path | None, name: str | None) -> None:
    """Put the photo in the site's folder under `name`; remove any other file there, or the folder if no photo."""
    folder = site_dir / PHOTO_FOLDER
    if source is None or name is None:
        shutil.rmtree(folder, ignore_errors=True)
        return
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / name
    if not target.exists():
        temporary = folder / f".{uuid.uuid4().hex}.tmp"
        try:
            shutil.copyfile(source, temporary)
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)
    for other in folder.iterdir():
        if other.name != name:
            other.unlink(missing_ok=True)


async def _publication(session: AsyncSession, user_id: uuid.UUID) -> tuple[Path | None, Path | None]:
    """The PDF that should be public, and the portfolio folder it goes into (None where there is none)."""
    output_path = (
        await session.execute(select(Site.output_path).where(Site.user_id == user_id, Site.type == "portfolio"))
    ).scalar_one_or_none()
    folder = Path(settings.output_dir) / output_path if output_path else None
    if folder is None or not folder.is_dir():
        return None, None
    resume = await newest_general_resume(session, user_id)
    source = Path(resume.file_path) if resume and resume.file_path else None
    return (source if source and source.is_file() else None), folder


def _put(source: Path | None, folder: Path | None) -> None:
    if folder is None:
        return
    target = folder / "resume.pdf"
    if source is None:
        target.unlink(missing_ok=True)
        return
    temporary = folder / f".resume-{uuid.uuid4().hex}.tmp"
    try:
        shutil.copyfile(source, temporary)
        os.replace(temporary, target)
    except FileNotFoundError:
        # The PDF was deleted while it was copied: there is nothing to publish.
        target.unlink(missing_ok=True)
    finally:
        temporary.unlink(missing_ok=True)


async def publish_general_resume(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Make `<portfolio>/resume.pdf` the newest ready general resume, or remove it if there is none.

    Called after a resume is made or deleted and after the portfolio is built. After
    writing it reads the rows again and starts over if the answer changed, so that a
    deletion happening at the same moment wins.
    """
    for _ in range(3):
        wanted = await _publication(session, user_id)
        await asyncio.to_thread(_put, *wanted)
        if await _publication(session, user_id) == wanted:
            return
    logger.warning(f"The published resume of user {user_id} kept changing; the last one written stays")
