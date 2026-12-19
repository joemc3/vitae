"""The stream both "change it in plain words" endpoints answer with.

Status lines, a keepalive comment while the AI call runs, then exactly one result event or one
`error` event; the AI call is ended when the stream ends or the client leaves. Nothing of what
the person wrote, the document or the answer is logged: only the person's id and the kind of
failure (the type only for an unexpected error).
"""

import asyncio
import contextlib
import json
import logging
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable

from fastapi.responses import StreamingResponse

from app.services.llm_service import LLMError
from app.services.refiner_core import RefineFailed

STREAM_HEADERS = {
    "Cache-Control": "no-cache",
    # Tell nginx not to buffer the stream, so each event reaches the page as it is sent.
    "X-Accel-Buffering": "no",
}


def sse_event(event_type: str, data: dict) -> str:
    return f"event: {event_type}\ndata: {json.dumps(data)}\n\n"


async def end_task(task: asyncio.Task | None) -> None:
    """The stream is over (it ended, or the client went away): do not leave the AI call running.

    A call still running is cancelled and let finish unwinding before the request's database
    session closes. One that has already failed is awaited too, so that its error is retrieved:
    left alone, asyncio logs "Task exception was never retrieved" with the error's text, which
    may hold the person's words.
    """
    if task is None:
        return
    if not task.done():
        task.cancel()
    with contextlib.suppress(BaseException):
        await task


def sentence_of_llm_error(e: LLMError) -> str:
    said = str(e).rstrip()
    end = "" if said.endswith((".", "!", "?")) else "."
    return f"{said}{end} Nothing was changed."


def refine_stream(
    *,
    logger: logging.Logger,
    log_name: str,
    user_id: uuid.UUID,
    statuses: list[str],
    start: Callable[[], Awaitable],
    result: Callable[[object], tuple[str, dict]],
    keepalive: float,
    unexpected: str,
) -> StreamingResponse:
    """`start` makes the AI call's coroutine (it is run as a task, so that a keepalive can be
    sent while it works); `result` turns what it returns into the one event `(name, data)`;
    `unexpected` is the sentence for an error of no known kind."""

    async def event_stream() -> AsyncIterator[str]:
        task: asyncio.Task | None = None
        try:
            for message in statuses:
                yield sse_event("status", {"message": message})
            task = asyncio.create_task(start())
            while True:
                done, _ = await asyncio.wait({task}, timeout=keepalive)
                if done:
                    break
                yield ": keepalive\n\n"
            name, data = result(task.result())
            yield sse_event(name, data)
        except RefineFailed as e:
            logger.error("%s failed for user %s: %s", log_name, user_id, e.kind)
            yield sse_event("error", {"message": str(e)})
        except LLMError as e:
            logger.error("%s failed for user %s: %s", log_name, user_id, e.kind)
            yield sse_event("error", {"message": sentence_of_llm_error(e)})
        except Exception as e:
            # The type only: what an unexpected error says may hold the person's text.
            logger.error("%s failed for user %s: %s", log_name, user_id, type(e).__name__)
            yield sse_event("error", {"message": unexpected})
        finally:
            await end_task(task)

    return StreamingResponse(event_stream(), media_type="text/event-stream", headers=STREAM_HEADERS)
