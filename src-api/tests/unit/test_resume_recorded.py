"""One position per company renders as it did before positions were grouped.

The files in recorded_resumes/ were taken from render_resume_html before the change.
Every position is dated: one ended, one still running (end_date null).
"""
from pathlib import Path

import pytest

from app.services.resume_generator import VALID_THEMES, render_resume_html

RECORDED = Path(__file__).parent / "recorded_resumes"

BASICS = {
    "name": "Jordan Example",
    "title": "Platform Engineer",
    "email": "jordan@example.com",
    "phone": "+1 555 0100",
    "location": "Springfield",
    "linkedin": "linkedin.example.com/in/jordan",
    "website": "jordan.example.com",
}

CONTENT = {
    "summary": "Builds dependable internal platforms for small teams.",
    "experience": [
        {
            "company": "Northwind Works",
            "title": "Lead Engineer",
            "start_date": "2021-03",
            "end_date": None,
            "bullets": ["Led the move to a shared build system.", "Cut deploy time from 40 to 9 minutes."],
        },
        {
            "company": "Harbor Light Labs",
            "title": "Software Engineer",
            "start_date": "2017-06",
            "end_date": "2021-02",
            "bullets": ["Built the billing service."],
        },
    ],
    "skills": [{"category": "Languages", "items": ["Python", "Go"]}],
    "education": [{"institution": "Lakeside University", "degree": "BSc", "end_date": "2015"}],
    "certifications": [{"name": "Cloud Practitioner", "issuer": "Example Cloud", "date": "2020"}],
    "projects": [{"name": "Tidepool", "description": "A small queue.", "technologies": ["Go"]}],
    "publications": [{"title": "Small queues", "venue": "Example Journal", "date": "2019"}],
    "awards": [{"title": "Engineering Award", "issuer": "Northwind Works", "date": "2022"}],
    "languages": [{"language": "English", "proficiency": "Native"}],
}


@pytest.mark.parametrize("theme", VALID_THEMES)
def test_one_position_per_company_renders_as_recorded(theme):
    html = render_resume_html(CONTENT, BASICS, theme)
    path = RECORDED / f"{theme}.html"
    if not path.exists():
        path.write_text(html)
        pytest.fail(f"{path.name} was missing and has been recorded; run again")
    assert html == path.read_text()
