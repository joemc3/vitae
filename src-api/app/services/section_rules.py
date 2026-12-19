"""What saving one profile section cleans, checks and keeps (CONTRACT-2, section 1).

Pure functions, no database. The server is the one place these rules live: the admin app
shows the answer beside each field. Everything is deterministic, so the same request sent
twice gives the same section both times (a lost answer can be sent again). Nothing here
logs or echoes a person's text: a problem names a place and a sentence.
"""
import copy
import re
import unicodedata
from dataclasses import dataclass
from urllib.parse import urlsplit

from pydantic import TypeAdapter, ValidationError

from app.schemas.profile import (
    Award,
    Basics,
    Certification,
    Education,
    Experience,
    LanguageSkill,
    Project,
    Publication,
    Skill,
    Volunteer,
)
from app.services.employers import _PRESENT_WORDS, GROUP_FIELD, parse_date

DICT_SECTIONS = {"basics"}
MODELS = {
    "basics": Basics,
    "skills": Skill,
    "experience": Experience,
    "education": Education,
    "certifications": Certification,
    "projects": Project,
    "publications": Publication,
    "awards": Award,
    "volunteer": Volunteer,
    "languages": LanguageSkill,
}
ADAPTERS: dict[str, TypeAdapter] = {
    name: TypeAdapter(model if name in DICT_SECTIONS else list[model]) for name, model in MODELS.items()
}
KNOWN = {name: set(model.model_fields) for name, model in MODELS.items()}

# What an entry cannot be saved without: one of these fields (the message names which).
NEEDED: dict[str, tuple[tuple[str, ...], str]] = {
    "experience": (("company", "title"), "Enter a company or a title."),
    "education": (("institution", "degree"), "Enter an institution or a degree."),
    "volunteer": (("organization", "role"), "Enter an organization or a role."),
    "certifications": (("name",), "Enter the name of the certification."),
    "projects": (("name",), "Enter the name of the project."),
    "publications": (("title",), "Enter the title of the publication."),
    "awards": (("title",), "Enter the title of the award."),
    "languages": (("language",), "Enter a language."),
    "skills": (("items",), "Enter at least one skill."),
}

DATE_FIELDS = {
    "experience": ("start_date", "end_date"),
    "education": ("start_date", "end_date"),
    "volunteer": ("start_date", "end_date"),
    "certifications": ("date_obtained", "expiration"),
    "publications": ("date",),
    "awards": ("date",),
}
# Words that stand in for a date in a field that is only ever printed.
_NO_EXPIRY = frozenset({"never", "none", "no expiration", "no expiry", "does not expire", "n/a"})
_NOT_YET_PUBLISHED = frozenset(
    {"forthcoming", "in press", "in preparation", "submitted", "accepted", "under review"}
)
DATE_WORDS = {("certifications", "expiration"): _NO_EXPIRY, ("publications", "date"): _NOT_YET_PUBLISHED}
URL_FIELDS = {"basics": ("linkedin", "website"), "publications": ("url",)}
# Sections whose entries have a start and an end to compare.
PERIOD_SECTIONS = ("experience", "education", "volunteer")

MSG_DATE = "This date cannot be read. Write it like 2015, March 2015 or 2015-03."
MSG_ORDER = "The end is before the start."
MSG_URL = "This is not a web address. It should look like https://example.com."
MSG_EMAIL = "This is not an email address. It should look like name@example.com."
MSG_NAME = "Enter a name. It cannot be left empty."
MSG_CHARACTER = "This contains a character that cannot be saved. Remove it and write it again."

_SEASON = re.compile(r"(?:spring|summer|fall|autumn|winter)\s+(\d{4})")
_EXPECTED = re.compile(r"expected\s+(.+)")
MAX_EMAIL = 254
# "javascript:x", "mailto:a@b.c" have a scheme; "example.com:8080" has a port.
_SCHEME = re.compile(r"[a-z][a-z0-9+.\-]*:(?!\d+(?:[/?#]|$))", re.IGNORECASE)


class SectionRefused(Exception):
    """Something typed is refused. `problems` is the 422's detail: loc and msg, all of them."""

    def __init__(self, problems: list[dict]):
        super().__init__("section refused")
        self.problems = problems


@dataclass
class Prepared:
    """A request after shape, cleaning and checking; `compose` joins it with what is stored."""

    section: str
    base: object  # validated: the section as the page opened it
    value: object  # validated, as sent
    cleaned: object  # `value` cleaned (a dict for basics, a list of entries otherwise)
    unchanged: object  # whether `value` equals `base` (basics), or per entry (lists)


# --- Shape ---------------------------------------------------------------------------------


