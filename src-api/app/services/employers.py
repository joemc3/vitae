"""Which work entries are one employer, and in what order they are shown.

The profile keeps work entries as a flat list. Grouping is worked out here, in one place,
so the Profile page, the generated sites and the resumes cannot disagree. Everything here
tolerates what a model may hand back (an entry that is not a dict, a company that is not a
string, an experience that is not a list): such input is never an error, it is just not
grouped.
"""
import copy
import re
import unicodedata

# Dropped from the end of a company name, repeatedly. The rule leans to keeping companies
# apart: a wrong split looks like a profile without grouping, a wrong merge says something
# false about a person.
LEGAL_FORMS = frozenset(
    "inc incorporated llc llp lp pllc ltd limited corp corporation co company plc gmbh pty".split()
)

GROUP_FIELD = "employer_group"
MAX_GROUP_LENGTH = 64

_MONTHS = {
    name: number
    for number, names in enumerate(
        [
            ("jan", "january"),
            ("feb", "february"),
            ("mar", "march"),
            ("apr", "april"),
            ("may",),
            ("jun", "june"),
            ("jul", "july"),
            ("aug", "august"),
            ("sep", "sept", "september"),
            ("oct", "october"),
            ("nov", "november"),
            ("dec", "december"),
        ],
        start=1,
    )
    for name in names
}
_PRESENT_WORDS = frozenset({"present", "current", "now", "ongoing", "today", "to date"})


_KEPT_SYMBOLS = "+#"  # part of a word: "C", "C++" and "C#", "Disney" and "Disney+" differ
_ACCENTED_SCRIPTS = ("LATIN", "GREEK", "CYRILLIC")


def _fold(text: str) -> str:
    """Case, accents and Unicode variants made equal.

    A combining mark is dropped only after a Latin, Greek or Cyrillic letter (an accent).
    After any other letter it is part of the word (a voicing mark, a vowel sign) and stays.
    The result is composed again, so composed and decomposed spellings are equal.
    """
    out: list[str] = []
    accented_base = False
    for c in unicodedata.normalize("NFKD", text):
        if unicodedata.category(c).startswith("M"):
            if not accented_base:
                out.append(c)
            continue
        accented_base = unicodedata.name(c, "").startswith(_ACCENTED_SCRIPTS)
        out.append(c)
    return unicodedata.normalize("NFC", "".join(out).casefold())


def _words(text: str) -> str:
    """Everything that is not a letter, digit, mark, `+`, `#` or space made a space.

    Not the regex `\\w`: that does not match combining marks.
    """
    return "".join(
        c
        if c.isalnum() or c.isspace() or c in _KEPT_SYMBOLS or unicodedata.category(c).startswith("M")
        else " "
        for c in text
    )


def normalise_company(name: object) -> str:
    """The key two names are compared by; empty when there is no name."""
    if not isinstance(name, str):
        return ""
    text = _fold(name).replace("&", " and ")
    text = re.sub(r"[.'\u2019\u2018`]", "", text)
    words = _words(text).split()
    if len(words) > 1 and words[0] == "the":
        words = words[1:]
    while len(words) > 1 and words[-1] in LEGAL_FORMS:
        words.pop()
    return " ".join(words)


# Names that say nothing about who the employer is: two of them are not one company.
# Compared after normalising; such an entry is grouped only by hand.
PLACEHOLDERS = frozenset(
    normalise_company(name)
    for name in (
        "Confidential", "Undisclosed", "Unknown", "Various", "None", "N/A", "NA", "TBD",
        "Not specified", "Not disclosed",
    )
)


def normalise_text(text: object) -> str:
    """A title or the like, for matching only."""
    if not isinstance(text, str):
        return ""
    return " ".join(_words(_fold(text)).split())


