import json
import logging
import re
import uuid
from collections.abc import AsyncGenerator

import litellm
from litellm import exceptions as litellm_exceptions
from litellm.litellm_core_utils import core_helpers
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.api_key import APIKey
from app.services.encryption_service import decrypt

logger = logging.getLogger(__name__)


# LiteLLM 1.83.0 reads Anthropic's stop reasons through this table. It lacks two, which then
# become a plain "stop" with only a warning: `model_context_window_exceeded` is an answer cut
# off by the model's context window, which the documentation says to treat as truncated, and
# `pause_turn` is a turn the model has not finished. Both are cut off here, for every caller.
# https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons
for _reason in ("model_context_window_exceeded", "pause_turn"):
    core_helpers._FINISH_REASON_MAP.setdefault(_reason, "length")

# LiteLLM keeps a `telemetry` switch (on by default) that nothing in the library's own calls
# reads as the app uses it; it is turned off so that a later release cannot start sending
# anything. `suppress_debug_info` stops the "Give Feedback / Get Help" lines it prints.
litellm.telemetry = False
litellm.suppress_debug_info = True


class LLMError(Exception):
    """Raised when an LLM operation fails. The text is a plain sentence for a person.

    `kind` says what happened: no_key, key_refused, no_credit, too_many, too_long, not_found,
    timeout, unavailable, cut_off, declined, empty, refused_request, other.
    """

    def __init__(self, message: str = "", kind: str = "other"):
        super().__init__(message)
        self.kind = kind


class NoModelConfigured(LLMError):
    """Raised when the user has no usable model chosen in Settings."""

    def __init__(self, message: str = ""):
        super().__init__(message, kind="no_key")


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


# --- What went wrong, in words -------------------------------------------------------------

_PROVIDER_NAMES = {
    "anthropic": "Anthropic",
    "openai": "OpenAI",
    "gemini": "Google Gemini",
    "openrouter": "OpenRouter",
    "ollama": "Ollama",
}
_CREDIT = re.compile(
    r"credit|billing|spend(?:ing)? limit|usage limit|insufficient[ _](?:funds|balance|quota)|quota|payment",
    re.IGNORECASE,
)
_TOO_LONG = re.compile(
    r"prompt is too long|context (?:window|length)|too many (?:input )?tokens|maximum context|too long|too large",
    re.IGNORECASE,
)
_LEADING_NOISE = re.compile(r"^litellm\.\w+:\s*(?:\w+ - )?")
MAX_PROVIDER_WORDS = 200


def provider_name(provider: str) -> str:
    return _PROVIDER_NAMES.get(provider, provider)


def _error_body(text: str) -> dict:
    """The `error` object of a provider's JSON error inside LiteLLM's text, or {} when there is none."""
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < start:
        return {}
    try:
        data = json.loads(text[start : end + 1])
    except ValueError:
        return {}
    error = data.get("error") if isinstance(data, dict) else None
    return error if isinstance(error, dict) else {}


def _answer_codes(e: Exception) -> dict:
    """The type and code in the provider's own answer, where it was kept: LiteLLM's message
    for OpenAI holds the sentence only, but the error it came from carries the answer's
    `error` object as its `body`."""
    for source in (e, e.__cause__, e.__context__):
        body = getattr(source, "body", None)
        if isinstance(body, dict):
            error = body.get("error") if isinstance(body.get("error"), dict) else body
            return {field: error[field] for field in ("type", "code") if isinstance(error.get(field), str)}
    return {}


def _text_of(error: dict, field: str) -> str | None:
    value = error.get(field)
    return value if isinstance(value, str) else None


def _exception_class(name: str) -> type:
    # A class this LiteLLM release lacks matches nothing.
    return getattr(litellm_exceptions, name, type("Missing" + name, (), {}))


def _declined_by_moderation(error: dict, message: str | None) -> bool:
    """OpenRouter's 403 for input a moderation check flagged: a `metadata` with the reasons."""
    metadata = error.get("metadata")
    return isinstance(metadata, dict) and "reasons" in metadata and "moderation" in (message or "").lower()


