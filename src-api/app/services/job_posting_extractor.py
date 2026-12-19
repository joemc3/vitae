import asyncio
import json
import logging
import re
import uuid
from urllib.parse import urlsplit

import httpx
from bs4 import BeautifulSoup
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import llm_service
from app.services.section_rules import _is_web_address, clean_text, complete_url

logger = logging.getLogger(__name__)

FETCH_SECONDS = 25  # the whole fetch, redirects included
AI_SECONDS = 75
MAX_URL = 2048
MAX_NAME = 255
MAX_PARSE_TRIES = 50
MAX_REQUIREMENT_KEYS = 50
MAX_REQUIREMENT_ITEMS = 200
MAX_REQUIREMENT_TEXT = 2000

EXTRACTION_SYSTEM_PROMPT = """You are a job posting parser. You will receive the text content of a job posting and must extract structured information from it.

Return ONLY valid JSON matching this exact structure:

{
  "title": "string — the job title",
  "company": "string — the company name",
  "description": "string — cleaned-up job description",
  "requirements": {
    "required_skills": ["string"],
    "preferred_skills": ["string"],
    "experience_level": "string",
    "qualifications": ["string"]
  }
}

Do not guess. If a field cannot be determined from the text, leave it out: never write "Unknown", "N/A" or "Not specified". Return ONLY the JSON object, no markdown formatting, no explanation."""

NEXT = "Copy the posting's text from your browser and use Paste Text, or use Manual Entry."
SENTENCES = {
    "not_address": f"That does not look like a web address. Check it. {NEXT}",
    "unreachable": f"Vitae could not reach that address. Check that it is right. {NEXT}",
    "timeout": f"That page did not answer in time. {NEXT}",
    "redirects": f"That address keeps sending the browser from page to page, so the posting could not be opened. {NEXT}",
    "not_found": f"There is nothing at that address. Check it. {NEXT}",
    "site_fault": f"The site had a fault when Vitae asked for the page. Try again later. {NEXT}",
    "refused": f"The site would not let Vitae read that page. Many job sites do this. {NEXT}",
    "not_page": f"That address is a file, such as a PDF, and not a web page, so Vitae cannot read it. {NEXT}",
    "empty_page": f"Vitae found no text on that page. Some sites only show a posting once their scripts run in a browser. {NEXT}",
    "blank": "There is no text to read. Paste the posting's text into the box, or use Manual Entry.",
    "unreadable": "The AI's answer could not be read as a job posting. Try again, or use Manual Entry.",
    "other": "Something unexpected went wrong while reading the posting. Try again, or use Manual Entry.",
}


class ExtractionFailed(Exception):
    """A posting could not be turned into a draft. The sentence is for a person and holds nothing
    of the posting, the answer or the address; `status` and `error_class` are for the log."""

    def __init__(self, kind: str, sentence: str | None = None, status: int | None = None, error_class: str | None = None):
        self.kind = kind
        self.sentence = sentence or SENTENCES[kind]
        self.status = status
        self.error_class = error_class
        super().__init__(self.sentence)


def log_failure(source: str, user_id: uuid.UUID, failure: ExtractionFailed, host: str | None = None) -> None:
    """One line: the kind, the HTTP status, the class of an unforeseen error, the host. Nothing else."""
    logger.warning(
        "Job posting not read (%s): %s%s%s, host %s, user %s",
        source,
        failure.kind,
        f", HTTP {failure.status}" if failure.status else "",
        f", {failure.error_class}" if failure.error_class else "",
        host or "-",
        user_id,
    )


def extract_from_html(html: str) -> str:
    """Extract clean text content from HTML."""
    soup = BeautifulSoup(html, "html.parser")

    for tag in soup(["script", "style", "noscript", "nav", "footer", "header"]):
        tag.decompose()

    text = clean_text(soup.get_text(separator="\n", strip=True))
    if soup.title is not None:
        # A page its scripts have yet to fill often has a title and nothing else.
        title = clean_text(soup.title.get_text(separator="\n", strip=True))
        if text == title:
            return ""
    return text


def build_extraction_prompt(raw_text: str) -> list[dict]:
    """Build LLM messages for job posting extraction."""
    return [
        {"role": "system", "content": EXTRACTION_SYSTEM_PROMPT},
        {"role": "user", "content": f"Extract structured information from this job posting:\n\n{raw_text}"},
    ]


