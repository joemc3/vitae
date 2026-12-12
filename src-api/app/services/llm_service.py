import re
import uuid
from collections.abc import AsyncGenerator

import litellm
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.api_key import APIKey
from app.services.encryption_service import decrypt


class LLMError(Exception):
    """Raised when an LLM operation fails."""


class NoModelConfigured(LLMError):
    """Raised when the user has no usable model chosen in Settings."""


# Providers whose own model ids never contain a slash. For these, a stored value
# that already starts with "<provider>/" is taken as already in LiteLLM's form.
# OpenRouter ids always contain a slash ("anthropic/claude-3.5-sonnet", and its own
# router is literally "openrouter/auto"), and Ollama names may ("namespace/model"),
# so for those the provider prefix is always added.
_SLASHLESS_ID_PROVIDERS = {"anthropic", "openai", "gemini"}


def litellm_model(provider: str, stored_model: str) -> str:
    """Turn a model as Settings stores it (the provider's own id) into LiteLLM's
    "provider/model" string. This is the only place that conversion is made."""
    stored_model = stored_model.strip()
    if not stored_model:
        raise NoModelConfigured(f"No model selected for {provider}. Choose one in Settings.")
    if provider in _SLASHLESS_ID_PROVIDERS and stored_model.startswith(f"{provider}/"):
        return stored_model
    return f"{provider}/{stored_model}"


async def resolve_model(
    db: AsyncSession,
    user_id: uuid.UUID,
    provider: str | None = None,
    model: str | None = None,
) -> str:
    """Return the LiteLLM model string for the user's model chosen in Settings.

    - ``provider`` given: that provider's chosen model.
    - ``model`` given (older clients send the stored model id): the configured
      model it names, either as stored or already in "provider/model" form.
    - neither: the model of the most recently updated key record (a model choice or
      a key re-save both count), as job extraction and the worker have no picker.

    Raises NoModelConfigured when nothing usable is set up.
    """
    result = await db.execute(
        select(APIKey)
        .where(APIKey.user_id == user_id, APIKey.selected_model.isnot(None))
        .order_by(APIKey.updated_at.desc(), APIKey.provider)
    )
    records = [r for r in result.scalars().all() if r.selected_model and r.selected_model.strip()]

    if provider is not None:
        for r in records:
            if r.provider == provider:
                return litellm_model(r.provider, r.selected_model)
        raise NoModelConfigured(f"No model selected for {provider}. Choose one in Settings.")

    if model is not None:
        # An exact stored id first: OpenRouter's "openai/gpt-4o" must not be taken for
        # OpenAI's "gpt-4o" in LiteLLM form, or the other way round.
        for r in records:
            if model == r.selected_model:
                return litellm_model(r.provider, r.selected_model)
        for r in records:
            if model == litellm_model(r.provider, r.selected_model):
                return litellm_model(r.provider, r.selected_model)
        raise NoModelConfigured(f"The model '{model}' is not chosen in Settings. Choose it there first.")

    if not records:
        raise NoModelConfigured("No AI model is set up. Add a key and choose a model in Settings.")
    return litellm_model(records[0].provider, records[0].selected_model)


_KEY_LIKE = re.compile(r"\b(sk-[A-Za-z0-9_\-*]{6,}|AIza[A-Za-z0-9_\-]{10,})")


def redact(message: str, secret: str | None = None) -> str:
    """Strip an API key (the known one, and anything shaped like one) from a message."""
    if secret:
        message = message.replace(secret, "[redacted]")
    return _KEY_LIKE.sub("[redacted]", message)


def extract_provider(model: str) -> str:
    """Extract the provider prefix from a LiteLLM model string.

    Examples: 'anthropic/claude-sonnet-4-20250514' -> 'anthropic'
              'openrouter/meta-llama/llama-3-70b' -> 'openrouter'
    """
    if "/" not in model:
        raise LLMError(f"Invalid model format: '{model}'. Expected 'provider/model-name'.")
    return model.split("/", 1)[0]


async def get_api_key_for_provider(db: AsyncSession, user_id: uuid.UUID, provider: str) -> str | None:
    """Decrypt and return the user's API key for a provider. Returns None for Ollama."""
    if provider == "ollama":
        return None

    result = await db.execute(
        select(APIKey).where(APIKey.user_id == user_id, APIKey.provider == provider)
    )
    key_record = result.scalar_one_or_none()
    if key_record is None:
        raise LLMError(f"No API key configured for {provider}")

    return decrypt(key_record.encrypted_key, key_record.nonce)


async def complete(
    model: str,
    messages: list[dict],
    user_id: uuid.UUID,
    db: AsyncSession,
    timeout: int = 60,
) -> str:
    """Send a completion request via LiteLLM and return the response content."""
    provider = extract_provider(model)
    api_key = await get_api_key_for_provider(db, user_id, provider)

    kwargs: dict = {
        "model": model,
        "messages": messages,
        "timeout": timeout,
    }

    if api_key is not None:
        kwargs["api_key"] = api_key

    if provider == "ollama":
        kwargs["api_base"] = settings.ollama_url

    try:
        response = await litellm.acompletion(**kwargs)
    except Exception as e:
        raise LLMError(redact(str(e), api_key)) from e

    try:
        choice = response.choices[0]
        finish_reason = getattr(choice, "finish_reason", None)
        content = choice.message.content
    except (AttributeError, IndexError, TypeError) as e:
        raise LLMError(f"The AI service sent a response with no answer in it ({type(e).__name__})") from e
    if finish_reason == "length":
        raise LLMError("The AI's answer was cut off at its output limit before it finished.")
    if content is None:
        raise LLMError("Model returned empty content")
    return content


async def stream(
    model: str,
    messages: list[dict],
    user_id: uuid.UUID,
    db: AsyncSession,
    timeout: int = 60,
) -> AsyncGenerator[str, None]:
    """Stream a completion request via LiteLLM, yielding content chunks."""
    provider = extract_provider(model)
    api_key = await get_api_key_for_provider(db, user_id, provider)

    kwargs: dict = {
        "model": model,
        "messages": messages,
        "timeout": timeout,
        "stream": True,
    }

    if api_key is not None:
        kwargs["api_key"] = api_key

    if provider == "ollama":
        kwargs["api_base"] = settings.ollama_url

    try:
        response = await litellm.acompletion(**kwargs)
        async for chunk in response:
            delta = chunk.choices[0].delta.content
            if delta:
                yield delta
    except Exception as e:
        raise LLMError(redact(str(e), api_key)) from e
