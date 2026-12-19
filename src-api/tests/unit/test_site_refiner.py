"""A change to a site's text asked for in a conversation (stage C2): what the model is given, how its
answer is settled against what the page shows, and what is named for the person. The model call is a
stand-in. Invented data only."""

import hashlib
import json
import re

import pytest

from app.services import content_rules, output_refiner, site_printed
from app.services.output_refiner import RESUME, Case, build_messages, check_answer
from app.services.refiner_core import RefineFailed, Wrong
from app.services.site_refiner import SITE, pair

DRAFT = {
    "basics": {
        "name": "Bram Okonkwo", "title": "Station Planner", "summary": "Plans rail timetables.",
        "email": "bram.okonkwo@example.com", "location": "Harlow", "linkedin": "https://linkedin.example.com/in/bram",
        "website": "https://bram.example.com",
    },
    "skills": [{"category": "Tools", "items": ["Spreadsheets", "Timetabling"]}],
    "experience": [
        {
            "company": "Quay Rail", "title": "Lead Planner", "location": "Harlow", "start_date": "2019-02", "current": True,
            "description": "Runs the planning desk.", "highlights": ["Planned the yearly cycle.", "Kept the calendars."],
            "employer_group": "quay",
        },
        {
            "company": "Brindle Freight", "title": "Planner", "start_date": "2014", "end_date": "2019-01",
            "description": "Freight slots.", "highlights": ["Wrote the slot tables."],
        },
    ],
    "education": [
        {"institution": "Tarnby College", "degree": "BSc Logistics", "field": "Logistics", "start_date": "2010", "end_date": "2013", "notes": "Thesis on yards."}
    ],
    "certifications": [{"name": "Rail Safety", "issuer": "Rail Board", "date_obtained": "2018-05", "credential_id": "RS-4471"}],
    "projects": [
        {"name": "Oven Log", "description": "A log of ovens.", "technologies": ["Python"], "url": "https://oven.example.com/log"},
        {"name": "Yard Map", "description": "Maps yards."},
    ],
    "publications": [{"title": "Slots and Yards", "venue": "Rail Review", "date": "2020", "url": "https://rr.example.com/slots"}],
    "awards": [{"title": "Planner of the Year", "issuer": "Rail Board", "date": "2021", "description": "For the cycle."}],
    "volunteer": [{"organization": "Tarnby Trust", "role": "Treasurer", "start_date": "2016", "description": "Kept the books."}],
    "languages": [{"language": "English", "proficiency": "Native"}],
}
SOURCE = {
    "basics": {"name": "Bram Okonkwo", "photo": "/me.png"},
    "experience": [{"company": "Quay Rail", "title": "Lead Planner", "start_date": "2019-02", "highlights": ["Led."], "employer_group": "quay"}],
    "projects": [{"name": "Dock Clock", "description": "A clock for docks.", "url": "https://dock.example.com"}],
    "languages": [{"language": "German", "proficiency": "Fluent"}],
}
POSTING = {"title": "Head of Yards", "company": "Acme Rockets", "description": "See https://acme.example.com/jobs", "requirements": {"years": 5}}


def case(theme="onyx", kind="portfolio", **kw) -> Case:
    base = dict(
        draft=content_rules.shape("site", DRAFT), message="Make it shorter.", source=SOURCE,
        facts={"today": "2026-12-19", "kind": kind, "theme": theme, "source": "profile"},
    )
    base.update(kw)
    return Case(**base)


def answer(changes, note="Done."):
    return json.dumps({"changes": changes, "note": note})


def run(changes, **kw):
    return check_answer(answer(changes), case(**kw), SITE)


def refused(changes, pattern, **kw) -> str:
    """The sentence an answer is told back with; it must match."""
    with pytest.raises(Wrong) as wrong:
        run(changes, **kw)
    assert re.search(pattern, wrong.value.told), wrong.value.told
    return wrong.value.told


def blocks(messages) -> list[str]:
    return re.findall(r"^<(\w+)>$", messages[1]["content"], re.MULTILINE)


# --- what the model is given ---------------------------------------------------------------


def test_the_blocks_and_the_facts_of_a_portfolio():
    messages = build_messages(SITE, case(posting=None))
    assert blocks(messages) == ["source", "facts", "draft", "conversation", "message"]
    text = messages[1]["content"]
    assert "Kind of site: a portfolio, the owner's whole public page" in text and "Theme: onyx" in text
    assert "Where the source is from: the owner's profile as it is now" in text
    assert "Job posting: deleted" not in text
    shown = re.search(r"Shown on the page: (.*)", text).group(1)
    assert "basics (name, title, summary, email, phone, website)" in shown and "volunteer (organization, role, start_date, end_date, description)" in shown
    assert "Shown without a place to edit it: basics (linkedin); experience (location); projects (url); publications (url)" in text
    assert "Not shown on this page: basics (location); experience (description)" in text
    assert "photo" not in text and "employer_group" not in text and "me.png" not in text


