from pathlib import Path

import pytest

from app.services.document_parser import ALLOWED_CONTENT_TYPES, parse_document

FIXTURES_DIR = Path(__file__).parent.parent / "fixtures"


class TestParseMarkdown:
    def test_extracts_text(self):
        result = parse_document(str(FIXTURES_DIR / "sample.md"), "text/markdown")
        assert "John Doe" in result
        assert "Senior Software Engineer" in result
        assert "Python" in result
        assert "Acme Corp" in result

    def test_strips_markdown_formatting(self):
        result = parse_document(str(FIXTURES_DIR / "sample.md"), "text/markdown")
        assert "###" not in result
        assert "**" not in result


class TestParseDocx:
    def test_extracts_text(self):
        result = parse_document(
            str(FIXTURES_DIR / "sample.docx"),
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
        assert "John Doe" in result
        assert "Senior Software Engineer" in result
        assert "Python" in result
        assert "Acme Corp" in result


class TestParsePdf:
    def test_extracts_text(self):
        result = parse_document(str(FIXTURES_DIR / "sample.pdf"), "application/pdf")
        assert "John Doe" in result
        assert "Senior Software Engineer" in result
        assert "Python" in result


class TestParseXlsx:
    def test_extracts_text(self):
        result = parse_document(
            str(FIXTURES_DIR / "sample.xlsx"),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        assert "John Doe" in result
        assert "Senior Software Engineer" in result


class TestParsePptx:
    def test_extracts_text(self):
        result = parse_document(
            str(FIXTURES_DIR / "sample.pptx"),
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        )
        assert "John Doe" in result
        assert "Senior Software Engineer" in result


class TestDispatcher:
    def test_unsupported_content_type_raises(self):
        with pytest.raises(ValueError, match="Unsupported content type"):
            parse_document("/fake/path.bin", "application/octet-stream")

    def test_allowed_content_types_has_all_formats(self):
        assert "text/markdown" in ALLOWED_CONTENT_TYPES
        assert "application/pdf" in ALLOWED_CONTENT_TYPES
        assert "application/vnd.openxmlformats-officedocument.wordprocessingml.document" in ALLOWED_CONTENT_TYPES
        assert "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" in ALLOWED_CONTENT_TYPES
        assert "application/vnd.openxmlformats-officedocument.presentationml.presentation" in ALLOWED_CONTENT_TYPES


class TestParseText:
    def test_utf8(self, tmp_path):
        f = tmp_path / "notes.txt"
        f.write_text("Jane Doe\nLed the café rewrite.\n", encoding="utf-8")
        assert parse_document(str(f), "text/plain") == "Jane Doe\nLed the café rewrite."

    def test_utf8_with_byte_order_mark(self, tmp_path):
        f = tmp_path / "notes.txt"
        f.write_bytes("﻿Jane Doe".encode("utf-8"))
        assert parse_document(str(f), "text/plain") == "Jane Doe"

    def test_windows_1252(self, tmp_path):
        f = tmp_path / "old.txt"
        f.write_bytes("Jane’s “best” year".encode("cp1252"))
        assert parse_document(str(f), "text/plain") == "Jane’s “best” year"


class TestResolveContentType:
    @pytest.mark.parametrize(
        "filename,declared,expected",
        [
            ("notes.txt", "text/plain", "text/plain"),
            ("notes.txt", "application/octet-stream", "text/plain"),
            ("notes.TXT", "", "text/plain"),
            ("old.doc", "application/msword", "application/msword"),
            ("old.doc", "application/octet-stream", "application/octet-stream"),
        ],
    )
    def test_resolves(self, filename, declared, expected):
        from app.services.document_parser import resolve_content_type

        assert resolve_content_type(filename, declared) == expected

    def test_doc_is_not_accepted_yet(self):
        assert "application/msword" not in ALLOWED_CONTENT_TYPES


class TestUploadExtensions:
    def test_lists_each_accepted_extension_once(self):
        from app.services.document_parser import UPLOAD_EXTENSIONS

        assert UPLOAD_EXTENSIONS == [".docx", ".md", ".pdf", ".pptx", ".txt", ".xlsx"]


class TestParseTextUnicodeForms:
    @pytest.mark.parametrize("encoding", ["utf-16", "utf-16-le", "utf-16-be", "utf-32"])
    def test_byte_order_marked_unicode(self, tmp_path, encoding):
        f = tmp_path / "notepad-unicode.txt"
        bom = {"utf-16-le": b"\xff\xfe", "utf-16-be": b"\xfe\xff"}.get(encoding, b"")
        f.write_bytes(bom + "Jane Doe\nLed the café rewrite.".encode(encoding))
        assert parse_document(str(f), "text/plain") == "Jane Doe\nLed the café rewrite."

    def test_no_nul_characters_reach_the_database(self, tmp_path):
        f = tmp_path / "nul.txt"
        f.write_bytes(b"Jane\x00 Doe")
        assert "\x00" not in parse_document(str(f), "text/plain")


def test_worker_job_timeout_covers_two_tailoring_calls():
    from app.services.profile_tailor import TAILOR_TIMEOUT_SECONDS
    from app.worker import WorkerSettings

    assert WorkerSettings.job_timeout > 2 * TAILOR_TIMEOUT_SECONDS + 120
