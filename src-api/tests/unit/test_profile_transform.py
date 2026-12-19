import json

import pytest

from app.services.profile_transform import transform_profile_for_generator


FULL_PROFILE_DATA = {
    "basics": {
        "name": "Jane Doe",
        "title": "Senior Engineer",
        "email": "jane@example.com",
        "phone": "555-1234",
        "location": "San Francisco, CA",
        "linkedin": "https://linkedin.com/in/janedoe",
        "website": "https://jane.dev",
        "summary": "Experienced engineer.",
        "photo": "/uploads/photo.jpg",
    },
    "skills": [{"category": "Languages", "items": ["Python", "TypeScript"]}],
    "experience": [
        {
            "company": "Acme Corp",
            "title": "Senior Engineer",
            "start_date": "2020-01",
            "end_date": "2024-06",
            "current": False,
            "description": "Built stuff.",
            "highlights": ["Led migration to microservices", "Reduced latency 40%"],
        },
        {
            "company": "StartupCo",
            "title": "Engineer",
            "start_date": "2018-03",
            "end_date": None,
            "current": True,
            "highlights": ["Full-stack development"],
        },
    ],
    "education": [
        {
            "institution": "MIT",
            "degree": "B.S.",
            "field": "Computer Science",
            "start_date": "2014-09",
            "end_date": "2018-05",
            "notes": "Magna cum laude",
        }
    ],
    "certifications": [
        {
            "name": "AWS Solutions Architect",
            "issuer": "Amazon",
            "date_obtained": "2023-01",
            "expiration": "2026-01",
            "credential_id": "ABC123",
        }
    ],
    "projects": [
        {
            "name": "OpenWidget",
            "description": "Open-source widget library",
            "role": "Creator",
            "technologies": ["React", "TypeScript"],
            "outcomes": ["500+ GitHub stars"],
        }
    ],
    "publications": [
        {"title": "Scaling Microservices", "venue": "InfoQ", "date": "2023-06", "url": "https://infoq.com/article"}
    ],
    "awards": [{"title": "Engineer of the Year", "issuer": "Acme Corp", "date": "2023", "description": "Top performer"}],
    "volunteer": [
        {
            "organization": "Code.org",
            "role": "Mentor",
            "start_date": "2022-01",
            "end_date": "2023-12",
            "description": "Mentored students",
        }
    ],
    "languages": [{"language": "English", "proficiency": "Native"}, {"language": "Spanish", "proficiency": "B2"}],
}