def test_the_facts_of_a_targeted_site_and_the_three_sources():
    plain = build_messages(SITE, case("jade", "targeted", facts={"today": "t", "kind": "targeted", "theme": "jade", "source": "documents"}))
    text = plain[1]["content"]
    assert "Kind of site: a site made for one job" in text
    assert "Where the source is from: only the documents the owner chose for this site" in text
    assert "Not shown on this page: basics (location); experience (description, location); education (start_date); awards (the whole section); volunteer (the whole section)" in text
    assert "publications (the whole section)" not in text.split("Not shown")[1]  # Jade prints publications
    other = build_messages(SITE, case("onyx", "targeted", facts={"today": "t", "kind": "targeted", "theme": "onyx", "source": "text", "posting_gone": True}))[1]["content"]
    assert "only this site's last saved text; what else the owner has done is not known here" in other
    assert "Job posting: deleted, not known any more" in other
    assert "education (start_date, notes)" in other and "publications (the whole section)" in other


def test_the_prompt_says_what_the_resumes_does_not_and_the_resumes_is_unchanged():
    prompt = SITE.system_prompt
    for phrase in (
        "text of a finished personal website", "What it does not show stays as it is", "This site's text says nothing about",
        "Nothing is public until the owner saves", "An address is written only when", "cannot be changed here",
        "Positions at one company always stand by date", "highlights",
    ):
        assert phrase in prompt, phrase
    assert "Fewer pages" not in prompt and "PDF" not in prompt and "bullets" not in prompt
    # The resume's own prompt and its request are byte for byte what they were (hashes of the text before stage C2).
    assert hashlib.sha256(output_refiner.SYSTEM_PROMPT.encode()).hexdigest() == "ffc367c57b1a97cb67b88642d5ccb091a531751b476dfbd6bfe45aedae167896"
    resume_case = Case(
        draft=content_rules.shape("resume", {"basics": {"name": "Ines Varga"}, "summary": "Careful.", "experience": [{"company": "Moss & Co.", "title": "Lead", "bullets": ["Led."], "employer_group": "g"}]}),
        message="Make it shorter.",
        source={"basics": {"name": "Ines Varga", "photo": "/x.png"}, "experience": [{"company": "Moss & Co.", "title": "Lead"}]},
        posting={"title": "Head", "company": "Acme", "description": "Lead.", "requirements": {"years": 5}},
        facts={"today": "2026-12-19", "pages_asked": 1, "pages_of_pdf": 2, "theme": "plain"},
        before={"summary": "Old."}, turns=[{"you": "a", "answer": "b", "undone": True}],
    )
    text = json.dumps(build_messages(RESUME, resume_case), ensure_ascii=False)
    assert hashlib.sha256(text.encode()).hexdigest() == "9bc450ce43c996fb2503d20f364cfdcfc65787fe53898aa4aca56d1809956c3e"


# --- the shape of an answer ----------------------------------------------------------------


def test_a_top_level_summary_goes_to_basics_unless_basics_has_one():
    change = run({"summary": "Plans timetables for a living."})
    assert change.sections == {"basics": {**DRAFT["basics"], "summary": "Plans timetables for a living."}}
    assert run({"summary": "Ignored.", "basics": {"summary": "Wins."}}).sections["basics"]["summary"] == "Wins."
    removed = run({"summary": None})
    assert "summary" not in removed.sections["basics"]
    refused({"summary": ["a"]}, "summary: this must be one text")
    refused({"colour": "red"}, "not sections of the site: colour")


def test_bullets_in_a_position_count_as_highlights_and_other_unknowns_are_told_back():
    position = {"company": "Brindle Freight", "title": "Planner", "start_date": "2014", "end_date": "2019-01", "bullets": ["Wrote the slot tables.", "Cut waits."]}
    change = run({"experience": [DRAFT["experience"][0], position]})
    assert change.sections["experience"][1]["highlights"] == ["Wrote the slot tables.", "Cut waits."]
    assert "description" in change.sections["experience"][1]  # not shown: the draft's stays
    bad = refused({"experience": [DRAFT["experience"][0], {**position, "mood": "calm"}]}, "experience 2, mood: this is not a field of a position")
    assert "highlights" in bad  # the fields are named
    both = {**position, "highlights": ["x"]}
    refused({"experience": [DRAFT["experience"][0], both]}, "highlights is")


def test_the_prose_of_an_answer_that_does_not_fit_ends_in_the_sites_sentence():
    wrong = Wrong("shape", "x")
    assert output_refiner._failed(wrong, SITE).args[0] == output_refiner.MSG_INVALID_SITE
    assert "did not fit the site" in output_refiner.MSG_INVALID_SITE
    assert output_refiner._failed(wrong).args[0] == output_refiner.MSG_INVALID


