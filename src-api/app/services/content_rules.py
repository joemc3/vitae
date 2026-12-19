"""What a resume's or a site's own content may hold, and what is made of what a model wrote.

Pure functions, no database, nothing logged: a problem names a place and a sentence, never
the person's text. Two kinds of content:

- `"resume"`: what the resume template prints (`templates/resume/base.html.j2`), with the
  person's `basics` and each position's `employer_group`.
- `"site"`: the shape of a profile after tailoring. Every field of `section_rules.KNOWN`
  but `basics.photo` (a photo is published from an upload, never from a typed address),
  and `experience.location` and `projects.url`, which `profile_transform` prints and
  `section_rules` does not know.

`normalise` is for what a model returned or what was stored long ago: it never refuses.
`shape` is for a draft, strict and lossless, so that indexes do not move. `check` is for
what a person saves.
"""
import json
import math
import re
from dataclasses import dataclass

from app.services import section_rules
from app.services.employers import _PRESENT_WORDS, GROUP_FIELD, MAX_GROUP_LENGTH, normalise_company

MAX_BYTES = 300_000
# A page can only show so many; a request that is wrong everywhere is not answered in full.
MAX_PROBLEMS = 100

MSG_OBJECT = "The content is not in a form that can be shown."
MSG_TEXT = "This must be text."
MSG_LIST = "This must be a list."
MSG_ENTRY = "This must be one entry with named fields."
MSG_YES_NO = "This must be yes or no."
MSG_TOO_BIG = f"The content is too long. It can be at most {MAX_BYTES // 1000} kB."
MSG_TOO_LONG_GROUP = f"Use at most {MAX_GROUP_LENGTH} characters."
MSG_CHARACTER = section_rules.MSG_CHARACTER
MSG_NAME = section_rules.MSG_NAME


class ContentRefused(Exception):
    """A draft that cannot be shown or saved. `problems` is the 422's detail: loc and msg."""

    def __init__(self, problems: list[dict]):
        super().__init__("content refused")
        self.problems = problems


@dataclass(frozen=True)
class Section:
    kind: str  # "text", "dict" (one entry) or "list" (of entries)
    fields: dict  # for "dict" and "list": field name -> "text" | "list" | "bool" | "group"


def _fields(texts: str = "", lists: str = "", flags: str = "", group: bool = False) -> dict:
    found = {name: "text" for name in texts.split()}
    found.update({name: "list" for name in lists.split()})
    found.update({name: "bool" for name in flags.split()})
    if group:
        found[GROUP_FIELD] = "group"
    return found


RESUME: dict[str, Section] = {
    "basics": Section("dict", _fields("name title email phone location linkedin website")),
    "summary": Section("text", {}),
    "experience": Section("list", _fields("company title start_date end_date", "bullets", group=True)),
    "skills": Section("list", _fields("category", "items")),
    "education": Section("list", _fields("institution degree end_date")),
    "certifications": Section("list", _fields("name issuer date")),
    "projects": Section("list", _fields("name description", "technologies")),
    "publications": Section("list", _fields("title venue date")),
    "awards": Section("list", _fields("title issuer date")),
    "languages": Section("list", _fields("language proficiency")),
}

# Fields that hold lines of text and the one yes/no field; everything else of a profile is text.
_SITE_LISTS = {("skills", "items"), ("experience", "highlights"), ("projects", "technologies"), ("projects", "outcomes")}
_SITE_FLAGS = {("experience", "current")}
# Printed by profile_transform, unknown to section_rules.
_SITE_EXTRA = {"experience": ("location",), "projects": ("url",)}
_SITE_LEFT_OUT = {("basics", "photo")}


def _site() -> dict[str, Section]:
    sections = {}
    for name, known in section_rules.KNOWN.items():
        order = list(section_rules.MODELS[name].model_fields)
        names = [f for f in sorted(known, key=order.index) if (name, f) not in _SITE_LEFT_OUT]
        names += [f for f in _SITE_EXTRA.get(name, ()) if f not in names]
        fields = {}
        for field in names:
            if field == GROUP_FIELD:
                fields[field] = "group"
            elif (name, field) in _SITE_LISTS:
                fields[field] = "list"
            elif (name, field) in _SITE_FLAGS:
                fields[field] = "bool"
            else:
                fields[field] = "text"
        sections[name] = Section("dict" if name in section_rules.DICT_SECTIONS else "list", fields)
    return sections