def _shape_message(error: dict) -> str:
    kind = error["type"]
    if kind == "string_type":
        return "This must be text."
    if kind == "list_type":
        return "This must be a list."
    if kind == "string_too_long":
        return f"Use at most {error.get('ctx', {}).get('max_length', 64)} characters."
    if kind in ("bool_type", "bool_parsing"):
        return "This must be yes or no."
    if kind in ("dict_type", "model_type", "model_attributes_type"):
        return "This must be one entry with named fields."
    return "This is not in a form that can be saved."


def _validated(section: str, raw: object, prefix: tuple = ()) -> tuple[object, list[dict]]:
    if raw is None:
        raw = {} if section in DICT_SECTIONS else []
    try:
        model = ADAPTERS[section].validate_python(raw)
    except ValidationError as e:
        # Place and reason only: the input is the person's own text.
        return None, [
            {"loc": [*prefix, *err["loc"]], "msg": _shape_message(err)}
            for err in e.errors(include_input=False, include_url=False)
        ]
    return ADAPTERS[section].dump_python(model, exclude_none=True, mode="json"), []


# --- Cleaning ------------------------------------------------------------------------------


_NOT_TEXT = re.compile("[\x00\ud800-\udfff]")  # NUL, and half an emoji (a lone surrogate)


def clean_text(text: str) -> str:
    return _NOT_TEXT.sub("", text).strip()


def _has_lone_surrogate(value: object) -> bool:
    if isinstance(value, str):
        return any("\ud800" <= c <= "\udfff" for c in value)
    if isinstance(value, list):
        return any(_has_lone_surrogate(v) for v in value)
    if isinstance(value, dict):
        return any(_has_lone_surrogate(v) for v in value.values())
    return False


def complete_url(text: str) -> str:
    """"example.com" becomes "https://example.com"; anything with a scheme or a space is left to the check."""
    if not text or any(c.isspace() for c in text) or _SCHEME.match(text):
        return text
    return f"https://{text}"


def clean_entry(section: str, entry: dict, counterpart: dict | None = None) -> dict:
    """Text trimmed, NUL removed, blank text and blank list lines dropped, addresses completed.

    A field that equals the one in `counterpart` (the stored entry this one replaces) is left
    exactly as it is: saving one field does not rewrite another.
    """
    out: dict = {}
    for key, value in entry.items():
        if counterpart is not None and not _is_empty(value) and counterpart.get(key) == value:
            out[key] = value
            continue
        if isinstance(value, str):
            value = clean_text(value)
            if key in URL_FIELDS.get(section, ()):
                value = complete_url(value)
            if not value:
                continue
        elif isinstance(value, list):
            value = [t for t in (clean_text(item) for item in value) if t]
            if not value:
                continue
        out[key] = value
    return out


# --- Checking ------------------------------------------------------------------------------


def _is_web_address(text: str) -> bool:
    if any(c.isspace() for c in text):
        return False
    try:
        parts = urlsplit(text)
        parts.port  # noqa: B018  (raises for a port that is not a number)
    except ValueError:
        return False
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        return False
    if "@" in parts.netloc:  # "jane@example.com" is an email, and opens example.com
        return False
    labels = parts.hostname.split(".")
    if len(labels) < 2 or labels[-1].isdigit():
        # A DOI ("10.1000/xyz") is not an address; a full IPv4 address is.
        return len(labels) == 4 and all(l.isascii() and l.isdigit() and int(l) <= 255 for l in labels)
    return all(
        label
        and all(c.isalnum() or c == "-" or unicodedata.category(c).startswith("M") or (c == "_" and i < len(labels) - 2)
                for c in label)
        and not label.startswith("-")
        and not label.endswith("-")
        for i, label in enumerate(labels)
    )


def _is_email(text: str) -> bool:
    """name@host.tld: one "@", a dot inside the host, no spaces. Linear, and not over 254."""
    if len(text) > MAX_EMAIL or any(c.isspace() for c in text) or text.count("@") != 1:
        return False
    local, host = text.split("@")
    return bool(local) and "." in host[1:-1]


def _is_date(text: str, *, work: bool, end: bool, words: frozenset = frozenset()) -> bool:
    if parse_date(text) is not None:
        return True
    value = text.strip().casefold()
    if value.rstrip(".") in words:
        return True
    if end and value.rstrip(".") in _PRESENT_WORDS:
        return True
    if work:
        return False
    if _SEASON.fullmatch(value):
        return 1900 <= int(_SEASON.fullmatch(value).group(1)) <= 2200
    expected = _EXPECTED.fullmatch(value)
    return bool(expected) and (parse_date(expected.group(1)) is not None or bool(_SEASON.fullmatch(expected.group(1))))


