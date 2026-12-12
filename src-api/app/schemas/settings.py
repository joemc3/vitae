from typing import Annotated

from pydantic import BaseModel, StringConstraints


class APIKeySaveRequest(BaseModel):
    provider: str
    api_key: str


class APIKeySaveResponse(BaseModel):
    provider: str
    saved: bool


class APIKeyStatusResponse(BaseModel):
    provider: str
    is_set: bool
    selected_model: str | None = None


class ModelInfo(BaseModel):
    id: str
    name: str | None = None


class ModelListResponse(BaseModel):
    provider: str
    models: list[ModelInfo]


class ModelSelectRequest(BaseModel):
    # The provider's own model id, as its model list gives it (api_keys.selected_model is 200 wide).
    model: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class TestConnectionRequest(BaseModel):
    provider: str
    model: str | None = None


class TestConnectionResponse(BaseModel):
    provider: str
    status: str
    message: str | None = None