# --- current -------------------------------------------------------------------------------


def _quay(**extra):
    entry = {k: v for k, v in DRAFT["experience"][0].items() if k not in ("employer_group", "current")}
    entry.update(extra)
    return entry


def _experience(change):
    return {e["company"]: e for e in change.sections["experience"]}


def test_current_is_kept_when_the_answer_leaves_it_out_and_goes_when_it_says_false_or_gives_an_end():
    others = DRAFT["experience"][1]
    shorter = {"highlights": ["Planned."]}
    kept = _experience(run({"experience": [_quay(**shorter), others]}))["Quay Rail"]
    assert kept["current"] is True and kept["highlights"] == ["Planned."]
    said_false = _experience(run({"experience": [_quay(current=False, **shorter), others]}))["Quay Rail"]
    assert "current" not in said_false
    ended = _experience(run({"experience": [_quay(end_date="2025-06", **shorter), others]}))["Quay Rail"]
    assert "current" not in ended and ended["end_date"] == "2025-06"
    wordy = _experience(run({"experience": [_quay(end_date="Present", **shorter), others]}))["Quay Rail"]
    assert wordy["current"] is True  # "Present" is not a date: it does not end the job
    said_true = _experience(run({"experience": [_quay(current="yes", **shorter), others]}))["Quay Rail"]
    assert said_true["current"] is True


def test_false_where_the_draft_has_none_is_no_change():
    entry = {**DRAFT["experience"][1], "current": False}
    change = run({"experience": [DRAFT["experience"][0], entry]})
    assert change.sections == {}
    again = run({"experience": [DRAFT["experience"][0], {**DRAFT["experience"][1], "current": "no"}]})
    assert again.sections == {}


# --- what the page does not show -------------------------------------------------------------


def test_a_field_that_is_not_shown_keeps_the_drafts_value_and_is_named_once():
    first, second = DRAFT["experience"]
    changed = {**first, "description": "Runs everything.", "highlights": ["Planned."]}
    removed = {k: v for k, v in second.items() if k != "description"}
    removed["description"] = None
    left_out = {k: v for k, v in first.items() if k != "description"}
    change = run({"experience": [changed, removed]})
    kept = _experience(change)
    assert kept["Quay Rail"]["description"] == "Runs the planning desk." and kept["Quay Rail"]["highlights"] == ["Planned."]
    assert kept["Brindle Freight"]["description"] == "Freight slots."
    assert change.not_shown == ["Experience, description"]  # once, for both
    quiet = run({"experience": [{**left_out, "highlights": ["Planned."]}, second]})
    assert quiet.not_shown == [] and _experience(quiet)["Quay Rail"]["description"] == "Runs the planning desk."


def test_when_the_only_differences_are_not_shown_nothing_is_changed_at_all():
    first, second = DRAFT["experience"]
    change = run({"experience": [{**first, "description": "Different."}, second]})
    assert change.sections == {} and change.not_shown == ["Experience, description"]
    same = run({"experience": [{**first, "description": first["description"]}, second]})
    assert same.not_shown == []


def test_a_new_entry_gets_no_hidden_field_and_one_from_before_gets_that_ones():
    first = DRAFT["experience"][0]
    new = {"company": "Larch Lines", "title": "Intern", "start_date": "2012", "description": "Invented words."}
    change = run({"experience": [first, DRAFT["experience"][1], new]})
    added = _experience(change)["Larch Lines"]
    assert "description" not in added and change.not_shown == ["Experience, description"]
    before = {"experience": [{"company": "Larch Lines", "title": "Intern", "start_date": "2012", "description": "Mine, from before."}]}
    back = run({"experience": [first, DRAFT["experience"][1], new]}, before=before)
    assert _experience(back)["Larch Lines"]["description"] == "Mine, from before."


def test_a_targeted_page_has_no_start_date_for_education_and_a_portfolio_has():
    education = {**DRAFT["education"][0], "start_date": "2009", "degree": "BSc Logistics and Yards"}
    targeted = run({"education": [education]}, theme="onyx", kind="targeted", facts={"today": "t", "kind": "targeted", "theme": "onyx", "source": "profile"})
    assert targeted.sections["education"][0]["start_date"] == "2010" and targeted.sections["education"][0]["degree"] == "BSc Logistics and Yards"
    assert targeted.not_shown == ["Education, start date"]
    portfolio = run({"education": [education]})
    assert portfolio.sections["education"][0]["start_date"] == "2009" and portfolio.not_shown == []