SITE: dict[str, Section] = _site()
SPECS = {"resume": RESUME, "site": SITE}

# A text given where an entry belongs becomes this field of an entry. Work entries have none:
# a lone text is not a company. Skills are different: a plain list of texts is one entry's items.
_MAIN_FIELD = {
    "education": "degree",
    "certifications": "name",
    "projects": "name",
    "publications": "title",
    "awards": "title",
    "languages": "language",
    "skills": "items",
}

_NOT_TEXT = re.compile("[\x00\ud800-\udfff]")  # NUL, and half an emoji (a lone surrogate): PostgreSQL refuses them
_YES = frozenset({"true", "yes", "1"}) | _PRESENT_WORDS
# Where a model puts a text it wrapped in an object: {"name": "Python"}, {"text": "Led the move"}.
_WRAPPED_IN = ("text", "name", "title", "value", "description", "label", "item", "skill", "bullet", "highlight")


def _spec(kind: str) -> dict[str, Section]:
    try:
        return SPECS[kind]
    except KeyError:
        raise ValueError(f"Unknown kind of content: {kind}") from None


# --- normalise: never refuses --------------------------------------------------------------


def _clean(text: str) -> str | None:
    """The text without NUL and half characters, exactly as it is otherwise; None when blank."""
    text = _NOT_TEXT.sub("", text)
    return text if text.strip() else None


def _scalar(value: object) -> str | None:
    """A text, a finite number as text, or the one text wrapped in an object; nothing else is a text."""
    if isinstance(value, dict):
        wrapped = (value.get(key) for key in _WRAPPED_IN)
        value = next((v for v in wrapped if isinstance(v, str) and _clean(v) is not None), None)
    if isinstance(value, str):
        return _clean(value)
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        try:
            return str(value)
        except ValueError:  # more digits than Python prints
            return None
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        return str(int(value)) if value.is_integer() else repr(value)
    return None


def _text(value: object) -> str | None:
    """A text where one belongs: a list of texts is joined with a space, a dict gives the text in it."""
    if isinstance(value, list):
        parts = [t for t in (_scalar(item) for item in value) if t is not None]
        return _clean(" ".join(parts)) if parts else None
    return _scalar(value)


def _lines(value: object) -> list[str]:
    """Lines of text where a list of texts belongs: one text is a list of one."""
    items = value if isinstance(value, list) else [value]
    return [t for t in (_scalar(item) for item in items) if t is not None]


def _flag(value: object) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return True if value.strip().casefold() in _YES else None
    if isinstance(value, (int, float)):
        return True if value == 1 else None
    return None