def parse_date(text: object) -> tuple[int, int | None] | None:
    """(year, month or None) for "2015", "2015-03", "03/2015", "March 2015" and the like."""
    if not isinstance(text, str):
        return None
    value = text.strip().casefold().rstrip(".")
    if not value:
        return None
    year_first = re.fullmatch(r"(\d{4})(?:[-/.](\d{1,2})(?:[-/.]\d{1,2})?)?", value)
    month_first = re.fullmatch(r"(\d{1,2})[-/.](\d{4})", value)
    named = re.fullmatch(r"([a-z]+)\.?(?:\s+(?:\d{1,2},?\s+)?|-)(\d{4})", value) or re.fullmatch(
        r"\d{1,2}\.?\s+([a-z]+)\.?\s+(\d{4})", value
    )
    if year_first:
        year, month = int(year_first.group(1)), year_first.group(2)
        month = int(month) if month else None
    elif month_first:
        month, year = int(month_first.group(1)), int(month_first.group(2))
    elif named and named.group(1) in _MONTHS:
        month, year = _MONTHS[named.group(1)], int(named.group(2))
    else:
        return None
    if not 1900 <= year <= 2200:
        return None
    if month is not None and not 1 <= month <= 12:
        return None
    return year, month


def _entry_group(entry: dict) -> str:
    value = entry.get(GROUP_FIELD)
    return value.strip() if isinstance(value, str) else ""


def _is_current(entry: dict) -> bool:
    if entry.get("current") is True:
        return True
    end = entry.get("end_date")
    if isinstance(end, str) and end.strip().casefold() in _PRESENT_WORDS:
        return True
    # Printed as "Present" by the resume and the site when there is a start and no end.
    no_end = end is None or (isinstance(end, str) and not end.strip())
    return no_end and parse_date(entry.get("start_date")) is not None


def _date_key(date: tuple[int, int | None] | None, end: bool) -> int | None:
    if date is None:
        return None
    year, month = date
    return year * 12 + ((month or (12 if end else 1)) - 1)


def _position_key(entry: object) -> tuple[int, int, int]:
    """Sorts a company's positions: current, then ended, then undated. Newest first."""
    if not isinstance(entry, dict):
        return (2, 0, 0)
    start = _date_key(parse_date(entry.get("start_date")), end=False)
    if _is_current(entry):
        return (0, -(start if start is not None else -10**9), 0)
    end = _date_key(parse_date(entry.get("end_date")), end=True)
    if end is None:
        return (2, 0, 0)
    return (1, -end, -(start if start is not None else -10**9))


def group_indexes(experience: object) -> list[list[int]]:
    """Positions grouped by employer, as indexes into the list.

    Companies stand where their first position stands. Inside a company: current first,
    then by end date, then by start date, newest first; a position whose dates cannot be
    read comes last, in stored order. Every index appears exactly once.

    An entry with employer_group is grouped by that value alone; one without it by its
    normalised company name among the others without it. An entry with no company, or a placeholder
    one ("Confidential"), and no group is alone.
    """
    if not isinstance(experience, list):
        return []
    keys: dict[tuple, list[int]] = {}
    for index, entry in enumerate(experience):
        key: tuple = ("alone", index)
        if isinstance(entry, dict):
            group = _entry_group(entry)
            name = normalise_company(entry.get("company"))
            if group:
                key = ("group", group)
            elif name and name not in PLACEHOLDERS:
                key = ("name", name)
        keys.setdefault(key, []).append(index)
    # sorted() is stable: equal keys keep their stored order.
    return [sorted(indexes, key=lambda i: _position_key(experience[i])) for indexes in keys.values()]


def heading(experience: list, indexes: list[int]) -> str:
    """The company's name: the one on the first position shown that has a name (the newest)."""
    for i in indexes:
        entry = experience[i]
        if isinstance(entry, dict) and isinstance(entry.get("company"), str) and entry["company"].strip():
            return entry["company"].strip()
    return ""


def shows_own_company(entry: object, group_heading: str) -> bool:
    """A position stored under a really different name than its heading says so itself."""
    if not isinstance(entry, dict):
        return False
    name = normalise_company(entry.get("company"))
    return bool(name) and name != normalise_company(group_heading)


