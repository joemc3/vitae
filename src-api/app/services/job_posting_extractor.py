import asyncio
import json
import logging
import math
import re
import uuid
from urllib.parse import urlsplit

import httpx
from bs4 import BeautifulSoup
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import llm_service
from app.services.section_rules import clean_text, complete_url

logger = logging.getLogger(__name__)

FETCH_SECONDS = 25  # the whole fetch, redirects included
AI_SECONDS = 75  # the whole call, the provider library's own retries included
MIN_NOSCRIPT = 200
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
    "ai_timeout": "The AI did not answer in time. Try again in a moment, or use Manual Entry.",
    "cut_off": "The posting is too long for the chosen AI model: its answer was cut off. "
    "Take out what is not about the job and use Paste Text, choose another model in Settings, or use Manual Entry.",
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
    title = clean_text(soup.title.get_text(separator="\n", strip=True)) if soup.title is not None else ""

    # "Enable JavaScript" is no posting; a long text that is nowhere else may be one.
    noscript = "\n".join(tag.get_text(separator="\n", strip=True) for tag in soup("noscript"))
    for tag in soup(["script", "style", "noscript", "nav", "footer", "header"]):
        tag.decompose()

    text = clean_text(soup.get_text(separator="\n", strip=True))
    if text and text != title:  # a page its scripts have yet to fill often has a title and nothing else
        return text
    noscript = clean_text(noscript)
    return f"{title}\n{noscript}".strip() if len(noscript) >= MIN_NOSCRIPT else ""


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


def _named(value: dict) -> dict:
    """The object with its names as ours are written: "Job Title" stays another name, "Title" is ours."""
    out: dict = {}
    for name, item in value.items():
        ours = name.strip().lower()
        out.setdefault(ours if ours in _FIELDS else name, item)
    return out


def _postings_in(value, depth: int = 3) -> list[dict]:
    """The objects that have at least one of our fields: the value itself, or inside a wrapper or a list."""
    if isinstance(value, dict):
        named = _named(value)
        if any(name in named for name in _FIELDS[:3]):
            return [named]
        inside = _postings_in(list(value.values()), depth)
        if "requirements" not in named:
            return inside
        return [{"requirements": named["requirements"], **found} for found in inside] or [named]
    if isinstance(value, list) and depth > 0:
        return [found for item in value[:MAX_PARSE_TRIES] for found in _postings_in(item, depth - 1)]
    return []


def _objects_in(text: str):
    """Each object that stands in the text, not those inside another."""
    decoder = json.JSONDecoder(strict=False)
    start = 0
    for _ in range(MAX_PARSE_TRIES):
        start = text.find("{", start)
        if start < 0:
            return
        try:
            value, start = decoder.raw_decode(text, start)
            yield value
        except (ValueError, RecursionError):
            start += 1


def _says(posting: dict) -> int:
    """How many of title, company and description it has."""
    return sum(map(bool, (_text(posting.get("title")), _text(posting.get("company")), _description(posting.get("description")))))


def parse_extraction_response(response_text: str) -> dict:
    """The posting in a model's answer: the object that says most, as an example may stand before the
    real one. Raises ExtractionFailed("unreadable"); nothing of the answer is in it."""
    text = response_text.strip() if isinstance(response_text, str) else ""
    whole, ok = _load(text)
    is_object = ok and (isinstance(whole, dict) or (isinstance(whole, list) and any(isinstance(v, dict) for v in whole)))
    if ok:
        values = [whole]
    else:
        blocks = [_load(block.strip()) for block in _FENCE.findall(text)]
        is_object = any(ok and isinstance(value, dict) for value, ok in blocks)
        values = [value for value, ok in blocks if ok] + list(_objects_in(text))
    # Of several postings in one value the first. Of several values that say as much the last: an
    # echo of the prompt, or a first try, stands before the answer.
    found = [max(postings, key=_says) for value in values if (postings := _postings_in(value))]
    if found:
        return max(reversed(found), key=_says)
    if is_object:  # readable, and it says nothing: a draft with every field empty
        return {}
    raise ExtractionFailed("unreadable")


_PLACEHOLDER = re.compile(
    r"""(?ix)^(
        (unknown | unspecified | undisclosed) (\s+ (company | employer | organi[sz]ation | (job\s+)? title))?
        | n\s*/\s*a | na | none | null | nil | string (\s* [—-] .*)? | tbd | tba
        | not \s+ (specified | provided | mentioned | stated | available | found | given | listed | applicable)
          (\s+ (in | by | on) \s+ .{1,40})?
    )$"""
)


