import asyncio
import json
import os
import shutil
import signal
import uuid
from pathlib import Path

from app.config import settings
from app.services.job_errors import JobError
from app.services.profile_transform import transform_profile_for_generator


def build_input_json(
    site_id: uuid.UUID,
    site_type: str,
    theme: str,
    profile_data: dict,
    output_dir: str,
    base_path: str,
    job_posting: dict | None = None,
    has_resume: bool = False,
    photo: str | None = None,
) -> dict:
    """Build the input JSON for the Next.js generator.

    Transforms the DB profile data into the generator's PortfolioData
    contract and wraps it with build metadata. `base_path` is the path the site
    is served under ("/jane"): its pages ask for their files there. `photo` is the address
    of the uploaded photo's published copy; a photo address in the profile is never used.
    """
    portfolio_data = transform_profile_for_generator(
        profile_data=profile_data,
        theme=theme,
        site_type=site_type,
        job_posting=job_posting,
        has_resume=has_resume,
        photo=photo,
    )
    return {
        "site_id": str(site_id),
        "output_dir": output_dir,
        "base_path": base_path,
        "portfolio_data": portfolio_data,
    }


# Every build uses the generator's own .data, .next and out folders, and the worker runs
# several jobs at once: two builds together would mix one site's pages into the other.
_generator_lock = asyncio.Lock()

# One `next build`. It runs inside the lock, so a build that hangs would hold up every
# other site: past this the build is killed and the lock is free for the next one.
BUILD_SECONDS = 5 * 60
BUILD_TOO_LONG = (
    "Building the site took more than 5 minutes and was stopped. "
    "Press Retry; if it happens again, the server's log has the details."
)


async def run_generator(input_path: str) -> None:
    """Invoke the Next.js generator as a subprocess, one build at a time."""
    async with _generator_lock:
        process = await asyncio.create_subprocess_exec(
            "node", settings.generator_script, "--input", input_path,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
        try:
            async with asyncio.timeout(BUILD_SECONDS):
                stdout, stderr = await process.communicate()
        except (asyncio.CancelledError, TimeoutError) as stopped:
            # The build or the job ran out of time. End node and the build it started, or
            # they would go on writing to the shared folders beside the next build.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await process.wait()
            if isinstance(stopped, TimeoutError):
                raise JobError(BUILD_TOO_LONG) from None
            raise

    if process.returncode != 0:
        error_msg = stderr.decode().strip() or "Unknown error"
        raise RuntimeError(f"Generator failed (exit {process.returncode}): {error_msg}")


def write_input_file(site_id: uuid.UUID, input_data: dict) -> str:
    """Write input JSON to the generation directory. Returns the file path."""
    gen_dir = Path(settings.generation_dir) / str(site_id)
    gen_dir.mkdir(parents=True, exist_ok=True)
    input_path = gen_dir / "input.json"
    input_path.write_text(json.dumps(input_data, indent=2))
    return str(input_path)


def cleanup_generation_dir(site_id: uuid.UUID) -> None:
    """Remove the generation directory for a site."""
    gen_dir = Path(settings.generation_dir) / str(site_id)
    if gen_dir.exists():
        shutil.rmtree(gen_dir)
