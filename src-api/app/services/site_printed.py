"""What each theme's page prints, with and without a place to edit it.

The one place that says, for each theme and kind of page, which sections of a site's content
the page shows and which fields of each (the content's own names, as `section_rules` has
them). Three things are told apart:

- `printed`: shown, with a mark: it can be edited on the page and tinted when it changes.
- `unmarked`: shown, but without a mark (a position's location on a portfolio, the LinkedIn
  link, the addresses of projects and publications): the conversation may change it and names
  the new value, since the page cannot tint it.
- `not_shown`: everything else (a targeted page has no start date for an education entry, no
  awards, no volunteer work): never changed by an answer, which says so.

The conversation beside a site (`site_refiner`) tells the model from these what the page shows
and what it does not, and holds its answer to it. A test (test_site_printed.py) draws the ten
pages and keeps the tables true, so a change to a theme's page changes it here too.

The portfolio pages are the same in all five themes; the targeted pages differ by one
section (Jade prints publications) and one field (Jade prints an education entry's notes).
"""

from app.services.content_rules import SITE

BASICS = ("name", "title", "summary", "email", "phone", "website")

PORTFOLIO = {
    "basics": BASICS,
    "skills": ("category", "items"),
    "experience": ("title", "company", "start_date", "end_date", "highlights"),
    "projects": ("name", "description", "role", "technologies", "outcomes"),
    "education": ("institution", "degree", "field", "start_date", "end_date", "notes"),
    "certifications": ("name", "issuer", "date_obtained", "expiration", "credential_id"),
    "publications": ("title", "venue", "date"),
    "awards": ("title", "issuer", "date", "description"),
    "volunteer": ("organization", "role", "start_date", "end_date", "description"),
    "languages": ("language", "proficiency"),
}

TARGETED = {
    "basics": BASICS,
    "skills": ("category", "items"),
    "experience": ("title", "company", "start_date", "end_date", "highlights"),
    "projects": ("name", "description", "role", "technologies", "outcomes"),
    "education": ("institution", "degree", "field", "end_date"),
    "certifications": ("name", "issuer", "date_obtained", "expiration", "credential_id"),
    "languages": ("language", "proficiency"),
}

JADE_TARGETED = {
    **TARGETED,
    "education": ("institution", "degree", "field", "end_date", "notes"),
    "publications": ("title", "venue", "date"),
}

# Key: theme, then kind of page ("portfolio" or "targeted").
PRINTED = {
    "coral": {"portfolio": PORTFOLIO, "targeted": TARGETED},
    "jade": {"portfolio": PORTFOLIO, "targeted": JADE_TARGETED},
    "onyx": {"portfolio": PORTFOLIO, "targeted": TARGETED},
    "quartz": {"portfolio": PORTFOLIO, "targeted": TARGETED},
    "serene": {"portfolio": PORTFOLIO, "targeted": TARGETED},
}

# What a page prints without a mark: the same on every theme, by kind (Jade's targeted page also
# prints the address of a publication).
UNMARKED_PORTFOLIO = {
    "basics": ("linkedin",),
    "experience": ("location",),
    "projects": ("url",),
    "publications": ("url",),
}
UNMARKED_TARGETED = {
    "basics": ("linkedin",),
    "projects": ("url",),
}
UNMARKED = {
    "coral": {"portfolio": UNMARKED_PORTFOLIO, "targeted": UNMARKED_TARGETED},
    "jade": {"portfolio": UNMARKED_PORTFOLIO, "targeted": {**UNMARKED_TARGETED, "publications": ("url",)}},
    "onyx": {"portfolio": UNMARKED_PORTFOLIO, "targeted": UNMARKED_TARGETED},
    "quartz": {"portfolio": UNMARKED_PORTFOLIO, "targeted": UNMARKED_TARGETED},
    "serene": {"portfolio": UNMARKED_PORTFOLIO, "targeted": UNMARKED_TARGETED},
}

# Fields that are not text of the person's: the grouping of positions, and "Present".
_NOT_TEXT = frozenset({("experience", "employer_group"), ("experience", "current")})


def printed(theme: str, kind: str) -> dict[str, tuple[str, ...]]:
    """The sections and fields a page prints. A theme not known gets Onyx's page, as the generator does."""
    pages = PRINTED.get(theme.lower(), PRINTED["onyx"])
    return pages["targeted" if kind == "targeted" else "portfolio"]


def unmarked(theme: str, kind: str) -> dict[str, tuple[str, ...]]:
    """What a page prints without a place to edit it, by section."""
    pages = UNMARKED.get(theme.lower(), UNMARKED["onyx"])
    return pages["targeted" if kind == "targeted" else "portfolio"]


def not_shown(theme: str, kind: str) -> dict[str, tuple[str, ...]]:
    """Every section and field of a site's content that the page does not show at all.

    A section of which nothing is shown has all its fields here. `employer_group` and `current`
    are left out: they are how positions are grouped and whether "Present" is printed.
    """
    shown, loose = printed(theme, kind), unmarked(theme, kind)
    found: dict[str, tuple[str, ...]] = {}
    for name, section in SITE.items():
        fields = tuple(
            f
            for f in section.fields
            if (name, f) not in _NOT_TEXT and f not in shown.get(name, ()) and f not in loose.get(name, ())
        )
        if fields:
            found[name] = fields
    return found
