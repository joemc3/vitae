"""The data the editing view's pages are drawn from, with its marks.

src-generator/__tests__/themes/marked-data.json is what the transform gives, with `paths`, for the
invented person below; the generator's tests draw all ten pages from it, so the two cannot drift
apart. Every field of every section is there, two positions stand at one company, one position
carries a company name of its own under a heading grouped by hand, one was emptied of its company,
one is `current`, and one certification has an emptied issuer. Invented data only.
"""
import json
from pathlib import Path

from app.services.profile_transform import transform_profile_for_generator

ROOT = Path(__file__).resolve().parents[3]

MARKED_PROFILE = {
    "basics": {
        "name": "Ilse Fairweather",
        "title": "Staff Cartographer",
        "summary": "Draws maps people can find their way home by.",
        "email": "ilse@example.com",
        "phone": "+1 555 0142",
        "website": "https://ilse.example.com",
        "linkedin": "https://linkedin.example.com/in/ilse",
        "location": "Duskmoor",
    },
    "skills": [
        {"category": "Mapping", "items": ["Vector tiles", "Projections"]},
        {"category": "Tools", "items": ["PostGIS", "Make"]},
    ],
    "experience": [
        {
            "company": "Kestrel Mapworks",
            "title": "Lead Cartographer",
            "location": "Duskmoor",
            "start_date": "2021-03",
            "current": True,
            "highlights": ["Moved the atlas to vector tiles.", "Cut render time from 40 to 9 minutes."],
        },
        {
            "company": "Harrow & Finch Surveys",
            "title": "Surveyor",
            "start_date": "2016-06",
            "end_date": "2021-02",
            "highlights": ["Surveyed the northern coast."],
        },
        {
            "company": "Kestrel Mapworks Inc",
            "title": "Junior Cartographer",
            "start_date": "2013-09",
            "end_date": "2015-12",
            "highlights": ["Digitised the old paper atlas."],
        },
        {
            "company": "Lantern Atlas Co",
            "title": "Consultant",
            "start_date": "2012",
            "end_date": "2013",
            "employer_group": "lantern",
            "highlights": ["Reviewed the coastal series."],
        },
        {
            "company": "Lantern Atlas (Northern Office)",
            "title": "Advisor",
            "start_date": "2011",
            "end_date": "2012",
            "employer_group": "lantern",
            "highlights": ["Advised on place names."],
        },
        {
            "company": "",
            "title": "Mentor",
            "start_date": "2010",
            "end_date": "2011",
            "employer_group": "lantern",
            "highlights": ["Taught evening classes."],
        },
    ],
    "education": [
        {
            "institution": "University of Duskmoor",
            "degree": "BSc",
            "field": "Geography",
            "start_date": "2009-09",
            "end_date": "2013-06",
            "notes": "Graduated with honours.",
        },
        {"institution": "Fernhill Institute", "degree": "Diploma", "start_date": "2007", "end_date": "2009"},
    ],
    "projects": [
        {
            "name": "Tidepool Atlas",
            "description": "A tide atlas for small harbours.",
            "role": "Author",
            "technologies": ["Go", "PostGIS"],
            "outcomes": ["Used by three harbour offices."],
            "url": "https://atlas.example.com",
        },
        {
            "name": "Windrose",
            "description": "Wind charts for sailors.",
            "role": "Maintainer",
            "technologies": ["Rust"],
            "outcomes": ["Four hundred stars."],
            "url": "https://windrose.example.com",
        },
    ],
    "certifications": [
        {
            "name": "Certified Mapping Analyst",
            "issuer": "Mapping Society",
            "date_obtained": "2019-05",
            "expiration": "2025-05",
            "credential_id": "CMA-1042",
        },
        {"name": "Coastal Survey Licence", "issuer": "", "date_obtained": "2016"},
    ],
    "publications": [
        {"title": "Maps for Small Harbours", "venue": "Journal of Coasts", "date": "2020", "url": "https://journal.example.com/p1"},
        {"title": "A Note on Place Names", "venue": "Cartography Letters", "date": "2018"},
    ],
    "awards": [
        {"title": "Golden Compass", "issuer": "Duskmoor Guild", "date": "2022", "description": "For the tide atlas."},
        {"title": "Best Newcomer", "issuer": "Mapping Society", "date": "2014", "description": "First year in the trade."},
    ],
    "volunteer": [
        {
            "organization": "Harbour Watch",
            "role": "Volunteer Cartographer",
            "start_date": "2018-01",
            "end_date": "2020-12",
            "description": "Drew the evacuation maps.",
        },
        {
            "organization": "Duskmoor Library",
            "role": "Reading Mentor",
            "start_date": "2015",
            "end_date": "2017",
            "description": "Weekly reading hour.",
        },
    ],
    "languages": [
        {"language": "English", "proficiency": "Native"},
        {"language": "Norwegian", "proficiency": "Conversational"},
    ],
}

# What the API passes as the photo: a transparent pixel, the app puts the real picture in.
PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"


def marked_data() -> dict:
    return transform_profile_for_generator(
        MARKED_PROFILE,
        "coral",
        "portfolio",
        job_posting={"company": "Cairn & Compass", "title": "Head of Maps", "description": "Lead our maps."},
        has_resume=True,
        photo=PIXEL,
        paths=True,
    )


def test_the_generators_marked_data_is_what_the_transform_makes_of_the_profile():
    fixture = json.loads((ROOT / "src-generator/__tests__/themes/marked-data.json").read_text())
    assert marked_data() == fixture