def _group(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    text = _clean(value)
    # Longer than the profile's own rule allows: a draft with it would be refused by `shape`.
    return text if text is not None and len(text) <= MAX_GROUP_LENGTH else None


def _entry(fields: dict, raw: dict) -> dict | None:
    """One entry of known fields; None when no text or list is left in it."""
    out: dict = {}
    for name, kind in fields.items():
        if name not in raw:
            continue
        value = raw[name]
        if kind == "text":
            kept = _text(value)
        elif kind == "list":
            kept = _lines(value) or None
        elif kind == "bool":
            kept = _flag(value)
        else:
            kept = _group(value)
        if kept is not None:
            out[name] = kept
    # A group or a yes alone says nothing to print: it is an empty entry.
    return out if any(fields[name] in ("text", "list") for name in out) else None


def _entries(name: str, fields: dict, raw: object) -> list[dict]:
    if name == "skills" and isinstance(raw, dict) and not any(field in raw for field in fields):
        # {"Languages": ["Python", "Go"]}: the category is the key.
        raw = [{"category": category, "items": items} for category, items in raw.items()]
    items = raw if isinstance(raw, list) else [raw]
    main = _MAIN_FIELD.get(name)
    found: list[dict] = []
    bundle: dict | None = None
    for item in items:
        if isinstance(item, dict):
            entry = _entry(fields, item)
            if entry is not None:
                found.append(entry)
            continue
        text = _scalar(item)
        if text is None or main is None:
            continue
        if fields[main] == "list":
            if bundle is None:
                bundle = {main: []}
                found.append(bundle)
            bundle[main].append(text)
        else:
            found.append({main: text})
    return found


def normalise(kind: str, content: object) -> dict:
    """Content a model returned, or that was stored long ago, made into content that fits.

    Never raises, for any JSON value, and gives the same when applied again. Unknown keys
    are left out; a number becomes text; a text where a list belongs becomes a list of one;
    what has no usable shape, and everything blank, is dropped. Texts are not trimmed.
    """
    spec = _spec(kind)
    if not isinstance(content, dict):
        return {}
    out: dict = {}
    for name, section in spec.items():
        if name not in content:
            continue
        raw = content[name]
        if section.kind == "text":
            kept = _text(raw)
        elif section.kind == "dict":
            kept = _entry(section.fields, raw) if isinstance(raw, dict) else None
        else:
            kept = _entries(name, section.fields, raw) or None
        if kept is not None:
            out[name] = kept
    return out


def _says_something(value: object) -> bool:
    """Whether there is a text or a number anywhere in it (without recursion: it may be very deep)."""
    waiting = [value]
    while waiting:
        item = waiting.pop()
        if isinstance(item, dict):
            waiting.extend(item.values())
        elif isinstance(item, list):
            waiting.extend(item)
        elif _scalar(item) is not None:
            return True
    return False


def lost_sections(kind: str, raw: object, normalised: dict) -> list[str]:
    """The sections that said something in `raw` and of which nothing is left: a shape nobody knows."""
    if not isinstance(raw, dict):
        return []
    return [name for name in _spec(kind) if name not in normalised and _says_something(raw.get(name))]


# --- shape: a draft, strict and lossless ---------------------------------------------------


class _Problems:
    def __init__(self) -> None:
        self.found: list[dict] = []

    def add(self, loc: list, msg: str) -> None:
        if len(self.found) < MAX_PROBLEMS:
            self.found.append({"loc": loc, "msg": msg})


def _shaped_text(value: object, loc: list, problems: _Problems) -> str | None:
    if not isinstance(value, str):
        problems.add(loc, MSG_TEXT)
        return None
    if _NOT_TEXT.search(value):
        problems.add(loc, MSG_CHARACTER)
        return None
    return value


def _shaped_entry(fields: dict, raw: object, loc: list, problems: _Problems) -> dict:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        problems.add(loc, MSG_ENTRY)
        return {}
    out: dict = {}
    for name, kind in fields.items():
        value = raw.get(name)
        if value is None:
            continue
        place = [*loc, name]
        if kind == "text":
            kept = _shaped_text(value, place, problems)
        elif kind == "group":
            kept = _shaped_text(value, place, problems)
            if kept is not None and len(kept) > MAX_GROUP_LENGTH:
                problems.add(place, MSG_TOO_LONG_GROUP)
                kept = None
        elif kind == "bool":
            kept = value if isinstance(value, bool) else None
            if kept is None:
                problems.add(place, MSG_YES_NO)
        elif not isinstance(value, list):
            problems.add(place, MSG_LIST)
            kept = None
        else:
            # A null line is an empty line: the others keep their places.
            kept = [
                "" if line is None else _shaped_text(line, [*place, i], problems) or ""
                for i, line in enumerate(value)
            ]
        if kept is not None:
            out[name] = kept
    return out


def shape(kind: str, content: object) -> dict:
    """A draft with only the known keys. Empty texts, lines and entries stay, so indexes do not move.

    Raises ContentRefused for what is of the wrong type, holds NUL or half a character, a
    group over 64 characters, or is more than 300,000 bytes. Null is missing; unknown keys
    are left out without a word.
    """
    spec = _spec(kind)
    if not isinstance(content, dict):
        raise ContentRefused([{"loc": [], "msg": MSG_OBJECT}])
    problems = _Problems()
    out: dict = {}
    for name, section in spec.items():
        raw = content.get(name)
        if raw is None:
            continue
        if section.kind == "text":
            kept = _shaped_text(raw, [name], problems)
        elif section.kind == "dict":
            kept = _shaped_entry(section.fields, raw, [name], problems) if isinstance(raw, dict) else None
            if kept is None:
                problems.add([name], MSG_ENTRY)
        elif not isinstance(raw, list):
            kept = None
            problems.add([name], MSG_LIST)
        else:
            kept = [_shaped_entry(section.fields, entry, [name, i], problems) for i, entry in enumerate(raw)]
        if kept is not None:
            out[name] = kept
    if problems.found:
        raise ContentRefused(problems.found)
    # Measured on what is kept: unknown keys are not stored, and nothing deep is left in it.
    if len(json.dumps(out, ensure_ascii=False).encode("utf-8")) > MAX_BYTES:
        raise ContentRefused([{"loc": [], "msg": MSG_TOO_BIG}])
    return out


# --- check: what a person saves ------------------------------------------------------------


def _trimmed_entry(fields: dict, entry: dict) -> dict | None:
    out: dict = {}
    for name, value in entry.items():
        kind = fields[name]
        if kind in ("text", "group"):
            value = value.strip()
            if not value:
                continue
        elif kind == "list":
            value = [line.strip() for line in value if line.strip()]
            if not value:
                continue
        out[name] = value
    return out if any(fields[name] in ("text", "list") for name in out) else None


def tidied(kind: str, content: dict) -> dict:
    """`content` (already in shape: from `shape` or `normalise`) trimmed as a save trims it. Never raises.

    Blank texts and lines, empty entries and empty sections go. Used on both sides of the
    comparison a save makes with what is stored, so that blanks at the ends are no change.
    """
    return tidied_with_origins(kind, content)[0]


def tidied_with_origins(kind: str, content: dict) -> tuple[dict, dict[str, list[int]]]:
    """`tidied`, and for each list section which entry of `content` each kept entry was.

    A problem found in the tidied text names the entry's place there; the person's draft may
    hold empty entries that tidying drops, and means its own indexes.
    """
    spec = _spec(kind)
    out: dict = {}
    origins: dict[str, list[int]] = {}
    for name, section in spec.items():
        raw = content.get(name)
        if raw is None:
            continue
        if section.kind == "text":
            kept = raw.strip() or None
        elif section.kind == "dict":
            kept = _trimmed_entry(section.fields, raw)
        else:
            trimmed = [(i, _trimmed_entry(section.fields, entry)) for i, entry in enumerate(raw)]
            trimmed = [(i, e) for i, e in trimmed if e is not None]
            if name == "experience":
                stay = _kept_positions([e for _, e in trimmed])
                trimmed = [trimmed[j] for j in stay]
            kept = [e for _, e in trimmed] or None
            if kept is not None:
                origins[name] = [i for i, _ in trimmed]
        if kept is not None:
            out[name] = kept
    return out, origins


_NO_OWN_TEXT = frozenset({"company", GROUP_FIELD, "current"})


def _without_empty_positions(entries: list[dict]) -> list[dict]:
    """A position that says nothing of its own goes: "add at this company" left unfilled.

    Only `company`, `employer_group` and `current` in it, and another entry of its group that
    stays has the same company name, so no name that is printed is lost. When all of them are
    like that, the first stays. One alone in its group, or with none, stays.
    """
    return [entries[i] for i in _kept_positions(entries)]


def _kept_positions(entries: list[dict]) -> list[int]:
    """The places in `entries` of the positions `_without_empty_positions` keeps."""

    def said(entry: dict) -> tuple:
        return entry.get(GROUP_FIELD), normalise_company(entry.get("company"))

    empty = [bool(entry.get(GROUP_FIELD)) and set(entry) <= _NO_OWN_TEXT for entry in entries]
    return [
        i
        for i, entry in enumerate(entries)
        if not empty[i]
        or not any(
            j != i and said(other) == said(entry) and (not empty[j] or j < i) for j, other in enumerate(entries)
        )
    ]


def check(kind: str, content: object) -> dict:
    """What `shape` keeps, trimmed: blank texts and lines, empty entries and empty sections go.

    A resume cannot be saved without a name in `basics`. Dates are text and are not checked.
    Raises ContentRefused.
    """
    out = tidied(kind, shape(kind, content))
    if kind == "resume" and not out.get("basics", {}).get("name"):
        raise ContentRefused([{"loc": ["basics", "name"], "msg": MSG_NAME}])
    return out


def check_site(stored: dict, draft: dict, printed: dict | None = None) -> dict:
    """What a person saves of a site: `draft` (in shape) trimmed and checked against the `stored` text.

    A section that is what is stored (trimmed) is taken as it is. Another goes through
    `section_rules.prepare`, which refuses what is new and wrong and never what the stored
    section already has; its problems name the places of `draft`. The result is made of the
    draft's own entries, not by `section_rules.compose`, which does not know a position's
    `location` or a project's `url` and would drop them when an entry is added or removed in the
    same save. Field by field: a text the stored section has in that field stays as typed, another
    is cleaned (an address is completed with https://), a field `section_rules` does not know
    stays as typed, and `employer_group` is the draft's. The same draft sent twice gives the
    same text. `printed` (`site_printed.printed`) says what the page shows: "The end is before the
    start." is not said where the page prints no start date, since nobody could see what is wrong.
    Raises ContentRefused.
    """
    old = tidied("site", stored)
    new, origins = tidied_with_origins("site", draft)
    problems: list[dict] = []
    out: dict = {}
    for name, section in SITE.items():
        mine = new.get(name)
        if mine is None and not (name == "basics" and "basics" in old):
            continue
        if mine == old.get(name):
            if mine is not None:
                out[name] = mine
            continue
        if mine is None:
            # Taking the whole of basics away: the name is the one thing a site cannot be without.
            mine = {}
        order = printed is None or "start_date" in printed.get(name, ())
        prepared, found = _prepare_section(name, old.get(name), mine, order)
        for problem in found:
            loc = list(problem["loc"])
            if section.kind == "list" and loc and isinstance(loc[0], int):
                loc[0] = origins[name][loc[0]]
            problems.append({"loc": [name, *loc], "msg": problem["msg"]})
        if prepared is None:
            continue
        if section.kind == "dict":
            built = _built_entry(name, mine, prepared.cleaned, _stored_values(name, [old.get(name) or {}]))
            if built:
                out[name] = built
        else:
            known = _stored_values(name, old.get(name) or [])
            out[name] = [_built_entry(name, e, prepared.cleaned[i], known) for i, e in enumerate(mine)]
    if problems:
        raise ContentRefused(problems[:MAX_PROBLEMS])
    return out


def _prepare_section(name: str, base: object, value: object, order: bool):
    """`section_rules.prepare`: the prepared section (None when refused) and the problems it found."""
    try:
        return section_rules.prepare(name, base, value, order), []
    except section_rules.SectionRefused as refused:
        found = refused.problems
    if any(p["loc"] and p["loc"][0] == "base" for p in found):
        # The stored section cannot be read as a section (it never is, after `normalise`): all of it counts as new.
        return _prepare_section(name, None, value, order)
    return None, found


def _stored_values(name: str, stored: object) -> dict[str, set]:
    entries = [stored] if isinstance(stored, dict) else list(stored)
    return section_rules._known_values(name, entries)


def _built_entry(name: str, typed: dict, cleaned: dict, known: dict[str, set]) -> dict:
    """One entry as the draft has it, with the cleaned form only of a text the stored section does not have."""
    out: dict = {}
    for field, value in typed.items():
        if field in section_rules.KNOWN[name] and field != GROUP_FIELD and isinstance(value, str):
            if value not in known.get(field, ()):
                value = cleaned.get(field, value)
        out[field] = value
    return out