def test_a_section_with_nothing_shown_is_left_out_and_named_when_it_would_change():
    facts = {"today": "t", "kind": "targeted", "theme": "onyx", "source": "profile"}
    award = {**DRAFT["awards"][0], "title": "Planner of the Decade"}
    change = run({"awards": [award], "volunteer": None, "publications": [{"title": "New One"}], "skills": [{"category": "Tools", "items": ["Spreadsheets"]}]}, kind="targeted", facts=facts)
    assert change.sections == {"skills": [{"category": "Tools", "items": ["Spreadsheets"]}]}
    assert change.not_shown == ["Awards", "Volunteer work", "Publications"]
    unchanged = run({"awards": DRAFT["awards"]}, kind="targeted", facts=facts)
    assert unchanged.sections == {} and unchanged.not_shown == []
    # Jade's targeted page prints publications, Onyx's does not; every portfolio prints them.
    jade = run({"publications": [{"title": "New One"}]}, theme="jade", kind="targeted", facts={**facts, "theme": "jade"})
    assert jade.not_shown == [] and jade.sections["publications"] == [{"title": "New One"}]
    portfolio = run({"awards": [award]})
    assert portfolio.sections["awards"][0]["title"] == "Planner of the Decade"


def test_a_basics_field_that_is_not_shown_stays_and_is_named():
    change = run({"basics": {"location": "Oslo", "title": "Senior Station Planner"}})
    assert change.sections["basics"]["location"] == "Harlow" and change.sections["basics"]["title"] == "Senior Station Planner"
    assert change.not_shown == ["Location"]
    removed = run({"basics": {"location": None}})
    assert removed.sections == {} and removed.not_shown == ["Location"]
    same = run({"basics": {"location": "Harlow"}})
    assert same.not_shown == [] and same.sections == {}


# --- what is on the page without a mark ------------------------------------------------------


def test_what_is_printed_without_a_mark_is_named_with_its_new_value():
    first, second = DRAFT["experience"]
    projects = [{**DRAFT["projects"][0], "url": "https://oven.example.com/new"}, DRAFT["projects"][1]]
    change = run(
        {
            "basics": {"linkedin": "https://linkedin.example.com/in/bram-o"},
            "experience": [{**first, "location": "Leeds"}, {**second, "location": "York"}],
            "projects": projects,
        },
        source={**SOURCE, "basics": {"name": "Bram Okonkwo"}},
    )
    assert change.unmarked == [
        "LinkedIn: https://linkedin.example.com/in/bram-o",
        "Location of Quay Rail: Leeds",
        "Location of Brindle Freight: York",
        "Address of Oven Log: https://oven.example.com/new",
    ]
    # A value taken away, or one that did not change, is not named.
    quiet = run({"experience": [{**first, "location": None, "highlights": ["Planned."]}, second], "projects": DRAFT["projects"]})
    assert quiet.unmarked == []
    assert set(quiet.sections) == {"experience"} and "location" not in quiet.sections["experience"][0]


def test_a_targeted_page_has_no_position_location_to_name_and_values_are_cut():
    facts = {"today": "t", "kind": "targeted", "theme": "onyx", "source": "profile"}
    long_url = "https://long.example.com/" + "a" * 300
    change = run(
        {"experience": [{**DRAFT["experience"][0], "location": "Leeds"}, DRAFT["experience"][1]],
         "projects": [{**DRAFT["projects"][0], "url": long_url}, DRAFT["projects"][1]]},
        kind="targeted", facts=facts,
    )
    assert [u for u in change.unmarked if u.startswith("Location")] == []
    assert len(change.unmarked) == 1 and change.unmarked[0].startswith("Address of Oven Log: https://long.example.com/aaa")
    assert len(change.unmarked[0]) == len("Address of Oven Log: ") + 120


def test_a_long_unmarked_list_ends_with_how_many_more():
    many = [{"name": f"Project {i}", "url": f"https://p{i}.example.com"} for i in range(15)]
    change = run({"projects": many}, message="Add the projects " + " ".join(f"p{i}.example.com" for i in range(15)))
    assert len(change.unmarked) == 12 and change.unmarked[-1] == "and 4 more" and change.unmarked[0].startswith("Address of Project 0")
    twelve = run({"projects": many[:12]}, message=" ".join(f"p{i}.example.com" for i in range(12)))
    assert len(twelve.unmarked) == 12 and not twelve.unmarked[-1].startswith("and ")


def test_a_long_check_list_has_addresses_first_and_ends_with_how_many_more():
    names = ["Alpha", "Bravo", "Cobalt", "Delta", "Ember", "Fjord", "Garnet", "Hazel", "Indigo", "Jade"]
    langs = [{"language": n} for n in names]
    change = run({"languages": langs, "basics": {"website": "https://stray.example.com"}})
    assert len(change.check) == 8 and change.check[0] == "Address: https://stray.example.com"
    assert change.check[-1] == "and 4 more" and change.check[1] == "Languages: Alpha"


# --- addresses ---------------------------------------------------------------------------------