class TestTransformProfile:
    def test_profile_section(self):
        result = transform_profile_for_generator(
            profile_data=FULL_PROFILE_DATA, theme="onyx", site_type="portfolio",
        )
        assert result["profile"]["fullName"] == "Jane Doe"
        assert result["profile"]["title"] == "Senior Engineer"
        assert result["profile"]["summary"] == "Experienced engineer."
        # FULL_PROFILE_DATA has an address in basics.photo: never published
        assert result["profile"]["photo"] is None
        assert result["profile"]["location"] == "San Francisco, CA"

    def test_contact_section(self):
        result = transform_profile_for_generator(
            profile_data=FULL_PROFILE_DATA, theme="onyx", site_type="portfolio",
        )
        assert result["contact"]["email"] == "jane@example.com"
        assert result["contact"]["phone"] == "555-1234"
        assert result["contact"]["website"] == "https://jane.dev"
        assert result["contact"]["socialLinks"] == [
            {"platform": "LinkedIn", "url": "https://linkedin.com/in/janedoe"}
        ]

    def test_work_experience_transforms(self):
        result = transform_profile_for_generator(
            profile_data=FULL_PROFILE_DATA, theme="onyx", site_type="portfolio",
        )
        exp = result["workExperience"]
        assert len(exp) == 2
        assert exp[0]["company"] == "Acme Corp"
        assert exp[0]["startDate"] == "2020-01"
        assert exp[0]["endDate"] == "2024-06"
        assert exp[0]["responsibilities"] == ["Led migration to microservices", "Reduced latency 40%"]
        # current=True with no end_date → "Present"
        assert exp[1]["endDate"] == "Present"

    def test_education_transforms(self):
        result = transform_profile_for_generator(
            profile_data=FULL_PROFILE_DATA, theme="onyx", site_type="portfolio",
        )
        edu = result["education"]
        assert len(edu) == 1
        assert edu[0]["fieldOfStudy"] == "Computer Science"
        assert edu[0]["startDate"] == "2014-09"
        assert edu[0]["endDate"] == "2018-05"
        assert edu[0]["notes"] == "Magna cum laude"

    def test_certification_transforms(self):
        result = transform_profile_for_generator(
            profile_data=FULL_PROFILE_DATA, theme="onyx", site_type="portfolio",
        )
        cert = result["certifications"][0]
        assert cert["dateObtained"] == "2023-01"
        assert cert["credentialId"] == "ABC123"

    def test_volunteer_transforms(self):
        result = transform_profile_for_generator(
            profile_data=FULL_PROFILE_DATA, theme="onyx", site_type="portfolio",
        )
        vol = result["volunteer"][0]
        assert vol["startDate"] == "2022-01"
        assert vol["endDate"] == "2023-12"

    def test_passthrough_sections(self):
        """Skills, publications, awards, languages pass through with minimal transform."""
        result = transform_profile_for_generator(
            profile_data=FULL_PROFILE_DATA, theme="onyx", site_type="portfolio",
        )
        assert result["skills"] == FULL_PROFILE_DATA["skills"]
        assert result["publications"][0]["title"] == "Scaling Microservices"
        assert result["awards"][0]["title"] == "Engineer of the Year"
        assert result["languages"][0]["language"] == "English"

    def test_theme_and_site_type(self):
        result = transform_profile_for_generator(
            profile_data=FULL_PROFILE_DATA, theme="onyx", site_type="portfolio",
        )
        assert result["theme"] == {"name": "onyx"}
        assert result["siteType"] == "portfolio"
        assert result["jobPosting"] is None

    def test_targeted_with_job_posting(self):
        jp = {"title": "Staff Engineer", "company": "BigCo", "description": "Lead platform team"}
        result = transform_profile_for_generator(
            profile_data=FULL_PROFILE_DATA, theme="coral", site_type="targeted", job_posting=jp,
        )
        assert result["siteType"] == "targeted"
        assert result["jobPosting"]["company"] == "BigCo"
        assert result["jobPosting"]["title"] == "Staff Engineer"

    def test_empty_profile(self):
        result = transform_profile_for_generator(
            profile_data={}, theme="onyx", site_type="portfolio",
        )
        assert result["profile"]["fullName"] == ""
        assert result["profile"]["title"] == ""
        assert result["contact"]["socialLinks"] == []
        assert result["workExperience"] == []
        assert result["certifications"] == []

    def test_missing_sections_default_to_empty_lists(self):
        result = transform_profile_for_generator(
            profile_data={"basics": {"name": "Joe"}}, theme="onyx", site_type="portfolio",
        )
        assert result["workExperience"] == []
        assert result["projects"] == []
        assert result["education"] == []
        assert result["skills"] == []
        assert result["certifications"] == []
        assert result["publications"] == []
        assert result["awards"] == []
        assert result["volunteer"] == []
        assert result["languages"] == []


SAMPLE_PROFILE = {
    "basics": {"name": "Jane", "title": "Engineer", "email": "j@t.com"},
    "skills": [],
    "experience": [],
}


class TestTransformHasResume:
    def test_includes_has_resume_true(self):
        result = transform_profile_for_generator(
            profile_data=SAMPLE_PROFILE,
            theme="onyx",
            site_type="portfolio",
            job_posting=None,
            has_resume=True,
        )
        assert result["hasResume"] is True

    def test_includes_has_resume_false(self):
        result = transform_profile_for_generator(
            profile_data=SAMPLE_PROFILE,
            theme="onyx",
            site_type="portfolio",
            job_posting=None,
            has_resume=False,
        )
        assert result["hasResume"] is False

    def test_defaults_has_resume_false(self):
        result = transform_profile_for_generator(
            profile_data=SAMPLE_PROFILE,
            theme="onyx",
            site_type="portfolio",
        )
        assert result["hasResume"] is False


class TestTransformBasicFields:
    def test_transforms_profile_correctly(self):
        result = transform_profile_for_generator(
            profile_data=SAMPLE_PROFILE,
            theme="onyx",
            site_type="portfolio",
        )
        assert result["profile"]["fullName"] == "Jane"
        assert result["profile"]["title"] == "Engineer"
        assert result["contact"]["email"] == "j@t.com"
        assert result["theme"] == {"name": "onyx"}
        assert result["siteType"] == "portfolio"

    def test_an_address_in_basics_is_never_published_only_the_one_given_is(self):
        profile = {**SAMPLE_PROFILE, "basics": {**SAMPLE_PROFILE["basics"], "photo": "https://tracker.example/pixel.gif"}}
        typed = transform_profile_for_generator(profile_data=profile, theme="onyx", site_type="portfolio")
        assert typed["profile"]["photo"] is None
        given = transform_profile_for_generator(
            profile_data=profile, theme="onyx", site_type="portfolio", photo="profile-photo/abc.jpg"
        )
        assert given["profile"]["photo"] == "profile-photo/abc.jpg"


# --- paths: the data of the editing view ---


