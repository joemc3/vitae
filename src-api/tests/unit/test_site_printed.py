"""The table of what a theme prints is what the ten pages really print.

The pages are drawn by the generator's own renderer (`npm run build:view` in src-generator makes
it), from a profile with every field of every section, and each mark on the page is read back.
Invented data only.
"""
import json
import os
import re
import subprocess
from pathlib import Path

import pytest

from app.services.profile_transform import transform_profile_for_generator
from app.services.content_rules import SITE
from app.services.site_printed import PRINTED, not_shown, printed, unmarked

from .test_marked_data import MARKED_PROFILE, PIXEL

ROOT = Path(__file__).resolve().parents[3]
DIST = Path(os.environ.get("SITE_VIEW_DIR") or ROOT / "src-generator/edit-view/dist")
KINDS = ("portfolio", "targeted")


def _renderer() -> Path:
    render = DIST / "render.mjs"
    # No skip: a table nobody checks is a table that drifts. The sentence says what to do.
    assert render.is_file() and (DIST / "site.css").is_file(), (
        f"The page renderer is not built ({DIST}). Run `npm run build:view` in src-generator "
        "(make check does it before these tests)."
    )
    return render


def _draw(theme: str, kind: str) -> str:
    data = transform_profile_for_generator(
        MARKED_PROFILE,
        theme,
        kind,
        job_posting={"company": "Cairn & Compass", "title": "Head of Maps", "description": "Lead our maps."},
        has_resume=True,
        photo=PIXEL,
        paths=True,
    )
    run = subprocess.run(
        ["node", str(_renderer())],
        input=json.dumps({"data": data, "policy": "default-src 'none'"}),
        capture_output=True,
        text=True,
        timeout=20,
    )
    assert run.returncode == 0, run.stderr
    return run.stdout


def _read_back(html: str) -> dict[str, tuple[str, ...]]:
    """Section -> fields, in the order of the table, from the marks of the page."""
    found: dict[str, set[str]] = {}
    for path in re.findall(r'data-edit="([^"]+)"', html):
        parts = path.split(".")
        found.setdefault(parts[0], set()).add(parts[1] if parts[0] == "basics" else parts[2])
    return found


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("theme", sorted(PRINTED))
def test_the_table_is_what_the_page_prints(theme, kind):
    html = _draw(theme, kind)
    table = printed(theme, kind)
    assert {section: set(fields) for section, fields in table.items()} == _read_back(html)
    # Each section but basics is a section of the page, and none is there that the table lacks.
    sections = set(re.findall(r'data-item="([a-z]+)"', html))
    assert sections == set(table) - {"basics"}


def test_an_unknown_theme_has_onyxs_page():
    assert printed("Nonsense", "targeted") == PRINTED["onyx"]["targeted"]
    assert printed("CORAL", "portfolio") == PRINTED["coral"]["portfolio"]


def test_a_missing_renderer_fails_and_says_how_to_build_it(monkeypatch, tmp_path):
    monkeypatch.setitem(globals(), "DIST", tmp_path)
    with pytest.raises(AssertionError, match="npm run build:view"):
        _renderer()


_DATES = ("start_date", "end_date", "date", "date_obtained", "expiration")


def _marker(section: str, field: str) -> str:
    """What stands nowhere else: a word, and for a date a year of its own (the page takes dates apart)."""
    if field in _DATES:
        return str(1900 + 10 * list(SITE).index(section) + _DATES.index(field))
    return f"zq{section}{field}".replace("_", "")


def _profile_with_a_value_in_every_field() -> dict:
    """One entry per section, each field holding a text that stands nowhere else; an address
    field holds an address that has it in its path; a date holds a date (the page takes it apart)."""
    profile: dict = {}
    for name, section in SITE.items():
        entry: dict = {}
        for field, kind in section.fields.items():
            if field in ("employer_group", "current"):
                continue
            mark = _marker(name, field)
            if field in ("start_date", "end_date", "date", "date_obtained", "expiration"):
                entry[field] = _marker(name, field)
            elif field in ("url", "linkedin", "website"):
                entry[field] = f"https://{mark}.example.com/p"
            elif kind == "list":
                entry[field] = [mark]
            else:
                entry[field] = mark
        profile[name] = entry if name == "basics" else [entry]
    profile["basics"]["email"] = "zqbasicsemail@example.com"
    return profile


def _draw_profile(profile: dict, theme: str, kind: str) -> str:
    data = transform_profile_for_generator(
        profile, theme, kind, job_posting={"company": "Cairn & Compass", "title": "Head of Maps", "description": "x"},
        has_resume=False, photo=None, paths=True,
    )
    run = subprocess.run(
        ["node", str(_renderer())], input=json.dumps({"data": data, "policy": "default-src 'none'"}),
        capture_output=True, text=True, timeout=20,
    )
    assert run.returncode == 0, run.stderr
    return run.stdout


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("theme", sorted(PRINTED))
def test_what_is_printed_unmarked_or_not_shown_is_what_the_page_does(theme, kind):
    html = _draw_profile(_profile_with_a_value_in_every_field(), theme, kind)
    shown, loose, hidden = printed(theme, kind), unmarked(theme, kind), not_shown(theme, kind)
    wrong = []
    for name, section in SITE.items():
        for field in section.fields:
            if field in ("employer_group", "current"):
                continue
            there = _marker(name, field) in html or _marker(name, field) in html.replace("&#x27;", "'")
            is_shown = field in shown.get(name, ()) or field in loose.get(name, ())
            if there != is_shown:
                wrong.append((name, field, "on the page" if there else "not on the page"))
            # Each field is in exactly one of the three tables.
            places = [field in shown.get(name, ()), field in loose.get(name, ()), field in hidden.get(name, ())]
            assert sum(places) == 1, (name, field)
    assert not wrong, wrong


def test_not_shown_has_every_field_of_a_section_that_is_not_shown_at_all():
    assert set(not_shown("onyx", "targeted")["awards"]) == set(SITE["awards"].fields)
    assert "employer_group" not in not_shown("onyx", "targeted").get("experience", ())
    assert "current" not in not_shown("onyx", "targeted").get("experience", ())
    assert "publications" not in not_shown("jade", "targeted")
    assert not_shown("jade", "targeted")["education"] == ("start_date",)
    assert not_shown("coral", "portfolio") == {"basics": ("location",), "experience": ("description",)}
