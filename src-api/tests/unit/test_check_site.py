"""What a person may save of a site's text: `content_rules.check_site` and what it shares with `tidied`.

Pure functions. Invented people only.
"""

import copy

import pytest

from app.services import content_rules, section_rules, site_printed
from app.services.content_rules import ContentRefused, check_site, shape, tidied, tidied_with_origins

STORED = {
    "basics": {"name": "Odalys Fenwick", "title": "Lighthouse Keeper", "email": "odalys@example.com", "website": "https://odalys.example.com"},
    "experience": [
        {
            "company": "Grey Skerry Light",
            "title": "Keeper",
            "start_date": "2015-03",
            "end_date": "2019-08",
            "location": "Skerry Isle",
            "highlights": ["Kept the lamp lit."],
        },
        {"company": "Tern Point", "title": "Assistant", "start_date": "2012", "end_date": "2015"},
    ],
    "projects": [{"name": "Tide tables", "url": "https://tides.example.com", "description": "Printed each spring."}],
    "education": [{"institution": "Harbour School", "degree": "Seamanship", "start_date": "2010", "end_date": "2012"}],
}


def draft_of(**changes) -> dict:
    out = copy.deepcopy(STORED)
    out.update(changes)
    return shape("site", out)


def refused(stored, draft, printed=None) -> list[dict]:
    with pytest.raises(ContentRefused) as caught:
        check_site(stored, draft, printed)
    return caught.value.problems


def test_the_same_text_is_the_stored_text_tidied():
    assert check_site(STORED, draft_of()) == tidied("site", STORED)


def test_what_is_trimmed_and_empty_goes_as_in_tidied():
    draft = draft_of(skills=[{"category": "  ", "items": ["", " "]}])
    draft["basics"]["title"] = "  Lighthouse Keeper  "
    assert check_site(STORED, draft) == tidied("site", STORED)


def test_location_and_url_survive_an_entry_edited_and_another_added_or_removed():
    draft = draft_of()
    draft["experience"][1]["title"] = "Senior Assistant"
    draft["experience"].append({"company": "Low Tide Co", "title": "Cook"})
    draft["projects"] = [{"name": "Tide tables", "url": "https://tides.example.com", "description": "Printed each spring."}]
    draft["projects"].insert(0, {"name": "Fog horn", "url": "https://fog.example.com"})
    got = check_site(STORED, draft)
    assert got["experience"][0]["location"] == "Skerry Isle"
    assert got["experience"][1]["title"] == "Senior Assistant"
    assert got["experience"][2] == {"company": "Low Tide Co", "title": "Cook"}
    assert [p["url"] for p in got["projects"]] == ["https://fog.example.com", "https://tides.example.com"]

    shorter = draft_of(experience=[draft["experience"][0]])
    assert check_site(STORED, shorter)["experience"] == [STORED["experience"][0]]


def test_a_field_the_rules_do_not_know_is_kept_as_typed_and_the_group_follows_the_draft():
    draft = draft_of()
    draft["experience"][0]["location"] = "  Skerry Isle, north  ".strip()
    draft["experience"][0]["employer_group"] = "lights"
    draft["experience"][1]["employer_group"] = "lights"
    got = check_site(STORED, draft)
    assert got["experience"][0]["location"] == "Skerry Isle, north"
    assert [e["employer_group"] for e in got["experience"]] == ["lights", "lights"]


def test_an_address_typed_without_a_scheme_is_completed_and_the_same_draft_again_is_no_change():
    draft = draft_of()
    draft["basics"]["website"] = "odalys-new.example.org"
    first = check_site(STORED, draft)
    assert first["basics"]["website"] == "https://odalys-new.example.org"
    # Against the text the first one made: the same draft ends in the same text.
    assert check_site(first, draft) == first
    assert check_site(STORED, draft) == first


