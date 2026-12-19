"""Putting a job on the queue, and ending the rows that no job will ever finish."""

import asyncio
import logging
from datetime import timedelta

from sqlalchemy import func, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.document import Document
from app.models.resume import Resume
from app.models.site import Site

logger = logging.getLogger(__name__)

# Connecting, if there is no connection, and enqueueing, together.
ENQUEUE_SECONDS = 5

# The longest a job may run is 30 minutes (the site limit in app.worker); a row still
# unfinished 5 minutes after that is not going to be finished.
OVERDUE_AFTER = timedelta(minutes=35)
# A resume is counted from its request. After a worker was killed, arq waits half an hour
# before it runs the job again, and that second run must not be called lost either.
RESUME_OVERDUE_AFTER = timedelta(minutes=60)

QUEUE_DOWN = "The work queue could not be reached, so nothing was started. {action} in a minute."


async def _enqueue(app, function: str, row_id, **job_args) -> None:
    """Connect if there is no connection, and put the job on the queue. Raises when it cannot."""
    async with asyncio.timeout(ENQUEUE_SECONDS):
        pool = getattr(app.state, "arq_pool", None)
        if pool is None:
            # Redis was down as the API started, or the connection was lost: try again.
            from arq import create_pool

            from app.worker import get_redis_settings

            pool = await create_pool(get_redis_settings())
            app.state.arq_pool = pool
        await pool.enqueue_job(function, str(row_id), **job_args)


async def enqueue_job(app, db: AsyncSession, row, function: str, action: str, **job_args) -> None:
    """Queue `function` for `row`; if that cannot be done, the row ends `failed` with the reason.

    The caller still answers with the row, so the page shows what happened at once instead
    of a 500 and a row that stays `queued` for ever. `action` completes the sentence that
    tells the person what to do ("Press Retry", "Delete it and upload it again").
    """
    try:
        await _enqueue(app, function, row.id, **job_args)
    except Exception as e:
        logger.error(f"Could not queue {function} for {row.id}: {type(e).__name__}: {e}")
        model = type(row)
        await db.execute(
            update(model)
            # `queued`, or `processing` for a document: whatever it was created as.
            .where(model.id == row.id, model.status == row.status)
            .values(status="failed", error_message=QUEUE_DOWN.format(action=action))
        )
        await db.commit()
        await db.refresh(row)


RENDER_NOT_QUEUED = (
    "The work queue could not be reached, so the new PDF was not started. Press Make the PDF again in a minute."
)


async def enqueue_render(app, db: AsyncSession, resume: Resume) -> None:
    """Queue the new PDF of a resume that is `ready`; if that cannot be done, only say so in `render_error`.

    The resume stays what it is: `ready`, with its old PDF. Making it `failed` (as
    `enqueue_job` does) would take a good resume off the person's portfolio. The sentence is
    written only where the row is still at the revision this was asked for and its PDF is
    still behind, so that a newer save's own answer is never covered.
    """
    resume_id, revision = resume.id, resume.revision
    try:
        await _enqueue(app, "render_resume_job", resume_id)
    except Exception as e:
        logger.error(f"Could not queue the new PDF of resume {resume_id}: {type(e).__name__}")
        await db.execute(
            update(Resume)
            .where(Resume.id == resume_id, Resume.revision == revision, Resume.pdf_revision < revision)
            .values(render_error=RENDER_NOT_QUEUED)
        )
        await db.commit()
        await db.refresh(resume)


# Per kind: the states a job leaves behind, the column that says when it last changed
# (résumés have no updated_at and are never put back on the queue), how long, and the reason.
_OVERDUE = {
    Site: (
        ("queued", "generating"),
        "updated_at",
        OVERDUE_AFTER,
        "This site did not finish: nothing was working on it any more. Press Retry.",
    ),
    Resume: (
        ("queued", "tailoring", "rendering"),
        "created_at",
        RESUME_OVERDUE_AFTER,
        "This resume did not finish: nothing was working on it any more. Delete it and make it again.",
    ),
    Document: (
        ("processing",),
        "updated_at",
        OVERDUE_AFTER,
        "This document did not finish: nothing was working on it any more. Delete it and upload it again.",
    ),
}


async def fail_overdue(db: AsyncSession, model, user_id) -> None:
    """End the user's rows that no job will finish (the queue was emptied, the worker was killed).

    Decided with the database's clock, and written as one conditional UPDATE so that a job
    finishing at the same moment is never overwritten.
    """
    states, clock, after, reason = _OVERDUE[model]
    result = await db.execute(
        update(model)
        .where(
            model.user_id == user_id,
            model.status.in_(states),
            getattr(model, clock) < func.now() - after,
        )
        .values(status="failed", error_message=reason)
    )
    if result.rowcount:
        logger.warning(f"Ended {result.rowcount} overdue {model.__tablename__} of user {user_id}")
    await db.commit()