def _walk(value):
    if isinstance(value, dict):
        yield value
        for inner in value.values():
            yield from _walk(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from _walk(inner)


def _without_marks(value):
    if isinstance(value, dict):
        return {k: _without_marks(v) for k, v in value.items() if k != "marks"}
    if isinstance(value, list):
        return [_without_marks(v) for v in value]
    return value


def _paths(profile, **more):
    return transform_profile_for_generator(profile, "onyx", "portfolio", paths=True, **more)


def test_without_paths_nothing_has_marks():
    data = transform_profile_for_generator(FULL_PROFILE_DATA, "onyx", "portfolio")
    assert not any("marks" in node for node in _walk(data))


def test_paths_give_the_same_data_and_marks_besides():
    plain = transform_profile_for_generator(FULL_PROFILE_DATA, "onyx", "portfolio")
    marked = _paths(FULL_PROFILE_DATA)
    assert _without_marks(marked) == plain
    for place in (marked["profile"], marked["contact"], *marked["workExperienceGroups"]):
        assert "marks" in place
    assert all("marks" not in position for position in marked["workExperience"])


def test_paths_do_not_write_to_the_profile():
    profile = json.loads(json.dumps(FULL_PROFILE_DATA))
    _paths(profile)
    assert profile == FULL_PROFILE_DATA


def test_paths_name_the_contents_fields_not_the_generators():
    data = _paths(
        {
            "basics": {"name": "Ana Test", "title": "", "email": "a@example.com", "linkedin": "https://x.example/a"},
            "experience": [{"company": "Acme", "title": "Dev", "start_date": "2020-01", "end_date": "2021-02", "highlights": ["One", "Two"]}],
            "education": [{"institution": "Uni", "degree": "BSc", "field": "Maths", "start_date": "2010", "end_date": "2014", "notes": "n"}],
            "certifications": [{"name": "C", "date_obtained": "2019-05", "credential_id": "X1"}],
            "skills": [{"category": "Tools", "items": ["a", "b"]}],
        }
    )
    assert data["profile"]["marks"] == {"fields": {"fullName": "basics.name", "title": "basics.title"}}
    assert data["contact"]["marks"] == {"fields": {"email": "basics.email"}}
    position = data["workExperienceGroups"][0]["positions"][0]["marks"]
    assert position == {
        "item": "experience.0",
        "fields": {
            "title": "experience.0.title",
            "company": "experience.0.company",
            "startDate": "experience.0.start_date",
            "endDate": "experience.0.end_date",
            "responsibilities": "experience.0.highlights",
        },
    }
    assert data["education"][0]["marks"]["fields"]["fieldOfStudy"] == "education.0.field"
    assert data["education"][0]["marks"]["item"] == "education.0"
    assert data["certifications"][0]["marks"]["fields"] == {
        "name": "certifications.0.name",
        "dateObtained": "certifications.0.date_obtained",
        "credentialId": "certifications.0.credential_id",
    }
    # A list field has the list's path; the page adds a line's index.
    assert data["skills"][0]["marks"]["fields"]["items"] == "skills.0.items"
    # What is printed with no place to edit has no path.
    assert data["contact"]["socialLinks"] == [{"platform": "LinkedIn", "url": "https://x.example/a"}]
    assert "socialLinks" not in data["contact"]["marks"]["fields"]


def test_a_missing_field_has_no_path_and_an_empty_one_has():
    data = _paths({"experience": [{"company": "A", "title": ""}, {"company": "B"}]})
    emptied, missing = (group["positions"][0] for group in data["workExperienceGroups"])
    # The transform turns both into "": that is why the marks say which it is.
    assert emptied["title"] == missing["title"] == ""
    assert emptied["marks"]["fields"]["title"] == "experience.0.title"
    assert "title" not in missing["marks"]["fields"]
    cert = _paths({"certifications": [{"name": "C", "issuer": ""}]})["certifications"][0]
    assert cert["marks"]["fields"]["issuer"] == "certifications.0.issuer"
    assert "expiration" not in cert["marks"]["fields"]


def test_a_location_and_a_link_have_no_path():
    data = _paths(
        {
            "experience": [{"company": "Acme", "title": "Dev", "location": "Oslo"}],
            "projects": [{"name": "P", "url": "https://p.example"}],
        }
    )
    assert data["workExperienceGroups"][0]["positions"][0]["location"] == "Oslo"
    assert "location" not in data["workExperienceGroups"][0]["positions"][0]["marks"]["fields"]
    assert data["projects"][0]["url"] == "https://p.example"
    assert "url" not in data["projects"][0]["marks"]["fields"]


def test_current_without_an_end_date_prints_present_and_has_a_place_for_it():
    current = _paths({"experience": [{"company": "A", "title": "T", "start_date": "2020", "current": True}]})
    position = current["workExperienceGroups"][0]["positions"][0]
    assert position["endDate"] == "Present"
    assert position["marks"]["fields"]["endDate"] == "experience.0.end_date"
    ended = _paths({"experience": [{"company": "A", "title": "T", "start_date": "2020"}]})
    assert "endDate" not in ended["workExperienceGroups"][0]["positions"][0]["marks"]["fields"]
    # An end date that is there and empty is a place too, and does not say Present unless current says so.
    empty = _paths({"experience": [{"company": "A", "title": "T", "start_date": "2020", "end_date": ""}]})
    position = empty["workExperienceGroups"][0]["positions"][0]
    assert position["endDate"] == ""
    assert position["marks"]["fields"]["endDate"] == "experience.0.end_date"


def test_the_indexes_are_those_of_the_stored_list():
    data = _paths(
        {
            "experience": [
                "not an entry",
                {"company": "Acme", "title": "Dev", "start_date": "2020", "end_date": "2021"},
                None,
                {"company": "Acme Inc", "title": "Lead", "start_date": "2021", "end_date": "2022"},
            ]
        }
    )
    assert len(data["workExperience"]) == 2
    (group,) = data["workExperienceGroups"]
    assert [p["marks"]["item"] for p in group["positions"]] == ["experience.3", "experience.1"]
    assert group["marks"]["company"] == "1 3"
    assert group["marks"]["fields"] == {"company": "experience.3.company"}
    assert group["marks"]["shared"] == {"company": ["experience.1.company"]}
    # Without paths the same groups, as ever.
    plain = transform_profile_for_generator({"experience": [{"company": "A"}]}, "onyx", "portfolio")
    assert plain["workExperienceGroups"][0]["positions"][0]["showCompany"] is False


def test_the_heading_of_a_company_by_name_and_by_hand():
    data = _paths(
        {
            "experience": [
                {"company": "Acme", "title": "A", "start_date": "2020", "end_date": "2021"},
                {"company": "Acme, Inc.", "title": "B", "start_date": "2018", "end_date": "2019"},
                {"company": "Beta Works", "title": "C", "start_date": "2016", "end_date": "2017", "employer_group": "beta"},
                {"company": "Beta Works West", "title": "D", "start_date": "2014", "end_date": "2015", "employer_group": "beta"},
            ]
        }
    )
    acme, beta = data["workExperienceGroups"]
    assert acme["company"] == "Acme"
    assert acme["marks"] == {
        "company": "0 1",
        "fields": {"company": "experience.0.company"},
        "shared": {"company": ["experience.1.company"]},
    }
    assert [p["showCompany"] for p in acme["positions"]] == [False, False]
    # Grouped by hand: the heading is the first name, a really different one prints its own.
    assert beta["company"] == "Beta Works"
    assert [p["showCompany"] for p in beta["positions"]] == [False, True]
    assert beta["marks"]["company"] == "2 3"
    assert "shared" not in beta["marks"]


def test_a_position_emptied_of_its_company_gets_its_own_place_under_a_named_heading():
    data = _paths(
        {
            "experience": [
                {"company": "Acme", "title": "A", "start_date": "2020", "end_date": "2021", "employer_group": "g"},
                {"company": "", "title": "B", "start_date": "2018", "end_date": "2019", "employer_group": "g"},
            ]
        }
    )
    (group,) = data["workExperienceGroups"]
    assert [p["showCompany"] for p in group["positions"]] == [False, True]
    assert group["positions"][1]["marks"]["fields"]["company"] == "experience.1.company"
    # Without paths nothing prints for it, as ever.
    plain = transform_profile_for_generator(
        {"experience": [{"company": "Acme", "employer_group": "g"}, {"company": "", "title": "B", "employer_group": "g"}]},
        "onyx",
        "portfolio",
    )
    assert [p["showCompany"] for p in plain["workExperienceGroups"][0]["positions"]] == [False, False]


def test_a_heading_with_no_name_is_a_place_for_the_first_emptied_position():
    data = _paths(
        {
            "experience": [
                {"company": "", "title": "A", "start_date": "2020", "end_date": "2021", "employer_group": "g"},
                {"company": "", "title": "B", "start_date": "2018", "end_date": "2019", "employer_group": "g"},
            ]
        }
    )
    (group,) = data["workExperienceGroups"]
    assert group["company"] == ""
    assert group["marks"]["fields"] == {"company": "experience.0.company"}
    assert group["marks"]["shared"] == {"company": ["experience.1.company"]}


def test_the_nine_lists_and_only_they_have_entries_with_an_item():
    data = _paths(FULL_PROFILE_DATA)
    assert "item" not in data["profile"]["marks"]
    assert "item" not in data["contact"]["marks"]
    assert "item" not in data["workExperienceGroups"][0]["marks"]
    assert data["skills"][0]["marks"]["item"] == "skills.0"
    assert data["education"][0]["marks"]["item"] == "education.0"