def _ends_before(end: str, start: str) -> bool:
    """Only as exactly as both are given: "2015" to "2015-03" is fine."""
    e, s = parse_date(end), parse_date(start)
    if e is None or s is None:
        return False
    if e[1] is None or s[1] is None:
        return e[0] < s[0]
    return e < s


def _check(
    section: str, entry: dict, loc: tuple, known: dict[str, set], periods: set, problems: list[dict], order: bool = True
) -> None:
    """`known`: for each field, the cleaned values the stored section already has; never refused."""

    def problem(*place, msg: str) -> None:
        problems.append({"loc": [*loc, *place], "msg": msg})

    def new(field: str) -> bool:
        return field in entry and entry[field] not in known.get(field, ())

    if section == "basics":
        # A stored name that is itself blank is no name: a change to another field is not refused.
        if not entry.get("name") and any(v.strip() for v in known.get("name", ())):
            problem("name", msg=MSG_NAME)
        if new("email") and not _is_email(entry["email"]):
            problem("email", msg=MSG_EMAIL)
    else:
        fields, message = NEEDED[section]
        if not any(entry.get(f) for f in fields):
            problem(*(fields if len(fields) == 1 else ()), msg=message)

    for field in URL_FIELDS.get(section, ()):
        if new(field) and not _is_web_address(entry[field]):
            problem(field, msg=MSG_URL)

    work = section == "experience"
    for field in DATE_FIELDS.get(section, ()):
        words = DATE_WORDS.get((section, field), frozenset())
        if new(field) and not _is_date(entry[field], work=work, end=field == "end_date", words=words):
            problem(field, msg=MSG_DATE)

    if order and section in PERIOD_SECTIONS:
        start, end = entry.get("start_date"), entry.get("end_date")
        if start and end and (start, end) not in periods and _ends_before(end, start):
            problem("end_date", msg=MSG_ORDER)


# --- Comparing -----------------------------------------------------------------------------


def _is_empty(value: object) -> bool:
    return value is None or value is False or value == [] or value == {} or (isinstance(value, str) and not value.strip())


def reduce_entry(section: str, entry: object, *, group: bool) -> object:
    """An entry as the app knows it: unknown fields gone, missing, null, blank and empty equal.

    `group` leaves employer_group in the comparison; handing a company's positions together
    by hand is not a change of the entry.
    """
    if not isinstance(entry, dict):
        return entry
    out: dict = {}
    for key, value in entry.items():
        if key not in KNOWN[section] or (key == GROUP_FIELD and not group):
            continue
        if isinstance(value, list):
            value = [v for v in value if not _is_empty(v)]
        elif key == GROUP_FIELD and isinstance(value, str):
            value = value.strip()
        if not _is_empty(value):
            out[key] = value
    return out


def reduce_section(section: str, value: object, *, group: bool = True) -> object:
    """A whole section reduced. An entry with nothing in it is still an entry: it can be removed."""
    if section in DICT_SECTIONS:
        return reduce_entry(section, value, group=group) if isinstance(value, dict) else {}
    if not isinstance(value, list):
        return []
    return [reduce_entry(section, e, group=group) for e in value]


def same_section(section: str, a: object, b: object) -> bool:
    return reduce_section(section, a) == reduce_section(section, b)


# --- The whole request ---------------------------------------------------------------------


def prepare(section: str, raw_base: object, raw_value: object, order: bool = True) -> Prepared:
    """Shape, which entries changed, cleaning, checking. Raises SectionRefused with every problem.

    `order` False leaves out "The end is before the start." (a page that prints no start date).
    """
    base, base_problems = _validated(section, raw_base, ("base",))
    value, problems = _validated(section, raw_value)
    if base_problems or problems:
        raise SectionRefused(base_problems + problems)

    if section in DICT_SECTIONS:
        cleaned = clean_entry(section, value, base)
        unchanged = reduce_entry(section, value, group=True) == reduce_entry(section, base, group=True)
        if not unchanged:
            _check(section, cleaned, (), _known_values(section, [base]), set(), problems, order)
            problems += _surrogates(cleaned, ())
        if problems:
            raise SectionRefused(problems)
        return Prepared(section, base, value, cleaned, unchanged)

    base_reduced = [reduce_entry(section, e, group=False) for e in base]
    value_reduced = [reduce_entry(section, e, group=False) for e in value]
    in_place = len(value) == len(base)
    known = _known_values(section, base)
    periods = {
        (e["start_date"], e["end_date"])
        for b in base
        for e in (clean_entry(section, b), b)
        if e.get("start_date") and e.get("end_date")
    }
    cleaned, unchanged = [], []
    for index, entry in enumerate(value):
        same = value_reduced[index] in base_reduced
        # The entry this one replaces, if it is that: its untouched fields stay as stored.
        replaced = base[index] if in_place and not same and base_reduced[index] not in value_reduced else None
        entry = clean_entry(section, entry, replaced)
        cleaned.append(entry)
        unchanged.append(same)
        if not same:
            _check(section, entry, (index,), known, periods, problems, order)
            problems += _surrogates(entry, (index,))
        elif _has_lone_surrogate(value[index]):
            # Never stored, so it cannot match what is stored: saying so beats a 409 or a 500.
            problems.append({"loc": [index], "msg": MSG_CHARACTER})
    if problems:
        raise SectionRefused(problems)
    return Prepared(section, base, value, cleaned, unchanged)