def test_a_stored_value_that_breaks_a_rule_stays_and_does_not_block_a_change_elsewhere():
    stored = copy.deepcopy(STORED)
    stored["basics"]["email"] = "not an email"
    stored["experience"][0]["start_date"] = "sometime"
    stored["experience"][0]["end_date"] = "back then"
    draft = shape("site", copy.deepcopy(stored))
    draft["basics"]["title"] = "Head Keeper"
    draft["experience"][0]["highlights"] = ["Kept the lamp lit.", "Painted the tower."]
    got = check_site(stored, draft)
    assert got["basics"]["email"] == "not an email"
    assert got["experience"][0]["start_date"] == "sometime"
    assert got["experience"][0]["highlights"][-1] == "Painted the tower."


def test_a_value_that_is_new_and_wrong_is_refused_with_the_place():
    draft = draft_of()
    draft["basics"]["email"] = "nobody"
    draft["experience"][1]["start_date"] = "someday"
    got = refused(STORED, draft)
    assert {"loc": ["basics", "email"], "msg": section_rules.MSG_EMAIL} in got
    assert {"loc": ["experience", 1, "start_date"], "msg": section_rules.MSG_DATE} in got


def test_problems_carry_the_indexes_of_the_draft_when_empty_entries_stand_before_them():
    draft = draft_of()
    draft["experience"] = [{}, {"highlights": [""]}, copy.deepcopy(STORED["experience"][0]), {}, copy.deepcopy(STORED["experience"][1])]
    draft["experience"][4]["start_date"] = "someday"
    draft["projects"] = [{"name": " "}, {"name": "Fog horn", "url": "ftp://x"}]
    got = refused(STORED, draft)
    assert {"loc": ["experience", 4, "start_date"], "msg": section_rules.MSG_DATE} in got
    assert {"loc": ["projects", 1, "url"], "msg": section_rules.MSG_URL} not in got  # projects.url is not checked
    # And the index of the draft, not of the tidied list, in an entry that has nothing to be called by.
    draft["experience"][3] = {"highlights": ["Only a line."]}
    got = refused(STORED, draft)
    assert any(p["loc"] == ["experience", 3] for p in got)


def test_the_end_before_the_start_is_not_said_where_the_page_prints_no_start_date():
    draft = draft_of()
    draft["education"][0]["end_date"] = "2005"
    said = refused(STORED, draft)
    assert {"loc": ["education", 0, "end_date"], "msg": section_rules.MSG_ORDER} in said
    targeted = site_printed.printed("onyx", "targeted")
    assert "start_date" not in targeted["education"]
    assert check_site(STORED, draft, targeted)["education"][0]["end_date"] == "2005"
    # Experience prints its start date on both pages: still said.
    draft["experience"][0]["end_date"] = "2001"
    assert any(p["msg"] == section_rules.MSG_ORDER for p in refused(STORED, draft, targeted))


def test_the_name_cannot_be_taken_away():
    draft = draft_of()
    del draft["basics"]["name"]
    assert {"loc": ["basics", "name"], "msg": section_rules.MSG_NAME} in refused(STORED, draft)
    draft.pop("basics")
    assert any(p["loc"] == ["basics", "name"] for p in refused(STORED, draft))


def test_the_input_is_not_changed():
    draft = draft_of()
    draft["experience"].append({})
    stored, before = copy.deepcopy(STORED), copy.deepcopy(draft)
    check_site(stored, draft)
    assert stored == STORED and draft == before


def test_tidied_with_origins_says_which_entry_each_kept_one_was():
    content = {
        "experience": [
            {},
            {"company": "Tern Point", "title": "Cook"},
            {"company": "Gull Rock", "employer_group": "g"},
            {"company": "Gull Rock", "employer_group": "g", "title": "Mate"},
        ],
        "skills": [{"category": ""}, {"category": "Knots", "items": ["bowline"]}],
    }
    kept, origins = tidied_with_origins("site", content)
    assert tidied("site", content) == kept
    assert origins == {"experience": [1, 3], "skills": [1]}
    assert len(kept["experience"]) == 2 and len(kept["skills"]) == 1