# --- Reading the model's answer ------------------------------------------------------------


_FIELDS = ("title", "company", "description", "requirements")
_FENCE = re.compile(r"```[a-zA-Z]*[ \t]*\n?(.*?)```", re.DOTALL)


def _load(text: str):
    try:
        return json.loads(text, strict=False), True
    except (ValueError, RecursionError):
        return None, False


def _object_of(value) -> dict | None:
    """An object, or the first object of a list."""
    if isinstance(value, dict):
        return value
    if isinstance(value, list):
        return next((item for item in value if isinstance(item, dict)), None)
    return None


def parse_extraction_response(response_text: str) -> dict:
    """The object in a model's answer. Raises ExtractionFailed("unreadable"); nothing of the answer is in it."""
    text = response_text.strip() if isinstance(response_text, str) else ""
    value, ok = _load(text)
    if ok and (found := _object_of(value)) is not None:
        return found
    for block in _FENCE.findall(text):
        value, ok = _load(block.strip())
        if ok and (found := _object_of(value)) is not None:
            return found
    decoder = json.JSONDecoder(strict=False)
    start = -1
    for _ in range(MAX_PARSE_TRIES):
        start = text.find("{", start + 1)
        if start < 0:
            break
        try:
            value, _end = decoder.raw_decode(text, start)
        except (ValueError, RecursionError):
            continue
        if isinstance(value, dict) and any(name in value for name in _FIELDS):
            return value
    raise ExtractionFailed("unreadable")


_PLACEHOLDER = re.compile(
    r"""(?ix)^(
        unknown | unspecified | undisclosed | n\s*/\s*a | na | none | null | nil | tbd | tba | - | -- | — | \?
        | not \s+ (specified | provided | mentioned | stated | available | found | given | listed | applicable)
    )$"""
)


def _is_placeholder(text: str) -> bool:
    bare = " ".join(text.strip(" \t\r\n.()[]{}\"'*_").split())
    return bool(_PLACEHOLDER.match(bare))


def _text(value, limit: int | None = None) -> str:
    """A string trimmed and with whitespace runs made one space; any other type, or a placeholder word, is empty."""
    if not isinstance(value, str):
        return ""
    text = " ".join(clean_text(value).split())
    if _is_placeholder(text):
        return ""
    return text[:limit].rstrip() if limit else text


def _description(value) -> str:
    if isinstance(value, list):
        value = "\n".join(t for t in (clean_text(v) for v in value if isinstance(v, str)) if t)
    if not isinstance(value, str):
        return ""
    text = clean_text(value)
    return "" if _is_placeholder(text) else text


def _requirements(value) -> dict | None:
    """Only texts and lists of texts, under the names that are there; None when nothing is left."""
    if not isinstance(value, dict):
        return None
    kept: dict = {}
    for key, item in list(value.items())[:MAX_REQUIREMENT_KEYS]:
        name = _text(key, 100)
        if not name:
            continue
        if isinstance(item, list):
            texts = [t for t in (_text(v, MAX_REQUIREMENT_TEXT) for v in item[:MAX_REQUIREMENT_ITEMS]) if t]
            if texts:
                kept[name] = texts
        elif text := _text(item, MAX_REQUIREMENT_TEXT):
            kept[name] = text
    return kept or None


def to_draft(parsed: dict, raw_text: str, source_url: str | None = None) -> dict:
    """The draft for the page. Never fails: what the model got wrong is left empty, and the page marks it."""
    raw_text = clean_text(raw_text)
    return {
        "title": _text(parsed.get("title"), MAX_NAME),
        "company": _text(parsed.get("company"), MAX_NAME),
        "description": _description(parsed.get("description")) or raw_text,
        "requirements": _requirements(parsed.get("requirements")),
        "source_url": source_url if source_url and len(source_url) <= MAX_URL else None,
        "raw_text": raw_text,
    }


# --- Fetching a page -----------------------------------------------------------------------