def test_a_new_address_for_a_project_must_be_a_web_address():
    projects = lambda url: [{**DRAFT["projects"][0], "url": url}, DRAFT["projects"][1]]  # noqa: E731
    for bad in ("javascript:alert(1)", "see my github", "mailto:x@example.com", "ftp://files.example.com/a"):
        refused({"projects": projects(bad)}, "projects 1, url: This is not a web address")
    change = run({"projects": projects("oven2.example.com/log")}, message="The log is at oven2.example.com/log")
    assert change.sections["projects"][0]["url"] == "https://oven2.example.com/log"
    assert change.unmarked == ["Address of Oven Log: https://oven2.example.com/log"]


def test_an_address_the_draft_already_has_is_not_held_against_the_answer():
    draft = json.loads(json.dumps(DRAFT))
    draft["projects"][0]["url"] = "javascript:old()"
    change = check_answer(
        answer({"projects": [{**draft["projects"][0], "description": "A log of ovens, kept."}, draft["projects"][1]]}),
        case(draft=content_rules.shape("site", draft)), SITE,
    )
    assert change.sections["projects"][0]["url"] == "javascript:old()"
    assert change.sections["projects"][0]["description"] == "A log of ovens, kept."


def test_an_address_from_the_posting_is_named_in_check_and_one_in_the_source_or_said_is_not():
    posting_url = "https://acme.example.com/jobs"
    change = run({"basics": {"website": posting_url}}, posting=POSTING)
    assert change.check == [f"Address: {posting_url}"]
    assert change.unmarked == []
    assert run({"basics": {"website": "https://dock.example.com/"}}).check == []  # the source has it, www/slash aside
    assert run({"basics": {"website": "www.dock.example.com"}}).check == []
    said = run({"basics": {"website": "https://new.example.com"}}, message="My site is https://new.example.com now")
    assert said.check == []
    pub = run({"publications": [{**DRAFT["publications"][0], "url": "https://elsewhere.example.com/x"}]})
    assert pub.check == ["Address: https://elsewhere.example.com/x"] and pub.unmarked == ["Address of Slots and Yards: https://elsewhere.example.com/x"]
    assert run({"basics": {"linkedin": "https://linkedin.example.com/in/someone-else"}}).check == ["Address: https://linkedin.example.com/in/someone-else"]


# --- what nobody said ----------------------------------------------------------------------------


def test_volunteer_work_nobody_mentioned_is_named_and_the_owner_may_name_it():
    entry = {"organization": "Kestrel Club", "role": "Chair"}
    change = run({"volunteer": [*DRAFT["volunteer"], entry]})
    assert change.check == ["Volunteer work: Chair, Kestrel Club"]
    assert run({"volunteer": [*DRAFT["volunteer"], entry]}, message="Add that I was Chair of Kestrel Club").check == []
    assert run({"volunteer": [{**DRAFT["volunteer"][0], "description": "Kept the accounts."}]}).check == []


def test_a_field_of_study_nobody_said_is_named_with_the_degree():
    education = [{**DRAFT["education"][0], "field": "Economics"}]
    assert run({"education": education}).check == ["Education: BSc Logistics Economics, Tarnby College"]
    assert run({"education": education}, message="My field was Economics, BSc Logistics Economics").check == []
    assert run({"education": [{**DRAFT["education"][0], "notes": "Thesis on yards, shortened."}]}).check == []


def test_numbers_in_the_summary_count_and_dates_of_a_certification_do_not():
    change = run({"basics": {"summary": "Plans rail timetables, cutting delays by 38%."}})
    assert change.check == ["the number 38%"]
    assert run({"basics": {"summary": "Plans rail timetables, for ten years."}}).check == []
    cert = {**DRAFT["certifications"][0], "date_obtained": "2019-05", "expiration": "2021-05"}
    assert run({"certifications": [cert]}).check == []
    credential = {**DRAFT["certifications"][0], "credential_id": "RS-9912"}
    assert run({"certifications": [credential]}).check == ["the number 9912"]


def test_a_language_nobody_said_is_named_for_a_site_and_a_resume():
    change = run({"languages": [*DRAFT["languages"], {"language": "Dutch", "proficiency": "Fluent"}]})
    assert change.check == ["Languages: Dutch"]
    assert run({"languages": [*DRAFT["languages"], {"language": "German"}]}).check == []  # in the source
    assert run({"languages": [*DRAFT["languages"], {"language": "Dutch"}]}, message="I speak Dutch too").check == []
    resume_draft = content_rules.shape("resume", {"basics": {"name": "Ines Varga"}, "languages": [{"language": "English"}]})
    resume = check_answer(answer({"languages": [{"language": "English"}, {"language": "Dutch"}]}), Case(draft=resume_draft, message="Shorter.", source={}, facts={}), RESUME)
    assert resume.check == ["Languages: Dutch"]