def _kind_of(e: Exception, text: str, error: dict) -> tuple[str, bool]:
    """(kind, forbidden). LiteLLM turns some statuses it has no class for (402, 403 on
    Anthropic, 422) into a connection error with status 500, so the provider's own error
    type decides first, then LiteLLM's class, then the words."""
    body_type, body_message = _text_of(error, "type"), _text_of(error, "message")
    said = body_message or text
    credit = bool(_CREDIT.search(said))
    if isinstance(e, _exception_class("Timeout")) or body_type == "timeout_error":
        return "timeout", False
    if body_type == "billing_error":
        return "no_credit", False
    if isinstance(e, _exception_class("AuthenticationError")) or body_type == "authentication_error":
        return "key_refused", False
    if isinstance(e, _exception_class("PermissionDeniedError")) or body_type == "permission_error":
        return "key_refused", True
    if isinstance(e, _exception_class("NotFoundError")) or body_type == "not_found_error":
        return "not_found", False
    if isinstance(e, _exception_class("ContextWindowExceededError")) or body_type == "request_too_large":
        return "too_long", False
    if isinstance(e, _exception_class("RateLimitError")) or body_type == "rate_limit_error":
        # OpenAI's own code says which kind of 429 it is; its words may mention a payment
        # method in a plain requests-per-minute answer. Anthropic's are read by the words.
        codes = {body_type, _text_of(error, "code")}
        if "insufficient_quota" in codes:
            return "no_credit", False
        if "rate_limit_exceeded" in codes:
            return "too_many", False
        return ("no_credit" if credit else "too_many"), False
    if isinstance(e, _exception_class("ContentPolicyViolationError")) or _declined_by_moderation(error, body_message):
        return "declined", False
    if isinstance(e, _exception_class("BadRequestError")) or body_type == "invalid_request_error":
        if credit:
            return "no_credit", False
        if _TOO_LONG.search(said):
            return "too_long", False
        return "refused_request", False
    if body_type in ("overloaded_error", "api_error") or isinstance(
        e,
        (
            _exception_class("InternalServerError"),
            _exception_class("ServiceUnavailableError"),
            _exception_class("BadGatewayError"),
            _exception_class("APIConnectionError"),
        ),
    ):
        return "unavailable", False
    return ("no_credit" if credit else "other"), False


def classify_error(e: Exception, provider: str, api_key: str | None = None) -> LLMError:
    """What LiteLLM raised, as an LLMError with a sentence a person can act on.

    Nothing the provider said is passed on except, for a request it refused, a short
    redacted piece of its own words after the sentence. An error that is none of the kinds
    gets a fixed sentence. The log gets the error's class and HTTP status, never its text.
    """
    text = redact(str(e), api_key)
    error = {**_answer_codes(e), **_error_body(text)}
    kind, forbidden = _kind_of(e, text, error)
    status = getattr(e, "status_code", None)
    logger.warning("LLM call failed (%s): %s%s", kind, type(e).__name__, f", HTTP {status}" if status else "")
    body_message = _text_of(error, "message")
    name = provider_name(provider)
    if kind == "key_refused":
        if forbidden:
            return LLMError(
                f"{name} does not allow this key to use that model or service. Check the key and the model in Settings.",
                kind,
            )
        return LLMError(f"{name} did not accept the API key. Check it in Settings.", kind)
    if kind == "no_credit":
        return LLMError(
            f"{name} says this account has no credit left or has reached a spending or usage limit. "
            f"Check the account with {name}, then try again.",
            kind,
        )
    if kind == "too_many":
        return LLMError(f"{name} is getting too many requests from this account. Wait a minute and try again.", kind)
    if kind == "too_long":
        return LLMError(
            f"What was sent to {name} is too long for the chosen model. "
            "Shorten it, or choose a model that reads more text in Settings.",
            kind,
        )
    if kind == "not_found":
        return LLMError(f"{name} has no model with the name chosen. Choose another in Settings.", kind)
    if kind == "timeout":
        return LLMError(f"{name} did not answer in time. Try again in a moment.", kind)
    if kind == "unavailable":
        return LLMError(f"{name} could not be reached, or is too busy, right now. Try again in a moment.", kind)
    if kind == "declined":
        return LLMError(DECLINED, kind)
    if kind == "refused_request":
        words = " ".join(_LEADING_NOISE.sub("", body_message or text).split())[:MAX_PROVIDER_WORDS]
        sentence = f"{name} did not accept the request."
        return LLMError(f"{sentence} It said: {words}" if words else sentence, kind)
    return LLMError(f"{name} gave an error that Vitae does not know. Try again in a moment.", "other")


