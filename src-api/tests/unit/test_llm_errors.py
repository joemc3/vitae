"""What LiteLLM does with the answers and errors of the Messages API, read through LiteLLM
itself against a local server that answers as the API does (tests/fake_messages_api.py),
and the sentences a person gets for each. Invented data only.
"""

import uuid
from unittest.mock import AsyncMock, patch

import litellm
import pytest

from app.services import llm_service
from app.services.llm_service import LLMError, classify_error, complete
from tests.fake_messages_api import FakeMessagesApi, error, message, refusal

MODEL = "anthropic/claude-sonnet-5-5"
KEY = "sk-ant-unit-test-key-123456"


@pytest.fixture
def api(monkeypatch):
    server = FakeMessagesApi().start()
    monkeypatch.setenv("ANTHROPIC_API_BASE", server.url)
    yield server
    server.stop()


async def ask(timeout: int = 20) -> str:
    with patch("app.services.llm_service.get_api_key_for_provider", AsyncMock(return_value=KEY)):
        return await complete(MODEL, [{"role": "user", "content": "x"}], uuid.uuid4(), AsyncMock(), timeout=timeout)


async def fails(api, reply: tuple) -> LLMError:
    api.answer(reply)
    with pytest.raises(LLMError) as raised:
        await ask()
    return raised.value


async def test_an_answer_that_ended_normally_is_returned(api):
    api.answer(message("hello"))
    assert await ask() == "hello"


@pytest.mark.parametrize("stop_reason", ["max_tokens", "model_context_window_exceeded", "pause_turn"])
async def test_an_answer_that_stopped_early_is_cut_off_also_when_litellm_would_say_stop(api, stop_reason):
    error_ = await fails(api, message("a half", stop_reason))
    assert error_.kind == "cut_off"
    assert "cut off at its output limit" in str(error_)


def test_litellm_itself_reads_the_two_missing_stop_reasons_as_length():
    from litellm.litellm_core_utils.core_helpers import map_finish_reason

    assert map_finish_reason("model_context_window_exceeded") == "length"
    assert map_finish_reason("pause_turn") == "length"
    assert map_finish_reason("end_turn") == "stop"


@pytest.mark.parametrize("text", [None, "some text that came with it"])
async def test_a_refusal_is_declined_and_its_partial_text_is_thrown_away(api, text):
    error_ = await fails(api, refusal(text))
    assert error_.kind == "declined"
    assert "declined" in str(error_)
    assert "some text" not in str(error_)


async def test_an_answer_with_nothing_in_it_is_empty(api):
    error_ = await fails(api, message(""))
    assert error_.kind == "empty"


# (what the API sends, the kind, words the sentence must have)
ERRORS = [
    (error(401, "authentication_error", "invalid x-api-key"), "key_refused", "did not accept the API key"),
    (error(403, "permission_error", "Your key may not use this."), "key_refused", "does not allow this key"),
    (error(402, "billing_error", "Your balance is low"), "no_credit", "no credit left"),
    (
        error(400, "invalid_request_error", "Your credit balance is too low to access the API."),
        "no_credit",
        "no credit left",
    ),
    (
        error(429, "rate_limit_error", "You have reached your specified workspace API usage limits."),
        "no_credit",
        "spending or usage limit",
    ),
    (error(429, "rate_limit_error", "Number of request tokens has exceeded your per-minute rate limit."), "too_many", "too many requests"),
    (error(400, "invalid_request_error", "prompt is too long: 300000 tokens > 200000 maximum"), "too_long", "too long"),
    (error(413, "request_too_large", "Request exceeds the maximum allowed number of bytes."), "too_long", "too long"),
    (error(404, "not_found_error", "model: nope"), "not_found", "Choose another in Settings"),
    (error(500, "api_error", "An unexpected error occurred."), "unavailable", "Try again in a moment"),
    (error(529, "overloaded_error", "Overloaded"), "unavailable", "Try again in a moment"),
    (error(400, "invalid_request_error", "messages: text content blocks must be non-empty"), "refused_request", "did not accept the request. It said: messages"),
    (error(422, "invalid_request_error", "odd"), "refused_request", "did not accept the request"),
]


@pytest.mark.parametrize("reply,kind,words", ERRORS, ids=[f"{r[0]}-{r[1]['error']['type']}-{k}" for r, k, _ in ERRORS])
async def test_each_error_is_a_kind_with_a_sentence_that_says_what_to_do(api, reply, kind, words):
    error_ = await fails(api, reply)
    assert error_.kind == kind
    assert words in str(error_)
    assert "Anthropic" in str(error_)
    assert "litellm" not in str(error_).lower()
    assert KEY not in str(error_)


async def test_the_providers_words_follow_only_for_a_refused_request_and_are_short_and_redacted(api):
    error_ = await fails(api, error(400, "invalid_request_error", f"bad {KEY} " + "word " * 200))
    assert error_.kind == "refused_request"
    assert KEY not in str(error_)
    assert len(str(error_)) < 300


async def test_a_402_which_litellm_has_no_class_for_is_still_no_credit(api):
    api.answer(error(402, "billing_error", "low"))
    with patch("app.services.llm_service.get_api_key_for_provider", AsyncMock(return_value=KEY)):
        with pytest.raises(LLMError) as raised:
            await ask()
    # LiteLLM turns it into a connection error whose status is 500; the body says what it was.
    assert isinstance(raised.value.__cause__, litellm.APIConnectionError)
    assert raised.value.kind == "no_credit"


async def test_no_answer_in_time_is_a_timeout(monkeypatch):
    import socket

    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(5)
    monkeypatch.setenv("ANTHROPIC_API_BASE", f"http://127.0.0.1:{listener.getsockname()[1]}")
    try:
        with pytest.raises(LLMError) as raised:
            await ask(timeout=1)
    finally:
        listener.close()
    assert raised.value.kind == "timeout"
    assert "did not answer in time" in str(raised.value)


async def test_no_connection_is_unavailable(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_BASE", "http://127.0.0.1:1")
    with pytest.raises(LLMError) as raised:
        await ask()
    assert raised.value.kind == "unavailable"


def test_the_provider_is_named_and_an_unknown_error_gives_a_fixed_sentence():
    assert "OpenAI did not accept the API key" in str(classify_error(litellm.AuthenticationError("x", "openai", "m"), "openai"))
    other = classify_error(Exception(f"strange {KEY}"), "anthropic", KEY)
    assert other.kind == "other"
    assert str(other) == "Anthropic gave an error that Vitae does not know. Try again in a moment."


def test_no_key_and_no_model_are_kinds_too():
    assert llm_service.NoModelConfigured("x").kind == "no_key"
    assert LLMError("x").kind == "other"


def test_litellm_reports_nothing_anywhere_as_the_app_uses_it():
    assert litellm.telemetry is False
    assert litellm.success_callback == []
    assert litellm.failure_callback == []
    assert litellm.callbacks == []
