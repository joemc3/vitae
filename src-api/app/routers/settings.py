import logging
import uuid

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.middleware.auth import get_current_user
from app.models.api_key import APIKey
from app.schemas.settings import (
    APIKeySaveRequest,
    APIKeySaveResponse,
    APIKeyStatusResponse,
    ModelInfo,
    ModelListResponse,
    ModelSelectRequest,
    TestConnectionRequest,
    TestConnectionResponse,
)
from app.services import llm_service
from app.services.encryption_service import decrypt, encrypt
from app.services.llm_service import LLMError, litellm_model

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/settings", tags=["settings"])

VALID_PROVIDERS = {"anthropic", "openai", "gemini", "openrouter"}

MODEL_LIST_URLS = {
    "anthropic": ("https://api.anthropic.com/v1/models", lambda key: {"x-api-key": key, "anthropic-version": "2023-06-01"}),
    "openai": ("https://api.openai.com/v1/models", lambda key: {"Authorization": f"Bearer {key}"}),
    "gemini": (None, None),
    "openrouter": ("https://openrouter.ai/api/v1/models", lambda key: {"Authorization": f"Bearer {key}"}),
}


def _key_refused(provider: str, response: httpx.Response) -> bool:
    """Gemini answers a wrong key with HTTP 400 whose error says API_KEY_INVALID. The body is
    only looked at, never logged or passed on."""
    if provider != "gemini" or response.status_code != 400:
        return False
    try:
        error = response.json().get("error", {})
        if error.get("status") == "API_KEY_INVALID":
            return True
        details = error.get("details", [])
        return any(isinstance(d, dict) and d.get("reason") == "API_KEY_INVALID" for d in details)
    except Exception:
        return False


def _model_list_sentence(provider: str, code: int | None) -> str:
    """A plain sentence for a model list the provider would not give. Never the exception's
    text: for Gemini it holds the address, and the address holds the key."""
    name = llm_service.provider_name(provider)
    if code in (401, 403):
        return f"{name} did not accept the API key, so its models cannot be listed. Check the key, or save it again."
    if code == 402:
        return (
            f"{name} says this account has no credit left or has reached a spending or usage limit. "
            f"Check the account with {name}, then try again."
        )
    if code == 429:
        return f"{name} is getting too many requests from this account. Wait a minute and try again."
    if code is None:
        return f"{name} could not be reached. Check the connection and try again."
    return f"{name} could not give its list of models right now. Try again later."