def test_the_posting_company_is_refused_for_a_position_or_a_volunteer_role_nobody_spoke_of():
    facts = {"today": "t", "kind": "targeted", "theme": "onyx", "source": "profile"}
    position = {"company": "Acme Rockets", "title": "Planner", "start_date": "2012"}
    refused({"experience": [*DRAFT["experience"], position]}, "experience 3: the owner never worked at the company of the posting", posting=POSTING, kind="targeted", facts=facts)
    # Volunteer work is not on a targeted page, so it is left out before it can be refused; on a portfolio nobody has a posting.
    ok = run({"experience": [*DRAFT["experience"], position]}, posting=POSTING, kind="targeted", facts=facts, message="I worked at Acme Rockets in 2012")
    assert ok.sections["experience"][2]["company"] == "Acme Rockets"


# --- the check --------------------------------------------------------------------------------------


def test_a_draft_with_faults_of_its_own_does_not_end_the_request():
    faulty = json.loads(json.dumps(DRAFT))
    faulty["experience"][1]["start_date"] = "sometime back"
    faulty["education"][0]["end_date"] = "3rd of never"
    del faulty["basics"]["name"]
    change = check_answer(
        answer({"basics": {"title": "Senior Station Planner"}, "skills": [{"category": "Tools", "items": ["Spreadsheets"]}]}),
        case(draft=content_rules.shape("site", faulty)), SITE,
    )
    assert change.sections["basics"]["title"] == "Senior Station Planner" and "name" not in change.sections["basics"]
    again = check_answer(answer({"experience": [faulty["experience"][0], {**faulty["experience"][1], "highlights": ["Wrote."]}]}), case(draft=content_rules.shape("site", faulty)), SITE)
    assert again.sections["experience"][1]["start_date"] == "sometime back"


def test_a_fault_of_the_answers_is_told_back_with_its_place():
    refused({"experience": [{**DRAFT["experience"][0], "start_date": "sometime back"}, DRAFT["experience"][1]]}, r"experience 1, start_date")
    refused({"basics": {"name": None}}, "basics, name: the name cannot be removed")
    refused({"awards": [{"issuer": "Board"}]}, "the title is missing", kind="portfolio")  # a new entry with nothing that names it


def test_the_answers_new_dates_and_addresses_are_cleaned_as_a_save_would_clean_them():
    change = run({"basics": {"website": "bram.example.org"}}, message="bram.example.org is my site")
    assert change.sections["basics"]["website"] == "https://bram.example.org"


def test_the_answer_is_too_big_ends_at_once():
    huge = [{"name": f"P{i}", "description": "x" * 5000} for i in range(80)]
    with pytest.raises(RefineFailed) as ended:
        run({"projects": huge})
    assert ended.value.kind == "too_big"


def test_grouping_comes_back_from_the_draft_and_never_from_the_model():
    first, second = DRAFT["experience"]
    change = run({"experience": [{**first, "employer_group": "invented", "highlights": ["Planned."]}, second]})
    assert change.sections["experience"][0]["employer_group"] == "quay"
    assert "employer_group" not in change.sections["experience"][1]


def test_no_photo_goes_out_or_comes_back():
    refused({"basics": {"photo": "/x.png"}}, "basics, photo")
    text = json.dumps(build_messages(SITE, case(source={"basics": {"name": "X", "photo": "/secret.png"}})))
    assert "secret.png" not in text


# --- pairing --------------------------------------------------------------------------------------------


def test_entries_are_paired_one_to_one_by_name_then_company_then_place():
    draft = DRAFT["experience"]
    answer_entries = [
        {"company": "Brindle Freight", "title": "Planner"},  # both fields
        {"company": "Quay Rail", "title": "Principal Planner"},  # the company alone, unique on both sides
    ]
    found = pair("experience", answer_entries, draft)
    assert [m["company"] if m else None for m, _ in found] == ["Brindle Freight", "Quay Rail"]
    # Two entries at one company: the company alone is not unique, so the name must match or the place decides.
    twins = [{"company": "Quay Rail", "title": "A"}, {"company": "Quay Rail", "title": "B"}]
    assert pair("experience", [{"company": "Quay Rail", "title": "C"}, {"company": "Larch", "title": "D"}], twins)[0][0] is twins[0]
    assert pair("experience", [{"company": "Larch", "title": "D"}], twins) == [(None, None)]
    # By place, only when the lists are as long and company and start, or title and start, are the same; each of the draft's serves once.
    renamed = pair("experience", [{"company": "Larch", "title": "D"}, {"company": "Quay Rail", "title": "B"}], twins)
    assert [m["title"] if m else None for m, _ in renamed] == [None, "B"]
    shared = pair("experience", [{"company": "Larch", "title": "A", "start_date": "2001"}, {"company": "Quay Rail", "title": "B"}], twins)
    assert shared[0] == (None, None)
    dated = [{"company": "Quay Rail", "title": "A", "start_date": "2001"}]
    assert pair("experience", [{"company": "Larch", "title": "A", "start_date": "2001"}], dated)[0][0] is dated[0]
    assert pair("experience", [{"company": "Quay Rail", "title": "A"}, {"company": "Quay Rail", "title": "A"}], twins)[1][0] is twins[1]
    # `before` is a second pool, by the naming fields only.
    before = [{"company": "Larch", "title": "D", "description": "old"}]
    assert pair("experience", [{"company": "Larch", "title": "D"}], draft + [draft[0]], before) == [(before[0], "before")]


