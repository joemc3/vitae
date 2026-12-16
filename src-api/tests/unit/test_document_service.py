from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.services.document_parser import NotAWordDocument
from app.services.document_service import FileTooLarge, UnsupportedFileType, upload_document

USER_ID = "550e8400-e29b-41d4-a716-446655440000"
DOC_DIR = Path(__file__).parent.parent / "fixtures" / "doc"


def _upload(name: str, content_type: str, content: bytes):
    file = MagicMock()
    file.content_type = content_type
    file.filename = name
    file.read = AsyncMock(return_value=content)
    db = AsyncMock()
    db.add = MagicMock()
    return file, db


class TestUploadValidation:
    async def test_rejects_unsupported_file_type(self, tmp_path):
        file = MagicMock()
        file.content_type = "application/octet-stream"
        file.filename = "mystery.bin"
        db = AsyncMock()
        with pytest.raises(UnsupportedFileType):
            await upload_document(db, "550e8400-e29b-41d4-a716-446655440000", file, enqueue=AsyncMock(), upload_dir=str(tmp_path))

    async def test_rejects_oversized_file(self, tmp_path):
        file = MagicMock()
        file.content_type = "text/markdown"
        file.filename = "huge.md"
        file.read = AsyncMock(return_value=b"x" * (11 * 1024 * 1024))
        db = AsyncMock()
        with pytest.raises(FileTooLarge):
            await upload_document(db, "550e8400-e29b-41d4-a716-446655440000", file, enqueue=AsyncMock(), upload_dir=str(tmp_path), max_size_mb=10)

    async def test_accepts_valid_markdown(self, tmp_path):
        file = MagicMock()
        file.content_type = "text/markdown"
        file.filename = "resume.md"
        file.read = AsyncMock(return_value=b"# My Resume")
        db = AsyncMock()
        db.add = MagicMock()
        db.commit = AsyncMock()
        db.refresh = AsyncMock()

        doc = await upload_document(db, "550e8400-e29b-41d4-a716-446655440000", file, enqueue=AsyncMock(), upload_dir=str(tmp_path))
        assert doc.filename == "resume.md"
        assert doc.status == "processing"
        assert doc.file_size == 11
        db.add.assert_called_once()
        db.commit.assert_called_once()

    async def test_resolves_octet_stream_by_extension(self, tmp_path):
        file = MagicMock()
        file.content_type = "application/octet-stream"
        file.filename = "resume.md"
        file.read = AsyncMock(return_value=b"# My Resume")
        db = AsyncMock()
        db.add = MagicMock()
        db.commit = AsyncMock()
        db.refresh = AsyncMock()

        doc = await upload_document(db, "550e8400-e29b-41d4-a716-446655440000", file, enqueue=AsyncMock(), upload_dir=str(tmp_path))
        assert doc.content_type == "text/markdown"


class TestDocUploads:
    async def test_word_97_file_is_stored_as_doc(self, tmp_path):
        file, db = _upload("cv.doc", "application/msword", (DOC_DIR / "resume-lo.doc").read_bytes())
        doc = await upload_document(db, USER_ID, file, enqueue=AsyncMock(), upload_dir=str(tmp_path))
        assert doc.content_type == "application/msword"
        assert doc.file_path.endswith(".doc")
        assert (tmp_path / doc.file_path).read_bytes()[:4] == b"\xd0\xcf\x11\xe0"

    async def test_docx_renamed_doc_is_stored_as_docx(self, tmp_path):
        file, db = _upload("cv.doc", "application/octet-stream", (DOC_DIR / "resume-lo.docx").read_bytes())
        doc = await upload_document(db, USER_ID, file, enqueue=AsyncMock(), upload_dir=str(tmp_path))
        assert doc.content_type == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        assert doc.file_path.endswith(".docx")
        assert doc.filename == "cv.doc"

    async def test_text_renamed_doc_is_refused_and_not_stored(self, tmp_path):
        file, db = _upload("notes.doc", "application/msword", b"Plain text pretending to be Word.")
        with pytest.raises(NotAWordDocument, match=r"^notes\.doc is not a Word document"):
            await upload_document(db, USER_ID, file, enqueue=AsyncMock(), upload_dir=str(tmp_path))
        db.add.assert_not_called()
        assert not any(tmp_path.rglob("*.*"))