def _surrogates(entry: dict, loc: tuple) -> list[dict]:
    """A half emoji left in a field kept as it was (cleaning drops it from the rest)."""
    return [{"loc": [*loc, k], "msg": MSG_CHARACTER} for k, v in entry.items() if _has_lone_surrogate(v)]


def _known_values(section: str, entries: list) -> dict[str, set]:
    """For each field, the values the stored section has in it, in any entry: as stored and cleaned."""
    known: dict[str, set] = {}
    for entry in entries:
        for source in (entry, clean_entry(section, entry)):
            for field, value in source.items():
                if isinstance(value, str):
                    known.setdefault(field, set()).add(value)
    return known


def _unknown_fields(section: str, entry: object) -> dict:
    if not isinstance(entry, dict):
        return {}
    return {k: copy.deepcopy(v) for k, v in entry.items() if k not in KNOWN[section]}


def compose(prep: Prepared, stored: object) -> object:
    """The section as it is to be stored, given what is stored now.

    Entries the person did not change are what is stored, verbatim and unknown fields
    included (only their hand-made grouping follows the request). A changed entry is the
    cleaned one; fields the app does not know are kept on it when the list has the same
    length and the entry at its place is the one that was replaced. Basics keeps them always.
    """
    section = prep.section
    if section in DICT_SECTIONS:
        stored_dict = stored if isinstance(stored, dict) else {}
        if prep.unchanged:
            return copy.deepcopy(stored_dict)
        return {**_unknown_fields(section, stored_dict), **prep.cleaned}

    stored_list = stored if isinstance(stored, list) else []
    stored_reduced = [reduce_entry(section, e, group=False) for e in stored_list]
    value_reduced = [reduce_entry(section, e, group=False) for e in prep.value]
    base_reduced = [reduce_entry(section, e, group=False) for e in prep.base]
    in_place = len(prep.value) == len(prep.base) == len(stored_list)
    # Every unchanged entry first takes the stored one at its own place, if that matches; the
    # rest take the first match not taken: of twins, each keeps its own.
    chosen: dict[int, int] = {}
    for index in range(len(prep.cleaned)):
        if prep.unchanged[index] and index < len(stored_reduced) and stored_reduced[index] == value_reduced[index]:
            chosen[index] = index
    taken = set(chosen.values())
    for index in range(len(prep.cleaned)):
        if prep.unchanged[index] and index not in chosen:
            matches = [i for i, r in enumerate(stored_reduced) if r == value_reduced[index]]
            chosen[index] = next((i for i in matches if i not in taken), matches[0] if matches else -1)
            taken.add(chosen[index])
    out = []
    for index, entry in enumerate(prep.cleaned):
        if not prep.unchanged[index]:
            item = dict(entry)
            if in_place and base_reduced[index] not in value_reduced:
                item = {**_unknown_fields(section, stored_list[index]), **item}
            out.append(item)
            continue
        if chosen[index] < 0:
            out.append(entry)  # cannot be: the stored section is the base when this is saved
            continue
        item = copy.deepcopy(stored_list[chosen[index]])
        if section == "experience" and isinstance(item, dict):
            wanted = entry.get(GROUP_FIELD)
            has = item.get(GROUP_FIELD)
            if (has.strip() if isinstance(has, str) else None) != (wanted or None):
                item.pop(GROUP_FIELD, None)
                if wanted:
                    item[GROUP_FIELD] = wanted
        out.append(item)
    return out


def describe_problem(section: str, problem: dict) -> str:
    """One refused field in words: where, then the sentence. Never the text that was typed.

    `loc` is [index, field] for a list section (the index is of the proposed list) and
    [field] for basics. A place under "base" is the caller's own data and is named as such.
    """
    loc = [p for p in problem.get("loc", []) if p != "base"]
    place = section
    if section not in DICT_SECTIONS and loc and isinstance(loc[0], int):
        place += f", entry {loc[0] + 1}"
        loc = loc[1:]
    if loc:
        place += f", {loc[0]}"
    return f"{place}: {problem.get('msg', '')}"
