"""A site's page as the admin app shows it: the stored text drawn by the generator's own themes.

`node <site_view_dir>/render.mjs` takes the data on stdin and gives the whole HTML document,
with a mark on every text the person can edit (the contract is in src-generator/edit-view/).
No `next build` is involved, so it takes a fraction of a second. Nothing here touches the
database: the caller reads what it needs and ends its transaction before it draws.
"""

import asyncio
import json
import logging
import os
import signal
import weakref
from pathlib import Path

from app.config import settings
from app.models.site import Site
from app.services.profile_transform import transform_profile_for_generator
from app.services.resume_generator import VIEW_POLICY

logger = logging.getLogger(__name__)

# Past this the renderer is killed. The wait for one of the places below counts in it.
DRAW_SECONDS = 10
# The server is small: three renderers at a time in one API process, the rest wait their turn.
AT_ONCE = 3
# A full page needs about 64 MB; a draft that needs far more ends with the sentence for a failure.
MEMORY_MB = 256

COULD_NOT_DRAW = "The page could not be drawn. Try again."

# The pixel the view shows where a photo is. The admin app puts the real picture in: a frame
# cannot send the sign-in with an <img>, and the page must not ask anybody else for it.
PHOTO_STAND_IN = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"

# What the document must begin with: the app shows no document without its policy first.
_BEGINNING = (
    '<!doctype html><html lang="en"><head>'
    f'<meta http-equiv="Content-Security-Policy" content="{VIEW_POLICY}">'
)

_places: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore]" = weakref.WeakKeyDictionary()


class DrawFailed(Exception):
    """The page could not be drawn. Carries no text of the person's: the log has the reason's kind."""


def _place() -> asyncio.Semaphore:
    """The semaphore of the running loop (a test makes a loop of its own each time)."""
    loop = asyncio.get_running_loop()
    if loop not in _places:
        _places[loop] = asyncio.Semaphore(AT_ONCE)
    return _places[loop]


def _kill(process: asyncio.subprocess.Process) -> None:
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


async def _run(payload: bytes) -> tuple[int | None, bytes, bytes]:
    """Run the renderer once and return its exit code, stdout and stderr. None for the code: it was killed."""
    try:
        process = await asyncio.create_subprocess_exec(
            # No core file: past its memory node aborts, and what it held is the person's text.
            "sh",
            "-c",
            'ulimit -c 0; exec node "$@"',
            "sh",
            f"--max-old-space-size={MEMORY_MB}",
            str(Path(settings.site_view_dir) / "render.mjs"),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
    except OSError:
        raise DrawFailed("node could not be started") from None
    try:
        stdout, stderr = await process.communicate(payload)
    except BaseException:
        # Out of time, or the request was cancelled: nothing is left running behind it.
        _kill(process)
        await process.wait()
        raise
    return process.returncode, stdout, stderr


async def draw(
    content: dict,
    site: Site,
    job_posting: dict | None,
    has_resume: bool,
    has_photo: bool,
) -> str:
    """The site's page for `content`, with marks. Raises `DrawFailed` for any failure.

    The log gets the site's id and the renderer's one line (its class and place in the
    code, never a message that could quote the text), nothing else from what it printed.
    """
    theme, site_type = site.theme, site.type

    def payload() -> bytes:
        data = transform_profile_for_generator(
            profile_data=content,
            theme=theme,
            site_type=site_type,
            job_posting=job_posting,
            has_resume=has_resume,
            photo=PHOTO_STAND_IN if has_photo else None,
            paths=True,
        )
        return json.dumps({"data": data, "policy": VIEW_POLICY}).encode()

    try:
        async with asyncio.timeout(DRAW_SECONDS):
            async with _place():
                # In a thread: a draft of very many entries takes seconds, and every other
                # request would wait for it.
                code, stdout, stderr = await _run(await asyncio.to_thread(payload))
    except TimeoutError:
        logger.error(f"Site {site.id}: the page was not drawn within {DRAW_SECONDS} s")
        raise DrawFailed("too long") from None
    except DrawFailed:
        logger.error(f"Site {site.id}: the renderer could not be started")
        raise

    if code != 0:
        line = stderr.decode(errors="replace").strip().splitlines()[:1]
        logger.error(f"Site {site.id}: the renderer ended with code {code}: {(line[0] if line else '')[:300]}")
        raise DrawFailed("renderer failed")
    html = stdout.decode(errors="replace")
    if not html.startswith(_BEGINNING):
        logger.error(f"Site {site.id}: the renderer's answer is not a page with the policy first")
        raise DrawFailed("not a page")
    return html
