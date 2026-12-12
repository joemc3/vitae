import json
import logging
import signal
import subprocess
import sys
import threading
import zipfile
from io import BytesIO
from pathlib import Path

import markdown
from bs4 import BeautifulSoup

from app.services.word97 import MEMORY_REASON, DocReadError

logger = logging.getLogger(__name__)

DOC_CONTENT_TYPE = "application/msword"
DOCX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

ALLOWED_CONTENT_TYPES = {
    "text/markdown": ".md",
    "text/x-markdown": ".md",
    "text/plain": ".txt",
    DOCX_CONTENT_TYPE: ".docx",
    DOC_CONTENT_TYPE: ".doc",
    "application/pdf": ".pdf",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
}

# What the upload screen offers and its hint names; served by GET /api/config.
UPLOAD_EXTENSIONS = sorted(set(ALLOWED_CONTENT_TYPES.values()))

EXTENSION_TO_CONTENT_TYPE = {v: k for k, v in ALLOWED_CONTENT_TYPES.items() if k != "text/x-markdown"}


def resolve_content_type(filename: str, declared_content_type: str) -> str:
    """Resolve content type from filename extension if declared type is generic."""
    if declared_content_type not in ("application/octet-stream", ""):
        return declared_content_type
    ext = Path(filename).suffix.lower()
    return EXTENSION_TO_CONTENT_TYPE.get(ext, declared_content_type)


def parse_document(file_path: str, content_type: str) -> str:
    """Parse a document and return extracted plain text."""
    parsers = {
        "text/markdown": _parse_markdown,
        "text/x-markdown": _parse_markdown,
        "text/plain": _parse_text,
        DOCX_CONTENT_TYPE: _parse_docx,
        DOC_CONTENT_TYPE: _parse_doc,
        "application/pdf": _parse_pdf,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": _parse_xlsx,
        "application/vnd.openxmlformats-officedocument.presentationml.presentation": _parse_pptx,
    }
    parser = parsers.get(content_type)
    if parser is None:
        raise ValueError(f"Unsupported content type: {content_type}")
    # PostgreSQL text cannot hold NUL characters; no document's meaning lives in them.
    return parser(file_path).replace("\x00", "")


def _parse_markdown(file_path: str) -> str:
    text = Path(file_path).read_text(encoding="utf-8")
    html = markdown.markdown(text)
    return BeautifulSoup(html, "html.parser").get_text(separator="\n").strip()


