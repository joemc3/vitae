import uuid
from pathlib import PurePosixPath

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.middleware.auth import get_current_user
from app.models.document import Document
from app.schemas.documents import DocumentResponse
from app.services.job_queue import enqueue_job, fail_overdue
from app.services.document_parser import NotAWordDocument
from app.services.document_service import (
    FileTooLarge,
    UnsupportedFileType,
    delete_document,
    get_document,
    list_documents,
    upload_document,
)

router = APIRouter(prefix="/api/documents", tags=["documents"])


@router.post("", response_model=list[DocumentResponse], status_code=status.HTTP_201_CREATED)
async def upload_documents(
    request: Request,
    files: list[UploadFile],
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    # Validate all files before processing any
    from app.services.document_parser import (
        ALLOWED_CONTENT_TYPES,
        DOC_CONTENT_TYPE,
        classify_doc,
        resolve_content_type,
    )
    for file in files:
        content_type = resolve_content_type(file.filename or "", file.content_type or "")
        if content_type not in ALLOWED_CONTENT_TYPES:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail=f"Unsupported file type: {file.content_type} ({file.filename})",
            )
        if content_type == DOC_CONTENT_TYPE:
            # A .doc that is not Word is refused here, before any file of the request is stored.
            content = await file.read()
            await file.seek(0)
            try:
                classify_doc(content, PurePosixPath(file.filename or "untitled").name or "untitled")
            except NotAWordDocument as e:
                raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(e))

    async def enqueue(document: Document) -> None:
        await enqueue_job(request.app, db, document, "parse_document_job", "Delete it and upload it again")

    results = []
    for file in files:
        try:
            doc = await upload_document(
                db=db,
                user_id=current_user["id"],
                file=file,
                enqueue=enqueue,
            )
            results.append(doc)
        except UnsupportedFileType as e:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail=str(e),
            )
        except FileTooLarge as e:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=str(e),
            )
        except NotAWordDocument as e:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(e),
            )
    return results


@router.get("", response_model=list[DocumentResponse])
async def list_all_documents(
    status_filter: str | None = None,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    await fail_overdue(db, Document, uuid.UUID(current_user["id"]))
    return await list_documents(db, current_user["id"], status_filter)


@router.get("/{doc_id}", response_model=DocumentResponse)
async def get_single_document(
    doc_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    await fail_overdue(db, Document, uuid.UUID(current_user["id"]))
    document = await get_document(db, current_user["id"], str(doc_id))
    if document is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    return document


@router.delete("/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_single_document(
    doc_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    deleted = await delete_document(db, current_user["id"], str(doc_id))
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    return None