CUT_OFF = "The AI's answer was cut off at its output limit before it finished."
DECLINED = "The AI declined to answer this request. Try again, or say it in another way."
EMPTY = "The AI sent back an answer with nothing in it (empty content). Try again."


async def get_api_key_for_provider(db: AsyncSession, user_id: uuid.UUID, provider: str) -> str | None:
    """Decrypt and return the user's API key for a provider. Returns None for Ollama."""
    if provider == "ollama":
        return None

    result = await db.execute(
        select(APIKey).where(APIKey.user_id == user_id, APIKey.provider == provider)
    )
    key_record = result.scalar_one_or_none()
    if key_record is None:
        raise LLMError(f"No API key configured for {provider}. Add one in Settings.", kind="no_key")

    return decrypt(key_record.encrypted_key, key_record.nonce)


def output_limit(model: str) -> int | None:
    """The most output tokens LiteLLM's table gives the model; None when the table does not know it."""
    try:
        limit = litellm.get_model_info(model).get("max_output_tokens")
    except Exception:  # an unknown model raises, of more than one kind
        return None
    return limit if isinstance(limit, int) and limit > 0 else None


async def complete(
    model: str,
    messages: list[dict],
    user_id: uuid.UUID,
    db: AsyncSession,
    timeout: int = 60,
    max_tokens: int | None = None,
    end_read: bool = False,
) -> str:
    """Send a completion request via LiteLLM and return the response content.

    `max_tokens` caps the answer: the lower of it and the model's own limit in LiteLLM's
    table. For a model the table does not know no number is sent, and LiteLLM uses its own.
    Without it the request is as it always was.

    `end_read`: the session is used only to read the key, and its transaction is ended (rolled
    back) before the call, so that nothing stays open while the model works. Only for a caller
    that holds nothing else in the session.
    """
    provider = extract_provider(model)
    api_key = await get_api_key_for_provider(db, user_id, provider)
    if end_read:
        await db.rollback()

    kwargs: dict = {
        "model": model,
        "messages": messages,
        "timeout": timeout,
    }

    if api_key is not None:
        kwargs["api_key"] = api_key

    if provider == "ollama":
        kwargs["api_base"] = settings.ollama_url

    if max_tokens is not None:
        known = output_limit(model)
        if known is not None:
            kwargs["max_tokens"] = min(max_tokens, known)

    try:
        response = await litellm.acompletion(**kwargs)
    except Exception as e:
        raise classify_error(e, provider, api_key) from e

    try:
        choice = response.choices[0]
        finish_reason = getattr(choice, "finish_reason", None)
        content = choice.message.content
    except (AttributeError, IndexError, TypeError) as e:
        raise LLMError(f"The AI service sent a response with no answer in it ({type(e).__name__})", "empty") from e
    if finish_reason == "content_filter":
        # A refusal, also when some text came with it: that text is not used.
        raise LLMError(DECLINED, "declined")
    if finish_reason == "length":
        raise LLMError(CUT_OFF, "cut_off")
    if content is None or content == "":
        raise LLMError(EMPTY, "empty")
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
        raise classify_error(e, provider, api_key) from e
