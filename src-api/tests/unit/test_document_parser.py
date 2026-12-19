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
            ("old.doc", "application/octet-stream", "application/msword"),
            ("OLD.DOC", "", "application/msword"),
        ],
    )
    def test_resolves(self, filename, declared, expected):
        from app.services.document_parser import resolve_content_type

        assert resolve_content_type(filename, declared) == expected

    def test_doc_is_accepted(self):
        assert ALLOWED_CONTENT_TYPES["application/msword"] == ".doc"


class TestUploadExtensions:
    def test_lists_each_accepted_extension_once(self):
        from app.services.document_parser import UPLOAD_EXTENSIONS

        assert UPLOAD_EXTENSIONS == [".doc", ".docx", ".md", ".pdf", ".pptx", ".txt", ".xlsx"]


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


class TestClassifyDoc:
    """What an upload named .doc really is, decided from its first bytes."""

    DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

    def test_word_97_file(self):
        from app.services.document_parser import classify_doc

        content = (FIXTURES_DIR / "doc" / "resume-lo.doc").read_bytes()
        assert classify_doc(content, "cv.doc") == "application/msword"

    def test_docx_renamed_doc_is_read_as_docx(self):
        from app.services.document_parser import classify_doc

        content = (FIXTURES_DIR / "doc" / "resume-lo.docx").read_bytes()
        assert classify_doc(content, "cv.doc") == self.DOCX

    def test_damaged_zip_is_left_to_the_docx_reader(self):
        from app.services.document_parser import classify_doc

        assert classify_doc(b"PK\x03\x04 not really a zip", "cv.doc") == self.DOCX

    def test_zip_of_an_unsupported_version_is_left_to_the_docx_reader(self):
        """zipfile raises NotImplementedError ("zip file version") for these; that was a 500."""
        import io
        import zipfile

        from app.services.document_parser import classify_doc

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("word/document.xml", "<w:document/>")
        data = bytearray(buf.getvalue())
        central = data.find(b"PK\x01\x02")
        data[central + 6] = 99  # "version needed to extract" in the central directory
        with pytest.raises(NotImplementedError):
            zipfile.ZipFile(io.BytesIO(bytes(data)))
        assert classify_doc(bytes(data), "cv.doc") == self.DOCX

    @pytest.mark.parametrize(
        "content",
        [
            b'<html xmlns:w="urn:schemas-microsoft-com:office:word"><body><p>Invented Person</p></body></html>',
            b"\xef\xbb\xbf  \r\n<!DOCTYPE html>\n<html><body>Invented</body></html>",
            b"MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary=\"b\"\r\n\r\n--b\r\n",
            "<html><body>Invented</body></html>".encode("utf-16"),
            b"<?xml version=\"1.0\"?>\n<!-- invented -->\n<html><body>Invented</body></html>",
        ],
    )
    def test_web_page_saved_as_doc(self, content):
        from app.services.document_parser import NotAWordDocument, classify_doc

        with pytest.raises(NotAWordDocument) as e:
            classify_doc(content, "cv.doc")
        assert str(e.value) == (
            "cv.doc is a web page (HTML) saved with a .doc name; open it in Word and save it as .docx or PDF"
        )

    def test_spreadsheet_renamed_doc(self):
        import io
        import zipfile

        from app.services.document_parser import NotAWordDocument, classify_doc

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("xl/workbook.xml", "<workbook/>")
        with pytest.raises(NotAWordDocument, match=r"^budget\.doc is not a Word document \(it is an Excel"):
            classify_doc(buf.getvalue(), "budget.doc")

    @pytest.mark.parametrize(
        "content,expected",
        [
            (b"{\\rtf1\\ansi Invented RTF text.\\par}",
             "cv.doc is an RTF file, not a Word document; RTF is not accepted, so save it as .docx or PDF"),
            (b"", "cv.doc is empty"),
            ("Plain text pretending to be Word.\nInvented line two, café.\n".encode("utf-8"),
             "cv.doc is not a Word document (it looks like plain text); if it is text, rename it to .txt "
             "and upload it again, otherwise open it in Word or LibreOffice and save it as .docx or PDF"),
            ("Jane’s notes".encode("cp1252"), "cv.doc is not a Word document (it looks like plain text)"),
            (bytes(range(256)) * 4,
             "cv.doc is not a Word document (it looks like unknown data); "
             "open it in Word or LibreOffice and save it as .docx or PDF"),
        ],
    )
    def test_refused_with_the_name_and_a_way_forward(self, content, expected):
        from app.services.document_parser import NotAWordDocument, classify_doc

        with pytest.raises(NotAWordDocument) as e:
            classify_doc(content, "cv.doc")
        assert str(e.value).startswith(expected)


def test_a_resume_from_chosen_documents_fits_in_its_time():
    """Two scope calls and three resume calls (the writing and two trims), and the job's own limit."""
    from datetime import timedelta

    from app.services.document_scope import SCOPE_TIMEOUT_SECONDS
    from app.services.job_queue import RESUME_OVERDUE_AFTER
    from app.worker import RESUME_CALL_SECONDS, RESUME_SECONDS, RESUME_TOO_LONG, WorkerSettings

    calls = 2 * SCOPE_TIMEOUT_SECONDS + 3 * RESUME_CALL_SECONDS
    assert calls < RESUME_SECONDS
    assert WorkerSettings.job_timeout > RESUME_SECONDS
    # After a worker was killed arq runs the job again after about half an hour (31 minutes here),
    # and that run is not yet called lost.
    assert timedelta(minutes=31, seconds=RESUME_SECONDS) <= RESUME_OVERDUE_AFTER
    assert f"{RESUME_SECONDS // 60} minutes" in RESUME_TOO_LONG
