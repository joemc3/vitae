"""What the profile's text box and the resume's conversation have in common.

The failure that ends a try, the wrong answer that is told back once, `tag_safe`, taking an
answer apart (fence, JSON, `changes`, `note`, unknown sections) and the call with its one
retry. Each kind of change has its own prompt, words and checks (`profile_refiner`,
`output_refiner`). Nothing here logs or echoes what a person wrote or what the model answered.
"""

import json
import re
import uuid
from collections.abc import Callable, Iterable
from typing import TypeVar

from sqlalchemy.ext.asyncio import AsyncSession

from app.services import llm_service

T = TypeVar("T")


class RefineFailed(Exception):
    """The change could not be made. The message is a sentence for a person; nothing was changed."""

    def __init__(self, message: str, kind: str):
        super().__init__(message)
        self.kind = kind


class Wrong(Exception):
    """The answer is not usable. `kind` is "json" or "shape"; `told` goes back to the model."""

    def __init__(self, kind: str, told: str):
        super().__init__(kind)
        self.kind = kind
        self.told = told


def tag_safe(text: str, *tags: str) -> str:
    """Text that holds a closing tag of ours could end its block early: break it."""
    for tag in tags:
        text = re.sub(rf"</\s*{tag}\s*>", f"< /{tag}>", text, flags=re.IGNORECASE)
    return text


def parse_answer(
    text: str, sections: Iterable[str], what: str, max_note: int
) -> tuple[dict, str | None]:
    """The answer's `changes` and its note (one line, cut at `max_note`, None when there is none).

    `what` names the kind of document in the sentence about an unknown section.
    """
    text = text.strip()
    fence = re.match(r"```(?:json)?\s*\n?(.*?)\n?\s*```", text, re.DOTALL)
    if fence:
        text = fence.group(1).strip()
    try:
        answer = json.loads(text)
    except ValueError:
        raise Wrong("json", "Your answer was not valid JSON.") from None
    if not isinstance(answer, dict) or not isinstance(answer.get("changes"), dict):
        raise Wrong("shape", 'Your answer must be one JSON object with a "changes" object in it.')
    unknown = [name for name in answer["changes"] if name not in sections]
    if unknown:
        raise Wrong("shape", f"These are not sections of the {what}: {', '.join(str(n) for n in unknown[:5])}.")
    note = answer.get("note")
    if note is not None and not isinstance(note, str):
        raise Wrong("shape", '"note" must be text or null.')
    note = " ".join(note.split())[:max_note] if note else None
    return answer["changes"], note or None


async def ask_twice(
    db: AsyncSession,
    user_id: uuid.UUID,
    model: str,
    messages: list[dict],
    check: Callable[[str], T],
    failed: Callable[[Wrong], RefineFailed],
    *,
    timeout: int,
    max_tokens: int | None = None,
    end_read: bool = False,
) -> T:
    """Ask, check the answer; when it is wrong tell the model what and ask once more.

    `check` returns the result or raises Wrong. A second wrong answer ends in `failed(wrong)`.
    """
    extra: dict = {} if max_tokens is None else {"max_tokens": max_tokens}
    if end_read:
        extra["end_read"] = True
    answer = await llm_service.complete(model, messages, user_id, db, timeout=timeout, **extra)
    try:
        return check(answer)
    except Wrong as wrong:
        first = wrong
    messages = [
        *messages,
        {"role": "assistant", "content": answer},
        {
            "role": "user",
            "content": f"{first.told} Answer again with the one JSON object described, complete, and nothing else.",
        },
    ]
    answer = await llm_service.complete(model, messages, user_id, db, timeout=timeout, **extra)
    try:
        return check(answer)
    except Wrong as wrong:
        raise failed(wrong) from None
