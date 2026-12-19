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
from app.services.site_printed import PRINTED, printed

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