def _is_placeholder(text: str) -> bool:
    if not any(c.isalnum() for c in text):  # dashes, "?", a space of no width
        return True
    bare = " ".join(text.strip(" \t\r\n.()[]{}<>\"'*_").split())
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
    """Empty when a part of it cannot be read: the whole text stands in, and nothing is left out unseen."""
    if isinstance(value, list) and all(isinstance(v, str) for v in value):
        value = "\n".join(t for t in (clean_text(v) for v in value) if t)
    if not isinstance(value, str):
        return ""
    text = clean_text(value)
    return "" if _is_placeholder(text) else text


def _texts(value, depth: int = 4) -> list[str]:
    """Every text in a value, a number written out, at most MAX_REQUIREMENT_ITEMS."""
    if isinstance(value, bool) or value is None or depth < 0:
        return []
    if isinstance(value, int) and abs(value) < 10**12 or isinstance(value, float) and math.isfinite(value):
        return [str(value)]
    if isinstance(value, str):
        text = _text(value, MAX_REQUIREMENT_TEXT)
        return [text] if text else []
    if isinstance(value, dict):
        value = list(value.values())
    if isinstance(value, list):
        return [t for item in value[:MAX_REQUIREMENT_ITEMS] for t in _texts(item, depth - 1)][:MAX_REQUIREMENT_ITEMS]
    return []


def _requirements(value) -> dict | None:
    """Texts and lists of texts under the names that are there; None when nothing is left."""
    if not isinstance(value, dict):
        texts = _texts(value)
        return {"qualifications": texts} if texts else None
    kept: dict = {}
    for key, item in list(value.items())[:MAX_REQUIREMENT_KEYS]:
        name, texts = _text(key, 100), _texts(item)
        if name and texts:
            kept[name] = texts if isinstance(item, (list, dict)) else texts[0]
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


_SPACE_AFTER_HOST = re.compile(r"((?:https?://)?[^\s/?#]+)([/?#].*)", re.IGNORECASE | re.DOTALL)
_HOST = re.compile(r"[\w.\-]+|[0-9a-f:.]+", re.IGNORECASE)


def _address(url: str) -> tuple[str, str]:
    """(address, host). Raises ExtractionFailed("not_address"). Whether there is such a host, the fetch tells."""
    url = clean_text(url)
    if parts := _SPACE_AFTER_HOST.fullmatch(url):
        url = parts[1] + re.sub(r"\s+", "%20", parts[2])
    url = complete_url(url)
    try:
        split = urlsplit(url)
        split.port  # noqa: B018  (raises for a port that is not a number)
        host = split.hostname
        httpx.URL(url)
    except (ValueError, httpx.InvalidURL):
        raise ExtractionFailed("not_address") from None
    if (
        len(url) > MAX_URL
        or any(c.isspace() for c in url)
        or split.scheme.lower() not in ("http", "https")
        or "@" in split.netloc  # an email address, or a name and password
        or not host
        or not _HOST.fullmatch(host)
    ):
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
    except (httpx.HTTPError, httpx.InvalidURL, UnicodeError) as e:  # the last two: where a redirect points
        raise ExtractionFailed("unreachable", error_class=type(e).__name__) from None

    code = response.status_code
    if code in (404, 410):
        raise ExtractionFailed("not_found", status=code)
    if 500 <= code < 600:
        raise ExtractionFailed("site_fault", status=code)
    if not 200 <= code < 300:
        raise ExtractionFailed("refused", status=code)
    kind = response.headers.get("content-type", "").split(";")[0].strip().lower()
    if kind and not (kind.startswith("text/") or kind.endswith(("xml", "json"))):
        raise ExtractionFailed("not_page", status=code)
    text = extract_from_html(response.text)
    if not text:
        raise ExtractionFailed("empty_page", status=code)
    return url, host, text


# --- The two ways in -----------------------------------------------------------------------


async def _ask(raw_text: str, model: str, user_id: uuid.UUID, db: AsyncSession) -> dict:
    try:
        async with asyncio.timeout(AI_SECONDS):
            answer = await llm_service.complete(model, build_extraction_prompt(raw_text), user_id, db, timeout=AI_SECONDS)
    except TimeoutError:
        raise ExtractionFailed("ai_timeout", error_class="TimeoutError") from None
    except llm_service.LLMError as e:
        kind = "ai_timeout" if e.kind == "timeout" else e.kind
        sentence = SENTENCES[kind] if kind in ("ai_timeout", "cut_off") else str(e) or SENTENCES["other"]
        raise ExtractionFailed(kind, sentence, error_class=type(e).__name__) from None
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