def _parse_text(file_path: str) -> str:
    data = Path(file_path).read_bytes()
    try:
        if data.startswith((b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")):
            text = data.decode("utf-32")
        elif data.startswith((b"\xff\xfe", b"\xfe\xff")):
            # Notepad's "Unicode" is UTF-16 with a byte-order mark.
            text = data.decode("utf-16")
        else:
            # utf-8-sig drops the byte-order mark Windows editors put at the start.
            text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        # Older documents saved on Windows: cp1252 decodes "smart quotes" and the like.
        text = data.decode("cp1252", errors="replace")
    return text.strip()


def _parse_docx(file_path: str) -> str:
    from docx import Document

    doc = Document(file_path)
    parts = []
    for para in doc.paragraphs:
        if para.text.strip():
            parts.append(para.text.strip())
    for table in doc.tables:
        for row in table.rows:
            row_text = "\t".join(cell.text.strip() for cell in row.cells if cell.text.strip())
            if row_text:
                parts.append(row_text)
    return "\n".join(parts)


DOC_PARSE_TIMEOUT_SECONDS = 30
DOC_PARSE_MEMORY_MB = 512
_WORD97_SCRIPT = str(Path(__file__).with_name("word97.py"))


# At most two .doc readers at once: the worker runs up to ten jobs, and each reader
# may use up to DOC_PARSE_MEMORY_MB.
_DOC_CHILD_SLOTS = threading.BoundedSemaphore(2)


def _parse_doc(file_path: str) -> str:
    """Text of a Word 97-2003 .doc, read by word97.py in a limited child process.

    The child gets no environment (so no secrets), the interpreter's isolated mode,
    memory/CPU/file limits and an audit hook that refuses network, processes and
    changes to the file system and reads nothing but the document and Python's own
    files. Raises DocReadError with a reason for the user.
    """
    timeout = DOC_PARSE_TIMEOUT_SECONDS
    too_long = f"reading it took longer than {timeout} seconds, so it was stopped; the file may be damaged"
    try:
        with _DOC_CHILD_SLOTS:
            proc = subprocess.run(
                [sys.executable, "-I", "-B", _WORD97_SCRIPT, file_path, str(timeout), str(DOC_PARSE_MEMORY_MB)],
                env={"PYTHONIOENCODING": "utf-8"},
                capture_output=True,
                timeout=timeout,
                check=False,
            )
    except subprocess.TimeoutExpired as e:
        _log_child(f"timed out after {timeout} s", e.stderr)
        raise DocReadError(too_long)
    try:
        result = json.loads(proc.stdout)
    except ValueError:
        result = None
    if proc.returncode not in (0, 2) or not isinstance(result, dict):
        _log_child(f"exited with {proc.returncode}", proc.stderr)
    if proc.returncode == -signal.SIGXCPU:
        raise DocReadError(too_long)
    if proc.returncode == -signal.SIGKILL:
        raise DocReadError(MEMORY_REASON)
    if not isinstance(result, dict):
        raise DocReadError("the file is damaged (the reader stopped unexpectedly)")
    if isinstance(result.get("error"), str):
        raise DocReadError(result["error"])
    text = result.get("text")
    if not isinstance(text, str) or proc.returncode != 0:
        raise DocReadError("the file is damaged (the reader stopped unexpectedly)")
    if not text.strip():
        raise DocReadError("no text was found in it")
    return text


def _log_child(what: str, stderr: bytes | None) -> None:
    detail = (stderr or b"")[:2000].decode("utf-8", errors="replace")
    logger.warning("The .doc reader %s; its error output: %s", what, detail or "(none)")


class NotAWordDocument(Exception):
    """An upload named .doc that is not a Word file; the message names it and says why."""


_OLE_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
_ZIP_MAGIC = b"PK\x03\x04"
_SAVE_AS = "open it in Word or LibreOffice and save it as .docx or PDF"


def classify_doc(content: bytes, filename: str) -> str:
    """The content type to store for an upload that claims to be a .doc.

    A real Word 97-2003 file is a .doc; a .docx renamed .doc is read as .docx;
    anything else is refused with a NotAWordDocument naming the file.
    """
    if content.startswith(_OLE_MAGIC):
        return DOC_CONTENT_TYPE
    if content.startswith(_ZIP_MAGIC):
        try:
            with zipfile.ZipFile(BytesIO(content)) as z:
                names = set(z.namelist())
        except MemoryError:
            raise
        except Exception:  # BadZipFile, NotImplementedError ("zip file version") and the like
            return DOCX_CONTENT_TYPE  # a damaged .docx: the worker's parse reports it
        if "word/document.xml" in names or not names & {"xl/workbook.xml", "ppt/presentation.xml"}:
            return DOCX_CONTENT_TYPE
        raise NotAWordDocument(
            f"{filename} is not a Word document (it is an Excel or PowerPoint file); "
            "give it its real extension (.xlsx or .pptx) and upload it again"
        )
    if not content:
        raise NotAWordDocument(f"{filename} is empty")
    if content.lstrip().startswith(b"{\\rtf"):
        raise NotAWordDocument(
            f"{filename} is an RTF file, not a Word document; RTF is not accepted, so save it as .docx or PDF"
        )
    if _looks_like_web_page(content):
        raise NotAWordDocument(
            f"{filename} is a web page (HTML) saved with a .doc name; open it in Word and save it as .docx or PDF"
        )
    if _looks_like_text(content):
        raise NotAWordDocument(
            f"{filename} is not a Word document (it looks like plain text); "
            "if it is text, rename it to .txt and upload it again, otherwise " + _SAVE_AS
        )
    raise NotAWordDocument(f"{filename} is not a Word document (it looks like unknown data); {_SAVE_AS}")


def _looks_like_web_page(content: bytes) -> bool:
    """HTML or MHTML, as Word's "Save as Web Page" and many web apps write it."""
    head = content[:4096]
    if head.startswith((b"\xff\xfe", b"\xfe\xff")):
        text = head.decode("utf-16", errors="ignore")
    else:
        text = head.decode("latin-1")
    text = text.lstrip("\ufeff\xef\xbb\xbf \t\r\n").lower()
    return text.startswith(("<html", "<!doctype html", "mime-version:")) or "<html" in text


def _looks_like_text(content: bytes) -> bool:
    sample = content[:4096]
    if sample.startswith((b"\xff\xfe", b"\xfe\xff")):
        return True  # UTF-16 with a byte-order mark
    if b"\x00" in sample:
        return False
    try:
        text = sample.decode("utf-8")
    except UnicodeDecodeError as e:
        if e.start < len(sample) - 3:  # not merely a character cut at the sample's end
            text = sample.decode("cp1252", errors="replace")
        else:
            text = sample[: e.start].decode("utf-8")
    controls = sum(1 for ch in text if ord(ch) < 0x20 and ch not in "\t\r\n\f")
    return controls == 0


def _parse_pdf(file_path: str) -> str:
    import fitz

    doc = fitz.open(file_path)
    parts = []
    for page in doc:
        text = page.get_text().strip()
        if text:
            parts.append(text)
    doc.close()
    return "\n\n".join(parts)


def _parse_xlsx(file_path: str) -> str:
    from openpyxl import load_workbook

    wb = load_workbook(file_path, read_only=True, data_only=True)
    parts = []
    for sheet in wb:
        for row in sheet.iter_rows(values_only=True):
            row_text = "\t".join(str(cell) for cell in row if cell is not None)
            if row_text.strip():
                parts.append(row_text)
    wb.close()
    return "\n".join(parts)


def _parse_pptx(file_path: str) -> str:
    from pptx import Presentation

    prs = Presentation(file_path)
    parts = []
    for slide in prs.slides:
        for shape in slide.shapes:
            if shape.has_text_frame:
                for para in shape.text_frame.paragraphs:
                    if para.text.strip():
                        parts.append(para.text.strip())
    return "\n".join(parts)