def blank_company(entry: object) -> bool:
    """A position whose company is there and says nothing (a new position, or one emptied)."""
    return isinstance(entry, dict) and isinstance(entry.get("company"), str) and not entry["company"].strip()


def layout(entries: object, marks: bool = False) -> list[dict]:
    """How the work entries stand as employers, for the resume and for a site's page.

    One dict per employer in the order to show, entries that are not dicts left out. The
    resume and the site's transform both draw from this, so that what is the heading, which
    positions print a company name of their own and which were emptied is decided once:

    - `order`: the stored indexes of its positions as they are shown; `indexes`: the same, ascending.
    - `company`: the heading; `named`: the position that carries it (its own `company` text).
    - `show[i]`: the position prints its company name itself (a really different name).
    - `shares`: other positions holding the same name without printing it. Typing in the
      heading renames these too: they would otherwise stand under the new heading with the
      old name stored.
    - With `marks` only: `empty[i]`, a position emptied of its company under a heading that
      has a name, which gets an empty place of its own; and, for a heading with no name over
      several positions some of which were emptied, `empty_heading` (the one that carries the
      empty place) and `empty_shares` (the others, written by the same typing).
    """
    groups = []
    for order in group_indexes(entries):
        if not isinstance(entries[order[0]], dict):
            continue  # not an entry: always alone
        company = heading(entries, order)
        show = {i: shows_own_company(entries[i], company) for i in order}
        empty = {i: bool(marks and company and blank_company(entries[i])) for i in order}
        named = next(
            (
                i
                for i in order
                if isinstance(entries[i].get("company"), str) and entries[i]["company"].strip()
            ),
            None,
        )
        shares = [
            i
            for i in order
            if i != named and not show[i] and isinstance(entries[i].get("company"), str) and entries[i]["company"].strip()
        ]
        empty_heading, empty_shares = None, []
        if marks and not company and len(order) > 1:
            blank = [i for i in order if blank_company(entries[i])]
            if blank:
                empty_heading, empty_shares = blank[0], blank[1:]
        groups.append(
            {
                "order": order,
                "indexes": sorted(order),
                "company": company,
                "named": named,
                "show": show,
                "empty": empty,
                "shares": shares,
                "empty_heading": empty_heading,
                "empty_shares": empty_shares,
            }
        )
    return groups


def strip_groups(profile: object) -> object:
    """A copy of the profile without employer_group: for what goes to a model or a file."""
    if not isinstance(profile, dict):
        return profile
    stripped = copy.deepcopy(profile)
    experience = stripped.get("experience")
    if isinstance(experience, list):
        for entry in experience:
            if isinstance(entry, dict):
                entry.pop(GROUP_FIELD, None)
    return stripped


def _match_keys(entry: dict) -> list[tuple]:
    """From the strictest match to the loosest: company+title+start, company+title, company+start, company."""
    company = normalise_company(entry.get("company"))
    title = normalise_text(entry.get("title"))
    start = parse_date(entry.get("start_date")) or normalise_text(entry.get("start_date"))
    keys = [("cts", company, title, start), ("ct", company, title)]
    if company in PLACEHOLDERS:
        # Many different employers hide behind such a name: only the title and date tell them apart.
        return keys
    return keys + [("cs", company, start), ("c", company)]


def with_groups_from(returned: object, original: object) -> object:
    """Entries a model returned, given back the grouping of the original profile.

    Each returned entry is matched to an original one by company, then title and start
    date; it takes the place of that original in the original's grouping. An entry that
    matches nothing is left to the automatic rule. Returns a copy; input that is not a
    list of entries is returned as it is.
    """
    if not isinstance(returned, list) or not isinstance(original, list):
        return returned
    token: dict[int, str] = {}
    for number, indexes in enumerate(group_indexes(original)):
        for i in indexes:
            token[i] = f"original-{number}"

    index: dict[tuple, list[int]] = {}
    for i, entry in enumerate(original):
        if isinstance(entry, dict) and normalise_company(entry.get("company")):
            for key in _match_keys(entry):
                if key[1]:
                    index.setdefault(key, []).append(i)

    used: set[int] = set()
    result = []
    for entry in returned:
        if not isinstance(entry, dict):
            result.append(entry)
            continue
        entry = {k: v for k, v in entry.items() if k != GROUP_FIELD}
        if normalise_company(entry.get("company")):
            for key in _match_keys(entry):
                candidates = index.get(key)
                if candidates:
                    chosen = next((c for c in candidates if c not in used), candidates[0])
                    used.add(chosen)
                    entry[GROUP_FIELD] = token[chosen]
                    break
        result.append(entry)
    return result