@router.post("/api-keys", response_model=APIKeySaveResponse, status_code=status.HTTP_201_CREATED)
async def save_api_key(
    request: APIKeySaveRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    if request.provider not in VALID_PROVIDERS:
        raise HTTPException(status_code=400, detail=f"Invalid provider: {request.provider}")

    encrypted_key, nonce = encrypt(request.api_key)
    user_uuid = uuid.UUID(current_user["id"])

    result = await db.execute(
        select(APIKey).where(APIKey.user_id == user_uuid, APIKey.provider == request.provider)
    )
    existing = result.scalar_one_or_none()

    if existing:
        existing.encrypted_key = encrypted_key
        existing.nonce = nonce
    else:
        db.add(APIKey(
            user_id=user_uuid,
            provider=request.provider,
            encrypted_key=encrypted_key,
            nonce=nonce,
        ))

    await db.commit()
    return APIKeySaveResponse(provider=request.provider, saved=True)


@router.get("/api-keys/{provider}", response_model=APIKeyStatusResponse)
async def get_api_key_status(
    provider: str,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    result = await db.execute(
        select(APIKey).where(
            APIKey.user_id == uuid.UUID(current_user["id"]),
            APIKey.provider == provider,
        )
    )
    key = result.scalar_one_or_none()
    return APIKeyStatusResponse(
        provider=provider,
        is_set=key is not None,
        selected_model=key.selected_model if key else None,
    )


@router.delete("/api-keys/{provider}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_api_key(
    provider: str,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    result = await db.execute(
        select(APIKey).where(
            APIKey.user_id == uuid.UUID(current_user["id"]),
            APIKey.provider == provider,
        )
    )
    key = result.scalar_one_or_none()
    if key is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="API key not found")
    await db.delete(key)
    await db.commit()
    return None


@router.put("/api-keys/{provider}/model", status_code=status.HTTP_204_NO_CONTENT)
async def set_selected_model(
    provider: str,
    request: ModelSelectRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    result = await db.execute(
        select(APIKey).where(
            APIKey.user_id == uuid.UUID(current_user["id"]),
            APIKey.provider == provider,
        )
    )
    key = result.scalar_one_or_none()
    if key is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"No API key set for {provider}")
    key.selected_model = request.model
    await db.commit()
    return None


@router.get("/models/{provider}", response_model=ModelListResponse)
async def list_models(
    provider: str,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_uuid = uuid.UUID(current_user["id"])

    if provider == "ollama":
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(f"{settings.ollama_url}/api/tags")
                resp.raise_for_status()
                data = resp.json()
                models = [
                    ModelInfo(id=m["name"], name=m.get("name"))
                    for m in data.get("models", [])
                ]
                return ModelListResponse(provider=provider, models=models)
        except httpx.HTTPStatusError as e:
            logger.warning("Model list from ollama failed: HTTP %s", e.response.status_code)
            raise HTTPException(status_code=502, detail=_model_list_sentence("ollama", 500))
        except Exception as e:
            logger.warning("Model list from ollama failed: %s", type(e).__name__)
            raise HTTPException(status_code=502, detail=_model_list_sentence("ollama", None))

    if provider not in VALID_PROVIDERS:
        raise HTTPException(status_code=400, detail=f"Unknown provider: {provider}")

    result = await db.execute(
        select(APIKey).where(APIKey.user_id == user_uuid, APIKey.provider == provider)
    )
    key_record = result.scalar_one_or_none()
    if key_record is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"No API key set for {provider}")

    api_key = decrypt(key_record.encrypted_key, key_record.nonce)

    try:
        if provider == "gemini":
            url = f"https://generativelanguage.googleapis.com/v1/models?key={api_key}"
            headers = {}
        else:
            url, header_fn = MODEL_LIST_URLS[provider]
            headers = header_fn(api_key)

        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url, headers=headers)
            resp.raise_for_status()
            data = resp.json()

        if provider == "anthropic":
            models = [ModelInfo(id=m["id"], name=m.get("display_name", m["id"])) for m in data.get("data", [])]
        elif provider == "openai":
            models = [ModelInfo(id=m["id"], name=m["id"]) for m in data.get("data", [])]
        elif provider == "gemini":
            models = [
                ModelInfo(id=m["name"].replace("models/", ""), name=m.get("displayName", m["name"]))
                for m in data.get("models", [])
            ]
        elif provider == "openrouter":
            models = [ModelInfo(id=m["id"], name=m.get("name", m["id"])) for m in data.get("data", [])]
        else:
            models = []

        return ModelListResponse(provider=provider, models=models)
    except httpx.HTTPStatusError as e:
        # Only the provider and the status are logged: the Gemini address carries the key.
        logger.warning("Model list from %s failed: HTTP %s", provider, e.response.status_code)
        code = 401 if _key_refused(provider, e.response) else e.response.status_code
        raise HTTPException(status_code=502, detail=_model_list_sentence(provider, code))
    except Exception as e:
        logger.warning("Model list from %s failed: %s", provider, type(e).__name__)
        raise HTTPException(status_code=502, detail=_model_list_sentence(provider, None))


@router.post("/test-connection", response_model=TestConnectionResponse)
async def test_connection(
    request: TestConnectionRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    user_uuid = uuid.UUID(current_user["id"])

    # Determine the model to test with. Both paths go through litellm_model, the
    # same conversion every other consumer uses (via resolve_model).
    if request.model is not None:
        try:
            model_to_test = litellm_model(request.provider, request.model)
        except LLMError as e:
            raise HTTPException(status_code=400, detail=str(e))
    else:
        if request.provider == "ollama":
            # For Ollama, just check connectivity
            try:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    resp = await client.get(f"{settings.ollama_url}/api/tags")
                    resp.raise_for_status()
                return TestConnectionResponse(provider="ollama", status="ok")
            except Exception as e:
                return TestConnectionResponse(provider="ollama", status="error", message=str(e))

        # Look up selected_model from api_keys
        result = await db.execute(
            select(APIKey).where(
                APIKey.user_id == user_uuid,
                APIKey.provider == request.provider,
            )
        )
        key_record = result.scalar_one_or_none()
        if key_record is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"No API key set for {request.provider}")
        if not (key_record.selected_model or "").strip():
            raise HTTPException(status_code=400, detail=f"No model selected for {request.provider}. Select a model first.")
        model_to_test = litellm_model(request.provider, key_record.selected_model)

    # Test via LiteLLM with a minimal prompt
    messages = [{"role": "user", "content": "Respond with the single word: ok"}]
    try:
        await llm_service.complete(model_to_test, messages, user_uuid, db, timeout=15)
        return TestConnectionResponse(provider=request.provider, status="ok")
    except LLMError as e:
        return TestConnectionResponse(provider=request.provider, status="error", message=str(e))
