"""Other providers' errors, read through LiteLLM itself against a local server that answers
with their bodies (tests/fake_messages_api.py serves any path). The wording of these answers
is the shape their documentation shows, not a recording. Invented data only.
"""

import logging
import uuid
from unittest.mock import AsyncMock, patch

import pytest

from app.services.llm_service import LLMError, complete
from tests.fake_messages_api import FakeMessagesApi, error

KEY = "sk-unit-test-key-123456"
MARKER = "zq-marker-text"


@pytest.fixture
def api(monkeypatch):
    server = FakeMessagesApi().start()
    for name in ("OPENAI_API_BASE", "OPENAI_BASE_URL", "OPENROUTER_API_BASE", "ANTHROPIC_API_BASE"):
        monkeypatch.setenv(name, server.url)
    yield server
    server.stop()


async def fails(api, model: str, status: int, body: dict) -> LLMError:
    api.answer((status, body))
    with patch("app.services.llm_service.get_api_key_for_provider", AsyncMock(return_value=KEY)):
        with pytest.raises(LLMError) as raised:
            await complete(model, [{"role": "user", "content": "x"}], uuid.uuid4(), AsyncMock(), timeout=20)
    return raised.value


def openai(message: str, kind: str, code: str | None = None) -> dict:
    return {"error": {"message": message, "type": kind, "param": None, "code": code}}


PER_MINUTE = (
    "Rate limit reached for gpt-x in organization org-1 on requests per min (RPM): Limit 3, Used 3, "
    "Requested 1. Please try again in 20s. You can increase your rate limit by adding a payment method "
    "to your account at https://platform.openai.com/account/billing."
)


async def test_a_429_for_requests_per_minute_is_too_many_even_when_its_words_name_a_payment_method(api):
    got = await fails(api, "openai/gpt-x", 429, openai(PER_MINUTE, "requests", "rate_limit_exceeded"))
    assert got.kind == "too_many"
    assert "too many requests" in str(got)


async def test_a_429_with_the_code_insufficient_quota_is_no_credit(api):
    body = openai("You exceeded your current quota, please check your plan and billing details.", "insufficient_quota", "insufficient_quota")
    assert (await fails(api, "openai/gpt-x", 429, body)).kind == "no_credit"


async def test_a_429_without_a_code_is_read_by_its_words_as_before(api):
    assert (await fails(api, "openai/gpt-x", 429, openai("Slow down.", "requests"))).kind == "too_many"
    assert (await fails(api, "openai/gpt-x", 429, openai("Add credit to continue.", "requests"))).kind == "no_credit"


async def test_anthropics_rate_limit_is_read_as_it_was(api):
    body = {"type": "error", "error": {"type": "rate_limit_error", "message": "exceed your organization's rate limit"}}
    assert (await fails(api, "anthropic/m", 429, body)).kind == "too_many"
    billing = {"type": "error", "error": {"type": "rate_limit_error", "message": "your spend limit is reached"}}
    assert (await fails(api, "anthropic/m", 429, billing)).kind == "no_credit"


async def test_an_error_nobody_knows_gives_a_fixed_sentence_and_the_log_has_class_and_status_only(api, caplog):
    caplog.set_level(logging.DEBUG, logger="app.services.llm_service")
    body = {"error": {"code": 418, "message": f"teapot {MARKER}-message", "metadata": {"raw": f"{MARKER}-metadata"}}}
    got = await fails(api, "openrouter/a/b", 418, body)
    assert got.kind == "other"
    assert str(got) == "OpenRouter gave an error that Vitae does not know. Try again in a moment."
    logged = " ".join(r.getMessage() for r in caplog.records if r.name == "app.services.llm_service")
    assert MARKER not in logged and KEY not in logged
    assert "APIError" in logged and "418" in logged


async def test_openrouters_moderation_403_is_declined_and_passes_on_nothing_of_the_input(api):
    body = {
        "error": {
            "code": 403,
            "message": "Your chosen model requires moderation and your input was flagged",
            "metadata": {"reasons": ["harassment"], "flagged_input": f"{MARKER}-profile-text"},
        }
    }
    got = await fails(api, "openrouter/a/b", 403, body)
    assert got.kind == "declined"
    assert MARKER not in str(got)


async def test_an_openrouter_403_that_is_not_moderation_does_not_pass_on_its_text(api):
    body = {"error": {"code": 403, "message": f"{MARKER} forbidden somehow"}}
    got = await fails(api, "openrouter/a/b", 403, body)
    assert MARKER not in str(got)