def _same_position(entry: dict, original: object) -> bool:
    """The same title and the same start date, both present on both sides: a company renamed.

    Read as `_match_keys` reads them. One shared word of the company's name, or the title
    alone, is not enough: a different job at that place would take over the grouping.
    """
    if not isinstance(original, dict):
        return False
    title = normalise_text(entry.get("title"))
    start = parse_date(entry.get("start_date")) or normalise_text(entry.get("start_date"))
    if not title or not start:
        return False
    return title == normalise_text(original.get("title")) and start == (
        parse_date(original.get("start_date")) or normalise_text(original.get("start_date"))
    )


def stored_groups_from(returned: object, original: object) -> object:
    """Entries a model returned, given back only the grouping that was stored on the original.

    Matched like `with_groups_from` (company, then title and start date), each original used
    once. An entry that matches nothing takes the group of the original at its own place when
    both lists have the same length, that original was matched by nothing either, and the two
    have the same title and start date (a company renamed; a different position put in its
    place stands alone). A value is only ever copied from the original: never made up here, never taken
    from the model. An original with no group gives none, unlike `with_groups_from`, which
    writes one on every entry for a page or a file. Returns a copy; input that is not a list
    of entries is returned as it is.
    """
    if not isinstance(returned, list):
        return returned
    if not isinstance(original, list):
        # Nothing was stored: no grouping to give back, and none the model wrote.
        original = []

    index: dict[tuple, list[int]] = {}
    for i, entry in enumerate(original):
        if isinstance(entry, dict) and normalise_company(entry.get("company")):
            for key in _match_keys(entry):
                if key[1]:
                    index.setdefault(key, []).append(i)

    entries = [
        {k: v for k, v in entry.items() if k != GROUP_FIELD} if isinstance(entry, dict) else entry
        for entry in returned
    ]
    matched: dict[int, int] = {}
    used: set[int] = set()
    # In passes over all entries, the strictest key first: a new position put first at a
    # company must not take the original that an exact match further down needs.
    for level in range(4):
        for position, entry in enumerate(entries):
            if position in matched or not isinstance(entry, dict) or not normalise_company(entry.get("company")):
                continue
            keys = _match_keys(entry)
            if level >= len(keys):
                continue
            chosen = next((c for c in index.get(keys[level], ()) if c not in used), None)
            if chosen is not None:
                used.add(chosen)
                matched[position] = chosen
    if len(entries) == len(original):
        for position, entry in enumerate(entries):
            if (
                position not in matched
                and position not in used
                and isinstance(entry, dict)
                and _same_position(entry, original[position])
            ):
                matched[position] = position
                used.add(position)

    for position, source in matched.items():
        stored = original[source]
        if isinstance(stored, dict) and GROUP_FIELD in stored:
            entries[position][GROUP_FIELD] = copy.deepcopy(stored[GROUP_FIELD])

    # A position at a company whose stored positions all carry one and the same group joins
    # that group, as "Add a position" on a company does in the app.
    for position, entry in enumerate(entries):
        if position in matched or not isinstance(entry, dict):
            continue
        company = normalise_company(entry.get("company"))
        if not company or company in PLACEHOLDERS:
            continue
        groups = {
            o.get(GROUP_FIELD) if isinstance(o.get(GROUP_FIELD), str) else None
            for o in original
            if isinstance(o, dict) and normalise_company(o.get("company")) == company
        }
        if len(groups) == 1 and None not in groups and "" not in groups:
            entry[GROUP_FIELD] = next(iter(groups))
    return entries
