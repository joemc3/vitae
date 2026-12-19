"""What each theme's page prints that a person can edit on it.

The one place that says, for each theme and kind of page, which sections of a site's content
the page shows and which fields of each (the content's own names, as `section_rules` has
them). A field a page prints without a place to edit it (a position's location, a project's
link, the LinkedIn link) is not listed, nor a field the page leaves out: a targeted page has
no start date for an education entry, no awards, no volunteer work. The chat beside a site
will tell the model from this what can be seen, and a test (test_site_printed.py) draws the
ten pages and keeps the table true, so a change to a theme's page changes it here too.

The portfolio pages are the same in all five themes; the targeted pages differ by one
section (Jade prints publications) and one field (Jade prints an education entry's notes).
"""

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


def printed(theme: str, kind: str) -> dict[str, tuple[str, ...]]:
    """The sections and fields a page prints. A theme not known gets Onyx's page, as the generator does."""
    pages = PRINTED.get(theme.lower(), PRINTED["onyx"])
    return pages["targeted" if kind == "targeted" else "portfolio"]