def test_a_value_that_stands_nowhere_else_in_the_resume_and_the_site_tables_agree():
    # The two kinds share the tables of names: every section a site has, the module knows how to name.
    for section in content_rules.SITE:
        if section in ("basics", "skills"):
            continue
        assert section in output_refiner._NAMING and section in output_refiner._LABELS, section
    assert site_printed.not_shown("onyx", "portfolio")["experience"] == ("description",)


# --- after the review ------------------------------------------------------------------------------


@pytest.mark.parametrize("other", [
    {"company": "Reed", "title": "Miller", "start_date": "2001", "location": "Leeds"},  # the same town says nothing
    {"company": "Moss", "title": "Baker", "start_date": "2010", "location": "Leeds"},  # an earlier job at the same company
])
def test_another_position_does_not_become_a_current_one(other):
    draft = {"basics": {"name": "Bram Okonkwo"}, "experience": [
        {"company": "Moss", "title": "Head Baker", "start_date": "2018", "current": True, "location": "Leeds"}]}
    change = check_answer(answer({"experience": [other]}), case(draft=content_rules.shape("site", draft)), SITE)
    assert "current" not in change.sections["experience"][0]


def test_a_position_that_replaces_another_inherits_nothing():
    draft = {"basics": {"name": "Bram Okonkwo"}, "experience": [
        {"company": "Moss", "title": "Head Baker", "start_date": "2018", "current": True, "description": "Bakes.", "location": "Leeds"}]}
    change = check_answer(
        answer({"experience": [{"company": "Reed", "title": "Miller", "start_date": "2001"}]}),
        case(draft=content_rules.shape("site", draft)), SITE,
    )
    entry = change.sections["experience"][0]
    assert "current" not in entry and "description" not in entry and "location" not in entry


def test_positions_with_other_titles_pair_by_company_and_start_date_and_keep_current():
    draft = {"basics": {"name": "Bram Okonkwo"}, "experience": [
        {"company": "Moss", "title": "Head Baker", "start_date": "2018", "current": True, "description": "Bakes.", "location": "Leeds"},
        {"company": "Moss", "title": "Baker", "start_date": "2014", "end_date": "2018", "description": "Bread."},
        {"company": "Reed", "title": "Miller", "start_date": "2001", "end_date": "2013"}]}
    change = check_answer(
        answer({"experience": [
            {"company": "Moss", "title": "Chefboulanger", "start_date": "2018", "location": "Leeds"},
            {"company": "Moss", "title": "Boulanger", "start_date": "2014", "end_date": "2018"}]}),
        case(draft=content_rules.shape("site", draft)), SITE,
    )
    first, second = change.sections["experience"]
    assert first["current"] is True and first["description"] == "Bakes." and second["description"] == "Bread."
    assert change.not_shown == []


def test_present_coming_or_going_is_named_in_unmarked():
    first, second = DRAFT["experience"]
    gone = {k: v for k, v in first.items() if k != "current"}
    change = run({"experience": [{**gone, "current": False}, second]})
    assert "End date of Quay Rail: no longer Present" in change.unmarked
    later = {**second, "current": True, "end_date": None}
    change = run({"experience": [first, later]})
    assert "End date of Brindle Freight: Present" in change.unmarked
    new = {"company": "Larch Lines", "title": "Intern", "current": True}
    assert "End date of Larch Lines: Present" in run({"experience": [first, second, new]}, message="Add Larch Lines Intern").unmarked
    ended = run({"experience": [{**first, "end_date": "2025-06"}, second]})
    assert not [u for u in ended.unmarked if u.startswith("End date")]


def test_an_address_that_always_was_there_is_not_named():
    draft = json.loads(json.dumps(DRAFT))
    draft["projects"][0]["url"] = "https://en.wikipedia.org/wiki/Loaf_(bread)"
    change = check_answer(
        answer({"projects": [{**draft["projects"][0], "description": "A log, shorter."}, draft["projects"][1]]}),
        case(draft=content_rules.shape("site", draft)), SITE,
    )
    assert change.check == []
    from_source = run({"projects": [{**DRAFT["projects"][0], "url": "https://x.example.com/a_(b)"}, DRAFT["projects"][1]]},
                      source={**SOURCE, "projects": [{"name": "Z", "url": "https://x.example.com/a_(b)"}]})
    assert from_source.check == []


