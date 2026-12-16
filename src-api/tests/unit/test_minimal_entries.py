"""Entries saved with only what is needed give the generator data its ten pages can show.

The forms let a person save a skill list without a category, an education with only an
institution, work with only a company or only a title. The generator renders the same
data (src-generator/__tests__/themes/minimal.test.tsx reads minimal-data.json), so the two
cannot drift apart. Invented data only.
"""
import json
from pathlib import Path

import pytest

from app.services.profile_transform import transform_profile_for_generator
from app.services.resume_generator import VALID_THEMES, render_resume_html

ROOT = Path(__file__).resolve().parents[3]

MINIMAL_PROFILE = {
    "basics": {"name": "Alex Sample"},
    "skills": [{"items": ["Go"]}, {"category": "Tools", "items": ["Make"]}],
    "experience": [
        {"company": "OnlyCo"},
        {"title": "Only Title"},
        {"company": "Dated Co", "title": "Engineer", "start_date": "2020"},
        {"title": "Consultant", "employer_group": "g1"},
        {"title": "Advisor", "employer_group": "g1"},
    ],
    "education": [
        {"institution": "Only Uni"},
        {"degree": "Only Degree"},
        {"degree": "BSc", "field": "Maths"},
        {"field": "Physics"},
    ],
    "certifications": [{"name": "Cert only"}],
    "projects": [{"name": "Proj only"}, {"name": "Proj role", "role": "Author"}],
    "publications": [
        {"title": "Pub only"},
        {"title": "Pub url", "url": "https://example.com/p"},
        {"title": "Pub dated", "date": "2020"},
    ],
    "awards": [{"title": "Award only"}, {"title": "Award dated", "date": "2020"}],
    "volunteer": [{"organization": "Org only"}, {"role": "Role only"}],
    "languages": [{"language": "French"}],
}


def test_the_generators_fixture_is_what_the_transform_makes_of_minimal_entries():
    fixture = json.loads((ROOT / "src-generator/__tests__/themes/minimal-data.json").read_text())
    assert transform_profile_for_generator(MINIMAL_PROFILE, "coral", "portfolio") == fixture


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_a_resume_of_minimal_entries_has_no_empty_heading_or_stray_separator(theme):
    content = {
        "experience": [
            {"company": "OnlyCo", "bullets": ["Did a thing."]},
            {"title": "Only Title"},
            {"title": "Consultant", "employer_group": "g1"},
            {"title": "Advisor", "employer_group": "g1"},
        ],
        "skills": [{"items": ["Go", "Make"]}],
        "education": [{"institution": "Only Uni"}, {"degree": "Only Degree"}],
        "certifications": [{"name": "Cert only"}],
        "projects": [{"name": "Proj only"}],
        "publications": [{"title": "Pub only"}],
        "awards": [{"title": "Award only"}],
        "languages": [{"language": "French"}],
    }
    profile_experience = [
        {"title": "Consultant", "employer_group": "g1"},
        {"title": "Advisor", "employer_group": "g1"},
    ]
    html = render_resume_html(content, {"name": "Alex Sample"}, theme, profile_experience)
    body = html[html.index("<body>"):]
    assert "None" not in body and "undefined" not in body
    for marker in ('class="employer-name"></div>', 'class="entry-title"></span>', 'class="label">:'):
        assert marker not in body.replace("\n", "").replace("  ", "")
    assert "> — " not in body.replace('<span class="entry-subtitle"> — ', "")  # a dash only after a title
    assert 'class="entry-subtitle"> — OnlyCo' not in body
    assert "Consultant" in body and "Advisor" in body
    assert 'class="employer-name"' not in body  # the group has no company, so no heading
    assert 'class="label"' not in body  # the skill list has no category
    assert '<span class="entry-title">OnlyCo</span>' in body
    assert '<span class="entry-title">Only Uni</span>' in body
