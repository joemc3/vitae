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

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import settings
from app.models.resume import Resume
from app.models.site import Site
from app.services.resume_service import newest_general_resume, resume_pdf_path

logger = logging.getLogger(__name__)

# The shape of a targeted site's slug (secrets.token_urlsafe(8)).
SLUG_SHAPE = re.compile(r"^[A-Za-z0-9_-]{11}$")
# What a build puts in a site's folder; a build that was killed may have left only some.
SITE_FILES = ("index.html", "404.html", "404", "_next")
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
            if not SLUG_SHAPE.match(child.name) or child.is_symlink():
                continue
            if any((child / name).exists() for name in SITE_FILES):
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


def _published_resumes(root: Path) -> list[Path]:
    """Every `<folder>/resume.pdf` a visitor can fetch."""
    if not root.is_dir():
        return []
    return [p for p in sorted(root.glob("*/resume.pdf")) if p.parent.name != "resumes"]


def _same_bytes(one: Path, other: Path) -> bool:
    try:
        return one.stat().st_size == other.stat().st_size and one.read_bytes() == other.read_bytes()
    except FileNotFoundError:  # the API deletes resumes while the worker starts
        return False


async def _move_if_published(
    session: AsyncSession, copies: list[Path], resume_id: uuid.UUID, user_id: uuid.UUID, stored: Path
) -> None:
    """Move a resume's PDF to the general folder if one of the public copies was made from it."""
    wanted = resume_pdf_path(user_id, resume_id, general=True)
    if stored == wanted:
        return
    for copy in copies:
        if await asyncio.to_thread(_same_bytes, copy, stored):
            break
    else:
        return
    wanted.parent.mkdir(parents=True, exist_ok=True)
    await asyncio.to_thread(shutil.copyfile, stored, wanted)
    # The row first: killed in between, it must not name a file that is gone.
    moved = await session.execute(update(Resume).where(Resume.id == resume_id).values(file_path=str(wanted)))
    await session.commit()
    if moved.rowcount == 0:  # deleted meanwhile
        wanted.unlink(missing_ok=True)
    stored.unlink(missing_ok=True)
    logger.info(f"Resume {resume_id} is a general one; moved from {stored} to {wanted}")


async def settle_published_resumes(session_factory: async_sessionmaker) -> None:
    """At the worker's start: every public resume is a portfolio's, and comes from a stored one.

    Before December 2026 a general resume was stored beside the targeted ones, and copied
    to `/<username>/resume.pdf` whether or not a portfolio was there. The row cannot say
    that it is a general one, but its PDF can: only general ones were copied, byte for
    byte. Those move to the general folder, so that they stay on the portfolio; copies
    outside a portfolio, or of a resume deleted since, are removed.
    """
    copies = await asyncio.to_thread(_published_resumes, Path(settings.output_dir))
    async with session_factory() as session:
        rows = (
            await session.execute(
                select(Resume.id, Resume.user_id, Resume.file_path).where(
                    Resume.status == "ready", Resume.job_posting_id.is_(None), Resume.file_path.is_not(None)
                )
            )
        ).all()
        not_moved = set()
        for resume_id, user_id, file_path in rows:
            # One by one: what stops one must not leave the others behind.
            try:
                await _move_if_published(session, copies, resume_id, user_id, Path(file_path))
            except Exception as e:
                await session.rollback()
                not_moved.add(user_id)
                logger.error(f"Resume {resume_id} could not be moved: {type(e).__name__}: {e}")

        portfolios = (
            await session.execute(select(Site.output_path, Site.user_id).where(Site.type == "portfolio"))
        ).all()
        folders = {path for path, _ in portfolios}
        for copy in copies:
            if copy.parent.name not in folders:
                logger.warning(f"Removing {copy.parent.name}/resume.pdf: no portfolio has this address")
                copy.unlink(missing_ok=True)
        for _, user_id in portfolios:
            # Where a move failed the public copy stays: the next start needs it to try again.
            if user_id not in not_moved:
                await publish_general_resume(session, user_id)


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


def publish_pages(built: Path, public: Path) -> None:
    """Copy a finished build into the site's public folder. Called while the site's row is locked.

    The files of `_next` go first and the pages last, so that no page names a file that is not
    there yet; each file is written beside its place and moved into it, so that nobody reads half
    of one. Contents only, not modes or times. A `preview` folder an earlier version of the
    generator published is removed; nothing else is.
    """
    public.mkdir(parents=True, exist_ok=True)
    shutil.rmtree(public / "preview", ignore_errors=True)

    def order(path: Path) -> int:
        relative = path.relative_to(built)
        if relative.parts[0] == "_next":
            return 0
        return 2 if path.suffix == ".html" or path.name == "404" else 1

    files = sorted((p for p in built.rglob("*") if p.is_file()), key=lambda p: (order(p), str(p)))
    for source in files:
        target = public / source.relative_to(built)
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.parent / f".{uuid.uuid4().hex}.tmp"
        try:
            shutil.copyfile(source, temporary)
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)


def _identity(path: Path) -> tuple[int, int, int] | None:
    """Which file this is right now: a PDF is replaced at its path, so the path alone says nothing."""
    try:
        stat = path.stat()
    except OSError:
        return None
    return stat.st_ino, stat.st_mtime_ns, stat.st_size


async def _publication(
    session: AsyncSession, user_id: uuid.UUID
) -> tuple[Path | None, Path | None, tuple[int, int, int] | None]:
    """The PDF that should be public, the portfolio folder it goes into (None where there is none), and the PDF's identity.

    The identity is taken here, before anything copies the file: a copy made from a PDF that
    is replaced meanwhile then differs from what is asked for the next time, and goes round again.
    """
    output_path = (
        await session.execute(select(Site.output_path).where(Site.user_id == user_id, Site.type == "portfolio"))
    ).scalar_one_or_none()
    folder = Path(settings.output_dir) / output_path if output_path else None
    if folder is None or not folder.is_dir():
        return None, None, None
    resume = await newest_general_resume(session, user_id)
    source = Path(resume.file_path) if resume and resume.file_path else None
    identity = _identity(source) if source else None
    return (source if identity is not None else None), folder, identity


def _put(source: Path | None, folder: Path | None, identity=None) -> None:
    if folder is None:
        return
    target = folder / "resume.pdf"
    if source is None:
        if target.exists():
            logger.warning(f"Removing {folder.name}/resume.pdf: there is no resume to publish")
            target.unlink(missing_ok=True)
        return
    temporary = folder / f".resume-{uuid.uuid4().hex}.tmp"
    try:
        shutil.copyfile(source, temporary)
        os.replace(temporary, target)
    except FileNotFoundError:
        # The PDF was deleted while it was copied: there is nothing to publish.
        logger.warning(f"Removing {folder.name}/resume.pdf: its resume was deleted meanwhile")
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
