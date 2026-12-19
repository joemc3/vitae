"""`complete(max_tokens=...)`: the lower of the number asked for and the model's own limit in
LiteLLM's table; none for a model the table does not know; without it the request is as before.
Read in the request a local server that answers as the Messages API receives. Invented data only.
"""

import uuid
from unittest.mock import AsyncMock, patch

import litellm
import pytest

from app.services import llm_service
from app.services.llm_service import complete
from tests.fake_messages_api import FakeMessagesApi, message

KEY = "sk-ant-unit-test-key-123456"


@pytest.fixture
def api(monkeypatch):
    server = FakeMessagesApi().start()
    monkeypatch.setenv("ANTHROPIC_API_BASE", server.url)
    server.answer(message("ok"))
    yield server
    server.stop()


@pytest.fixture
def small_model():
    """A model whose table entry gives a small output limit."""
    litellm.register_model(
        {
            "anthropic/claude-small-limit-test": {
                "max_tokens": 2000,
                "max_output_tokens": 2000,
                "max_input_tokens": 100000,
                "litellm_provider": "anthropic",
                "mode": "chat",
            }
        }
    )
    yield "anthropic/claude-small-limit-test"
    litellm.model_cost.pop("anthropic/claude-small-limit-test", None)


async def ask(model: str, **kwargs) -> str:
    with patch("app.services.llm_service.get_api_key_for_provider", AsyncMock(return_value=KEY)):
        return await complete(model, [{"role": "user", "content": "x"}], uuid.uuid4(), AsyncMock(), timeout=20, **kwargs)


async def test_a_model_with_a_larger_limit_gets_the_number_asked_for(api):
    await ask("anthropic/claude-sonnet-5-5", max_tokens=32_000)
    assert api.requests[0]["max_tokens"] == 32_000


async def test_a_model_with_a_smaller_limit_gets_its_own(api, small_model):
    await ask(small_model, max_tokens=32_000)
    assert api.requests[0]["max_tokens"] == 2000


async def test_a_smaller_number_than_the_limit_is_kept(api, small_model):
    await ask(small_model, max_tokens=500)
    assert api.requests[0]["max_tokens"] == 500


async def test_without_the_argument_the_request_is_as_it_was(api):
    with patch("app.services.llm_service.litellm.acompletion", AsyncMock(side_effect=RuntimeError("stop"))) as sent:
        with pytest.raises(Exception):  # noqa: B017
            await ask("anthropic/claude-sonnet-5-5")
    assert "max_tokens" not in sent.call_args.kwargs
    await ask("anthropic/claude-sonnet-5-5")  # and the real request works as it did (LiteLLM adds its own number for Anthropic)
    assert len(api.requests) == 1


@pytest.mark.parametrize("model", ["anthropic/claude-not-in-the-table-9", "openrouter/anthropic/claude-3.5-sonnet", "ollama/no-such-model"])
async def test_a_model_the_table_does_not_know_is_handed_no_number(model):
    assert llm_service.output_limit(model) is None
    with patch("app.services.llm_service.get_api_key_for_provider", AsyncMock(return_value=KEY)):
        with patch("app.services.llm_service.litellm.acompletion", AsyncMock(side_effect=RuntimeError("stop"))) as sent:
            with pytest.raises(Exception):  # noqa: B017
                await complete(model, [{"role": "user", "content": "x"}], uuid.uuid4(), AsyncMock(), max_tokens=32_000)
    assert "max_tokens" not in sent.call_args.kwargs
