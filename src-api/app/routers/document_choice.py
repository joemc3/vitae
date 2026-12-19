"""What the resumes' and the sites' routers share about a choice of documents: the 422 and the model check."""

import uuid

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import document_scope
from app.services.llm_service import NoModelConfigured, resolve_model


async def chosen(db: AsyncSession, user_id: uuid.UUID, document_ids: object) -> list[dict] | None:
    """The documents a request names, or the sentence for a 422."""
    try:
        return await document_scope.choose(db, user_id, document_ids)
    except document_scope.ChoiceRefused as refused:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(refused)) from None


async def require_model(db: AsyncSession, user_id: uuid.UUID) -> None:
    """The check the worker makes, made first: with no model the job would only fail."""
    try:
        await resolve_model(db, user_id)
    except NoModelConfigured as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