def test_an_issuer_or_title_holding_the_posting_company_is_named():
    cert = {**DRAFT["certifications"][0], "issuer": "Acme Rockets Academy"}
    change = run({"certifications": [cert]}, posting=POSTING)
    assert change.check == ["Certifications: Rail Safety, Acme Rockets Academy"]
    assert run({"certifications": [cert]}, posting=POSTING, message="The issuer was Acme Rockets Academy").check == []
    assert run({"certifications": [cert]}).check == []  # no posting
    title = {**DRAFT["experience"][1], "title": "Lead at Acme Rockets"}
    named = run({"experience": [DRAFT["experience"][0], title]}, posting=POSTING).check
    assert any("Lead at Acme Rockets" in c for c in named)
    award = run({"awards": [{**DRAFT["awards"][0], "issuer": "Acme Rockets"}]}, posting=POSTING).check
    assert award == ["Awards: Planner of the Year, Acme Rockets"]


def test_an_invented_year_in_a_date_is_named_and_a_known_one_is_not():
    new = {"company": "Larch Lines", "title": "Intern", "start_date": "2001-07", "end_date": "2005-06"}
    change = run({"experience": [*DRAFT["experience"], new]}, message="Add Larch Lines Intern")
    assert "the date 2001-07" in change.check and "the date 2005-06" in change.check
    other_way = {**DRAFT["experience"][1], "start_date": "2014-06"}  # 2014 is in the draft
    assert not [c for c in run({"experience": [DRAFT["experience"][0], other_way]}).check if c.startswith("the date")]
    assert not [c for c in run({"experience": [*DRAFT["experience"], new]}, message="Larch Lines Intern 2001 to 2005").check if c.startswith("the date")]


def test_the_sites_prompt_example_has_no_name_in_it_and_the_resumes_is_unchanged():
    assert "Made the summary two sentences." in SITE.system_prompt and "Moss & Co." not in SITE.system_prompt
    assert "Shortened three bullets at Moss & Co." in output_refiner.SYSTEM_PROMPT


BAKER = {"company": "Moss", "title": "Baker", "start_date": "2018", "current": True, "description": "Runs Moss with nine people."}


def _jobs(jobs, draft=None, theme="onyx", **kw):
    shaped = content_rules.shape("site", {"basics": {"name": "Bram Okonkwo"}, "experience": draft or [BAKER]})
    return check_answer(answer({"experience": jobs}), case(theme=theme, draft=shaped, **kw), SITE)


@pytest.mark.parametrize("nothing", [[], None])
def test_the_last_position_can_be_taken_out(nothing):
    assert _jobs(nothing).sections == {"experience": None}


@pytest.mark.parametrize("job", [
    {"company": "Reed", "title": "Baker"},  # the same title, no start known
    {"company": "Reed", "title": "Baker", "start_date": "2001"},
    {"company": "Moss", "title": "Apprentice"},
    {"company": "Moss", "title": "Apprentice", "start_date": "2010"},
])
def test_another_job_is_not_current_whatever_the_two_share(job):
    change = _jobs([job])
    entry = change.sections["experience"][0]
    assert "current" not in entry
    if "start_date" in job or job["company"] == "Reed":
        assert "description" not in entry
    if job["company"] == "Reed":
        assert change.unmarked == []


def test_a_corrected_start_date_and_a_renamed_company_stay_current():
    corrected = _jobs([{"company": "Moss", "title": "Baker", "start_date": "2018-03"}])
    renamed = _jobs([{"company": "Moss & Co.", "title": "Baker", "start_date": "2018"}])
    for change in (corrected, renamed):
        assert change.sections["experience"][0]["current"] is True and change.unmarked == []


@pytest.mark.parametrize("words, dates", [
    ("from May '19 to June '21", ("2019-05", "2021-06")), ("05/19 - 06/21", ("2019-05", "2021-06")),
    ("2019-20", ("2019", "2020")), ("this year", ("2026", None)),
])
def test_a_year_said_short_is_no_alarm(words, dates):
    job = {"company": "Reed", "title": "Miller", "start_date": dates[0], **({"end_date": dates[1]} if dates[1] else {})}
    assert _jobs([BAKER, job], message=f"I was a miller at Reed, {words}").check == []


@pytest.mark.parametrize("typed", [
    "https://en.wikipedia.org/wiki/Loaf_(bread)", "https://x.example/a,b;c", "https://github.com/ada/loaf",
])
@pytest.mark.parametrize("around", ["{}", "it is {}!", "link={}, please"])
def test_an_address_the_person_typed_is_no_alarm(typed, around):
    draft = content_rules.shape("site", {"basics": {"name": "Bram Okonkwo"}, "projects": [{"name": "Loaf"}]})
    change = check_answer(
        answer({"projects": [{"name": "Loaf", "url": typed}]}),
        case(draft=draft, message="The address of Loaf: " + around.format(typed)), SITE,
    )
    assert change.check == []