def _address(url: str) -> tuple[str, str]:
    """(address, host). Raises ExtractionFailed("not_address"). A host without a dot ("localhost") is allowed."""
    url = complete_url(clean_text(url))
    try:
        parts = urlsplit(url)
        parts.port  # noqa: B018  (raises for a port that is not a number)
        host = parts.hostname
    except ValueError:
        raise ExtractionFailed("not_address") from None
    if not url or len(url) > MAX_URL or any(c.isspace() for c in url) or parts.scheme.lower() not in ("http", "https") or not host:
        raise ExtractionFailed("not_address")
    if "." in host:
        ok = _is_web_address(url)
    else:
        ok = "@" not in parts.netloc and bool(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?", host))
    if not ok:
        raise ExtractionFailed("not_address")
    return url, host[:253]


async def _get(url: str) -> httpx.Response:
    async with httpx.AsyncClient(follow_redirects=True, timeout=httpx.Timeout(FETCH_SECONDS)) as client:
        return await client.get(url)


async def fetch_page(url: str) -> tuple[str, str, str]:
    """(address, host, the page's text). Raises ExtractionFailed with a sentence by the case."""
    url, host = _address(url)
    try:
        async with asyncio.timeout(FETCH_SECONDS):
            response = await _get(url)
    except TimeoutError:
        raise ExtractionFailed("timeout", error_class="TimeoutError") from None
    except httpx.TooManyRedirects:
        raise ExtractionFailed("redirects") from None
    except httpx.TimeoutException as e:
        raise ExtractionFailed("timeout", error_class=type(e).__name__) from None
    except (httpx.InvalidURL, httpx.UnsupportedProtocol, UnicodeError) as e:
        raise ExtractionFailed("not_address", error_class=type(e).__name__) from None
    except httpx.HTTPError as e:
        raise ExtractionFailed("unreachable", error_class=type(e).__name__) from None

    code = response.status_code
    if code in (404, 410):
        raise ExtractionFailed("not_found", status=code)
    if 500 <= code < 600:
        raise ExtractionFailed("site_fault", status=code)
    if not 200 <= code < 300:
        raise ExtractionFailed("refused", status=code)
    kind = response.headers.get("content-type", "").split(";")[0].strip().lower()
    if kind and not (kind.startswith("text/") or kind in ("application/xhtml+xml", "application/xml")):
        raise ExtractionFailed("not_page", status=code)
    text = extract_from_html(response.text)
    if not text:
        raise ExtractionFailed("empty_page", status=code)
    return url, host, text


# --- The two ways in -----------------------------------------------------------------------


async def _ask(raw_text: str, model: str, user_id: uuid.UUID, db: AsyncSession) -> dict:
    try:
        answer = await llm_service.complete(model, build_extraction_prompt(raw_text), user_id, db, timeout=AI_SECONDS)
    except llm_service.LLMError as e:
        raise ExtractionFailed(e.kind, str(e) or SENTENCES["other"], error_class=type(e).__name__) from None
    return parse_extraction_response(answer)


def _unforeseen(e: Exception) -> ExtractionFailed:
    return ExtractionFailed("other", error_class=type(e).__name__)


async def extract_from_url(
    url: str,
    model: str,
    user_id: uuid.UUID,
    db: AsyncSession,
) -> dict:
    """Fetch a URL, extract text, and parse via LLM. Raises ExtractionFailed (already logged)."""
    host = None
    try:
        url, host = _address(url)
        _, _, raw_text = await fetch_page(url)
        parsed = await _ask(raw_text, model, user_id, db)
        return to_draft(parsed, raw_text, url)
    except ExtractionFailed as e:
        failure = e
    except Exception as e:  # anything unforeseen: its class goes to the log, never its text
        failure = _unforeseen(e)
    log_failure("from-url", user_id, failure, host)
    raise failure from None


async def extract_from_text(
    raw_text: str,
    model: str,
    user_id: uuid.UUID,
    db: AsyncSession,
) -> dict:
    """Parse raw text via LLM. Raises ExtractionFailed (already logged)."""
    try:
        raw_text = clean_text(raw_text)
        if not raw_text:
            raise ExtractionFailed("blank")
        parsed = await _ask(raw_text, model, user_id, db)
        return to_draft(parsed, raw_text)
    except ExtractionFailed as e:
        failure = e
    except Exception as e:
        failure = _unforeseen(e)
    log_failure("from-text", user_id, failure)
    raise failure from None
