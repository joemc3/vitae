"""Saving one section of the profile (CONTRACT-2): add, change, remove, refused input, a
conflict, the same request twice, odd stored entries, two tabs; a synthesis that finds the
profile changed; the newest general resume; the site job's read of the profile and the
published photo. Real API and database; the AI and the generator are stand-ins. Needs
Docker. Invented data only.
"""

import asyncio
import copy
import json
import logging
import uuid
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import select, update

from app.models.document import Document
from app.models.profile import Profile
from app.models.resume import Resume
from app.models.site import Site
from app.services import profile_service
from app.services.profile_synthesizer import synthesize_profile
from app.worker import generate_resume_job, generate_site_job
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    new_posting,
    new_site,
    session_factory,
)
from tests.integration.test_profile_writes import (
    PROFILE,
    hold_the_edit_after_it_marks,
    stored_profile,
)
from tests.integration.test_public_files import new_resume, resume_stand_ins  # noqa: F401
from tests.integration.test_site_staleness import stale_flags

SECRET = "zq-secret-text"

# For every list section: two entries that pass, a change of the first, one that is
# refused and where the refusal is told.
LISTS = {
    "skills": dict(
        a={"category": "Languages", "items": ["Python"]},
        b={"items": ["Go"]},
        a2={"category": "Languages", "items": ["Python", "Rust"]},
        bad={"category": "Tools"},
        loc=[1, "items"],
    ),
    "experience": dict(
        a={"company": "Northwind", "title": "Lead", "start_date": "2021"},
        b={"title": "Advisor"},
        a2={"company": "Northwind", "title": "Lead", "start_date": "2021", "end_date": "Present"},
        bad={"description": "No company, no title."},
        loc=[1],
    ),
    "education": dict(
        a={"institution": "Lakeside University", "degree": "BSc", "end_date": "2015"},
        b={"degree": "MSc"},
        a2={"institution": "Lakeside University", "degree": "BSc", "end_date": "Expected May 2027"},
        bad={"field": "Maths"},
        loc=[1],
    ),
    "certifications": dict(
        a={"name": "Cloud Practitioner", "issuer": "Example Cloud"},
        b={"name": "Security Basics"},
        a2={"name": "Cloud Practitioner", "issuer": "Example Cloud", "expiration": "Spring 2028"},
        bad={"issuer": "Example Cloud"},
        loc=[1, "name"],
    ),
    "projects": dict(
        a={"name": "Tidepool", "technologies": ["Go"]},
        b={"name": "Kelp"},
        a2={"name": "Tidepool", "technologies": ["Go", "SQL"], "outcomes": ["Used by three teams."]},
        bad={"role": "Author"},
        loc=[1, "name"],
    ),
    "publications": dict(
        a={"title": "Small queues", "url": "https://example.com/queues"},
        b={"title": "Smaller queues"},
        a2={"title": "Small queues", "url": "https://example.com/queues", "venue": "Example Journal"},
        bad={"title": "Broken link", "url": "javascript:alert(1)"},
        loc=[1, "url"],
    ),
    "awards": dict(
        a={"title": "Engineering Award", "date": "2022"},
        b={"title": "Team Award"},
        a2={"title": "Engineering Award", "date": "2022", "issuer": "Northwind"},
        bad={"issuer": "Northwind"},
        loc=[1, "title"],
    ),
    "volunteer": dict(
        a={"organization": "Food Bank", "role": "Driver"},
        b={"role": "Mentor"},
        a2={"organization": "Food Bank", "role": "Driver", "start_date": "2019", "end_date": "2020"},
        bad={"description": "Helped out."},
        loc=[1],
    ),
    "languages": dict(
        a={"language": "French", "proficiency": "Fluent"},
        b={"language": "Latin"},
        a2={"language": "French", "proficiency": "Native"},
        bad={"proficiency": "Fluent"},
        loc=[1, "language"],
    ),
}


def padded(entry: dict) -> dict:
    """The same entry as typed: spaces around the text, a blank line in each list."""
    return {
        k: [f"  {x} " for x in v] + ["", "  "] if isinstance(v, list) else f"  {v}\x00 " if isinstance(v, str) else v
        for k, v in entry.items()
    }


async def put(client, person, section, base, value):
    return await client.put(
        f"/api/profile/sections/{section}", headers=person.headers, json={"base": base, "value": value}
    )


async def start(client, section, entries) -> object:
    return await new_person(client, {"basics": {"name": "Jane Doe"}, section: entries})


async def set_stored(session_factory, person, data: dict) -> None:
    """The stored profile as it might be after an older version or a model wrote it: fields the app does not know."""
    async with session_factory() as db:
        await db.execute(update(Profile).where(Profile.user_id == person.id).values(data=data))
        await db.commit()


# --- Every list section ------------------------------------------------------------------------


@pytest.mark.parametrize("section", LISTS)
async def test_a_section_is_added_to_changed_and_removed_from(client, folders, session_factory, section):
    case = LISTS[section]
    person = await start(client, section, [case["a"]])

    added = await put(client, person, section, [case["a"]], [case["a"], case["b"]])
    assert added.status_code == 200, added.text
    assert (await stored_profile(session_factory, person)).data[section] == [case["a"], case["b"]]
    # the answer carries it, and the other sections are as they were
    assert added.json()["data"]["basics"]["name"] == "Jane Doe"

    changed = await put(client, person, section, [case["a"], case["b"]], [case["a2"], case["b"]])
    assert changed.status_code == 200, changed.text
    assert (await stored_profile(session_factory, person)).data[section] == [case["a2"], case["b"]]

    removed = await put(client, person, section, [case["a2"], case["b"]], [case["b"]])
    assert removed.status_code == 200, removed.text
    assert (await stored_profile(session_factory, person)).data[section] == [case["b"]]

    emptied = await put(client, person, section, [case["b"]], [])
    assert emptied.status_code == 200
    assert not (await stored_profile(session_factory, person)).data.get(section)
    assert (await stored_profile(session_factory, person)).data["basics"] == {"name": "Jane Doe"}


@pytest.mark.parametrize("section", LISTS)
async def test_refused_input_writes_nothing_and_says_where(client, folders, session_factory, section):
    case = LISTS[section]
    person = await start(client, section, [case["a"]])
    before = await stored_profile(session_factory, person)

    refused = await put(client, person, section, [case["a"]], [case["a"], case["bad"]])
    assert refused.status_code == 422
    [problem] = refused.json()["detail"]
    assert problem["loc"] == case["loc"] and problem["msg"]

    after = await stored_profile(session_factory, person)
    assert (after.data, after.updated_at) == (before.data, before.updated_at)


@pytest.mark.parametrize("section", LISTS)
async def test_the_same_request_twice_is_a_success_both_times_also_when_cleaning_changed_it(
    client, folders, session_factory, section
):
    case = LISTS[section]
    person = await start(client, section, [case["a"]])
    body = ([case["a"]], [case["a"], padded(case["b"])])

    first = await put(client, person, section, *body)
    second = await put(client, person, section, *body)
    assert (first.status_code, second.status_code) == (200, 200), (first.text, second.text)
    assert (await stored_profile(session_factory, person)).data[section] == [case["a"], case["b"]]
    assert second.json()["data"][section][1] == {**second.json()["data"][section][1], **case["b"]}
    # sent again with what the page now holds, nothing changes: still a success
    third = await put(client, person, section, [case["a"], case["b"]], [case["a"], case["b"]])
    assert third.status_code == 200


@pytest.mark.parametrize("section", LISTS)
async def test_a_section_changed_in_another_tab_is_a_conflict_and_nothing_is_written(
    client, folders, session_factory, section
):
    case = LISTS[section]
    person = await start(client, section, [case["a"]])
    other_tab = await put(client, person, section, [case["a"]], [case["a2"]])
    assert other_tab.status_code == 200
    before = await stored_profile(session_factory, person)

    mine = await put(client, person, section, [case["a"]], [case["a"], case["b"]])
    assert mine.status_code == 409
    assert mine.json()["detail"] == "This section was changed somewhere else since you opened it. Nothing was saved."
    after = await stored_profile(session_factory, person)
    assert (after.data, after.updated_at) == (before.data, before.updated_at)


# --- Basics -----------------------------------------------------------------------------------------


async def test_basics_is_changed_cleaned_completed_and_sent_again_safely(client, folders, session_factory):
    person = await new_person(client, {"basics": {"name": "Jane Doe", "title": "Engineer"}})
    base = {"name": "Jane Doe", "title": "Engineer"}
    value = {"name": " Jane Doe ", "title": "", "email": " jane@example.com ", "website": "jane.example.com", "linkedin": "linkedin.example.com/in/jane"}

    first = await put(client, person, "basics", base, value)
    second = await put(client, person, "basics", base, value)
    assert (first.status_code, second.status_code) == (200, 200)
    assert (await stored_profile(session_factory, person)).data["basics"] == {
        "name": "Jane Doe",
        "email": "jane@example.com",
        "website": "https://jane.example.com",
        "linkedin": "https://linkedin.example.com/in/jane",
    }


async def test_basics_refusals_come_all_at_once_and_a_name_cannot_be_emptied(client, folders, session_factory):
    person = await new_person(client, {"basics": {"name": "Jane Doe"}})
    refused = await put(
        client, person, "basics", {"name": "Jane Doe"}, {"name": "  ", "email": "nope", "website": "ftp://example.com", "linkedin": "a b"}
    )
    assert refused.status_code == 422
    assert sorted(p["loc"] for p in refused.json()["detail"]) == [["email"], ["linkedin"], ["name"], ["website"]]
    assert (await stored_profile(session_factory, person)).data["basics"] == {"name": "Jane Doe"}


async def test_basics_in_another_tab_is_a_conflict(client, folders):
    person = await new_person(client, {"basics": {"name": "Jane Doe"}})
    assert (await put(client, person, "basics", {"name": "Jane Doe"}, {"name": "Jane D."})).status_code == 200
    assert (await put(client, person, "basics", {"name": "Jane Doe"}, {"name": "Jane Q."})).status_code == 409


async def test_basics_keeps_the_fields_the_app_does_not_know(client, folders, session_factory):
    person = await new_person(client, {"basics": {"name": "Jane Doe"}})
    await set_stored(session_factory, person, {"basics": {"name": "Jane Doe", "pronouns": "she/her"}})
    saved = await put(client, person, "basics", {"name": "Jane Doe"}, {"name": "Jane Doe", "title": "Engineer"})
    assert saved.status_code == 200
    assert (await stored_profile(session_factory, person)).data["basics"] == {
        "name": "Jane Doe", "title": "Engineer", "pronouns": "she/her",
    }


async def test_a_field_nobody_changed_is_stored_as_it_was_and_the_request_twice_is_a_success(
    client, folders, session_factory
):
    person = await new_person(client, {"basics": {"name": "Jane Doe", "linkedin": "janedoe", "title": "Engineer"}})
    base = {"name": "Jane Doe", "linkedin": "janedoe", "title": "Engineer"}
    value = {**base, "title": " Lead "}
    first = await put(client, person, "basics", base, value)
    second = await put(client, person, "basics", base, value)
    assert (first.status_code, second.status_code) == (200, 200), (first.text, second.text)
    assert (await stored_profile(session_factory, person)).data["basics"] == {**base, "title": "Lead"}


async def test_half_an_emoji_beside_a_save_is_a_422_never_a_500(client, folders, session_factory):
    person = await new_person(client, {"basics": {"name": "Jane Doe"}, "projects": [{"name": "Tidepool"}]})
    # the raw body, as a client that sends an escaped half of a pair would send it
    body = '{"base": [{"name": "Tidepool"}], "value": [{"name": "Tidepool"}, {"name": "A\\ud83d"}, {"name": "B"}]}'
    sent = await client.put(
        "/api/profile/sections/projects", headers={**person.headers, "Content-Type": "application/json"}, content=body
    )
    assert sent.status_code == 200  # the half is dropped from what is new
    base = [{"name": "Tidepool"}, {"name": "A"}, {"name": "B"}]
    kept = '{"base": [{"name": "X\\ud83d"}], "value": [{"name": "X\\ud83d"}, {"name": "C"}]}'
    sent = await client.put(
        "/api/profile/sections/projects", headers={**person.headers, "Content-Type": "application/json"}, content=kept
    )
    assert sent.status_code == 422, sent.text
    assert sent.json()["detail"][0]["loc"] == [0]
    assert (await stored_profile(session_factory, person)).data["projects"] == base


# --- A profile with odd entries ----------------------------------------------------------------------

ODD = [
    {"description": "Text with no company or title.", "future": 1},
    {},
    {"company": "Old Mill", "start_date": "sometime in the 90s", "end_date": "2001", "highlights": ["Built it."], "future": 2},
    {"company": "Zed Works", "title": "Lead", "start_date": "2010", "end_date": "2005"},
]


async def odd_person(client, session_factory):
    person = await new_person(client, {"basics": {"name": "Jane Doe"}, "skills": [{"items": ["Go"]}]})
    await set_stored(session_factory, person, {"basics": {"name": "Jane Doe"}, "skills": [{"items": ["Go"]}], "experience": copy.deepcopy(ODD)})
    return person


async def stored_experience(session_factory, person):
    return (await stored_profile(session_factory, person)).data["experience"]


async def test_an_entry_can_be_added_beside_entries_that_would_not_pass(client, folders, session_factory):
    person = await odd_person(client, session_factory)
    added = await put(client, person, "experience", ODD, [*ODD, {"company": "Fernhill", "title": "Junior"}])
    assert added.status_code == 200, added.text
    # the others are exactly as stored: the empty entry, the unknown fields, the odd dates
    assert (await stored_experience(session_factory, person)) == [*ODD, {"company": "Fernhill", "title": "Junior"}]


async def test_an_entry_with_an_odd_date_can_be_edited_inside_and_keeps_its_unknown_fields(client, folders, session_factory):
    person = await odd_person(client, session_factory)
    value = copy.deepcopy(ODD)
    value[2]["highlights"].append("Ran it.")
    saved = await put(client, person, "experience", ODD, value)
    assert saved.status_code == 200, saved.text
    stored = await stored_experience(session_factory, person)
    assert stored[2] == {**ODD[2], "highlights": ["Built it.", "Ran it."]}  # `future` and the odd date stay
    assert [stored[0], stored[1], stored[3]] == [ODD[0], ODD[1], ODD[3]]
    # a different odd date is refused, the same one is not
    again = copy.deepcopy(value)
    again[2]["start_date"] = "in the eighties"
    refused = await put(client, person, "experience", value, again)
    assert refused.status_code == 422 and refused.json()["detail"][0]["loc"] == [2, "start_date"]


async def test_an_entry_with_nothing_in_it_can_be_removed(client, folders, session_factory):
    person = await odd_person(client, session_factory)
    saved = await put(client, person, "experience", ODD, [ODD[0], *ODD[2:]])
    assert saved.status_code == 200
    assert (await stored_experience(session_factory, person)) == [ODD[0], *ODD[2:]]
    # and removing only that entry saves something, too
    person2 = await new_person(client, {"basics": {"name": "J"}})
    await set_stored(session_factory, person2, {"basics": {"name": "J"}, "projects": [{}]})
    assert (await put(client, person2, "projects", [{}], [])).status_code == 200
    assert not (await stored_profile(session_factory, person2)).data.get("projects")


async def test_an_entry_that_would_not_pass_can_still_be_grouped_by_hand(client, folders, session_factory):
    person = await odd_person(client, session_factory)
    value = copy.deepcopy(ODD)
    value[0]["employer_group"] = "g"
    value[2]["employer_group"] = "g"
    saved = await put(client, person, "experience", ODD, value)
    assert saved.status_code == 200, saved.text
    stored = await stored_experience(session_factory, person)
    assert stored[0] == {**ODD[0], "employer_group": "g"} and stored[2] == {**ODD[2], "employer_group": "g"}
    assert saved.json()["experience_groups"] == [[0, 2], [1], [3]] or sorted(map(sorted, saved.json()["experience_groups"])) == [[0, 2], [1], [3]]


async def test_a_new_entry_that_does_not_pass_is_refused_beside_odd_ones(client, folders, session_factory):
    person = await odd_person(client, session_factory)
    refused = await put(client, person, "experience", ODD, [*ODD, {"description": "More text only."}])
    assert refused.status_code == 422 and refused.json()["detail"] == [
        {"loc": [4], "msg": "Enter a company or a title."}
    ]
    assert (await stored_experience(session_factory, person)) == ODD


async def test_a_changed_entry_keeps_unknown_fields_only_when_the_list_keeps_its_length(client, folders, session_factory):
    person = await odd_person(client, session_factory)
    value = copy.deepcopy(ODD)
    value[2]["company"] = "Old Mill Ltd"
    assert (await put(client, person, "experience", ODD, value)).status_code == 200
    assert (await stored_experience(session_factory, person))[2]["future"] == 2
    # one entry removed in the same save: the list is shorter, so a changed entry loses its unknown fields
    shorter = [value[0], {**value[2], "company": "Old Mill Inc"}, value[3]]
    assert (await put(client, person, "experience", value, shorter)).status_code == 200
    stored = await stored_experience(session_factory, person)
    assert "future" not in stored[1] and stored[1]["company"] == "Old Mill Inc" and stored[0] == ODD[0]


async def test_two_tabs_each_save_their_own_section_one_after_the_other(client, folders, session_factory):
    person = await new_person(client, PROFILE)
    first_tab = {"experience": PROFILE["experience"], "skills": PROFILE["skills"]}
    skills_saved = await put(client, person, "skills", first_tab["skills"], [{"category": "Tools", "items": ["Make"]}])
    experience_saved = await put(
        client, person, "experience", first_tab["experience"], [*first_tab["experience"], {"title": "Advisor"}]
    )
    assert (skills_saved.status_code, experience_saved.status_code) == (200, 200)
    data = (await stored_profile(session_factory, person)).data
    assert data["skills"] == [{"category": "Tools", "items": ["Make"]}]
    assert data["experience"][-1] == {"title": "Advisor"} and len(data["experience"]) == 4


async def test_what_is_refused_is_not_written_to_the_log(client, folders, caplog):
    person = await new_person(client, {"basics": {"name": "Jane Doe"}})
    with caplog.at_level(logging.DEBUG):
        a = await put(client, person, "basics", {"name": "Jane Doe"}, {"name": "Jane Doe", "email": SECRET})
        b = await put(client, person, "experience", [], [{"description": SECRET, "start_date": SECRET}])
        c = await put(client, person, "skills", [], [{"category": [SECRET]}])
    assert (a.status_code, b.status_code, c.status_code) == (422, 422, 422)
    assert SECRET not in caplog.text
    assert SECRET not in a.text + b.text + c.text


# --- A synthesis that finds the profile changed -------------------------------------------------


@pytest.fixture
async def synthesis(client, folders, session_factory, monkeypatch):
    """A person with documents, and an AI that waits for `gate` before it answers."""
    started, gate = asyncio.Event(), asyncio.Event()

    async def complete(*args, **kwargs):
        started.set()
        await gate.wait()
        return json.dumps({"basics": {"name": "Synthesised Person"}})

    monkeypatch.setattr("app.services.llm_service.complete", complete)

    async def prepare(profile):
        person = await new_person(client, profile)
        async with session_factory() as db:
            db.add(
                Document(
                    user_id=person.id, filename="cv.txt", content_type="text/plain", file_path="x",
                    file_size=1, parsed_text="Jane Doe, engineer.", status="completed",
                )
            )
            await db.commit()
        return person

    async def run(person):
        async with session_factory() as db:
            return await synthesize_profile(db, person.id, "m", None)

    return prepare, run, started, gate


async def run_while(synthesis, person, meanwhile):
    """Run a synthesis; `meanwhile` happens once its AI call has begun."""
    prepare, run, started, gate = synthesis
    task = asyncio.create_task(run(person))
    try:
        await asyncio.wait_for(started.wait(), 10)
        await meanwhile()
    finally:
        gate.set()
    return await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 10)


async def test_a_synthesis_does_not_replace_a_profile_that_was_changed_meanwhile(client, folders, session_factory, synthesis):
    person = await synthesis[0]({"basics": {"name": "Jane Doe"}})

    async def meanwhile():
        saved = await put(client, person, "basics", {"name": "Jane Doe"}, {"name": "Jane Q. Doe"})
        assert saved.status_code == 200

    [result] = await run_while(synthesis, person, meanwhile)
    assert isinstance(result, profile_service.ProfileChanged)
    assert str(result) == (
        "Your profile was changed while this was running, so the new one was not saved. "
        "Start again if you still want to replace it."
    )
    stored = await stored_profile(session_factory, person)
    assert stored.data == {"basics": {"name": "Jane Q. Doe"}} and stored.generated_at is None


async def test_a_synthesis_that_began_without_a_profile_does_not_replace_one_made_meanwhile(
    client, folders, session_factory, synthesis
):
    person = await synthesis[0](None)

    async def meanwhile():
        assert (await client.put("/api/profile", headers=person.headers, json={"basics": {"name": "By Hand"}})).status_code == 200

    [result] = await run_while(synthesis, person, meanwhile)
    assert isinstance(result, profile_service.ProfileChanged)
    assert (await stored_profile(session_factory, person)).data == {"basics": {"name": "By Hand"}}


async def test_a_photo_uploaded_meanwhile_is_not_a_change_but_changing_and_changing_back_is_not_either(
    client, folders, session_factory, synthesis
):
    person = await synthesis[0]({"basics": {"name": "Jane Doe"}})

    async def meanwhile():
        async with session_factory() as db:
            await db.execute(update(Profile).where(Profile.user_id == person.id).values(photo_path="photos/x.jpg"))
            await db.commit()
        await put(client, person, "basics", {"name": "Jane Doe"}, {"name": "Other"})
        await put(client, person, "basics", {"name": "Other"}, {"name": "Jane Doe"})

    [result] = await run_while(synthesis, person, meanwhile)
    assert not isinstance(result, BaseException), result
    stored = await stored_profile(session_factory, person)
    assert stored.data == {"basics": {"name": "Synthesised Person"}} and stored.photo_path == "photos/x.jpg"


async def test_the_stream_ends_with_an_error_that_says_why_and_stores_nothing(
    client, folders, session_factory, synthesis, monkeypatch
):
    prepare, run, started, gate = synthesis
    person = await prepare({"basics": {"name": "Jane Doe"}})
    monkeypatch.setattr("app.routers.profile.resolve_model", AsyncMock(return_value="m"))

    async def stream():
        async with client.stream("POST", "/api/profile/synthesize", headers=person.headers, json={"provider": "p"}) as r:
            return (await r.aread()).decode()

    task = asyncio.create_task(stream())
    try:
        await asyncio.wait_for(started.wait(), 10)
        assert (await put(client, person, "basics", {"name": "Jane Doe"}, {"name": "Changed"})).status_code == 200
    finally:
        gate.set()
    body = await asyncio.wait_for(task, 10)
    assert "event: error" in body and "was changed while this was running" in body and "event: complete" not in body
    assert (await stored_profile(session_factory, person)).data == {"basics": {"name": "Changed"}}


# --- The newest general resume ------------------------------------------------------------------------


async def test_exactly_the_newest_ready_general_resume_says_so(client, folders, session_factory, resume_stand_ins):  # noqa: F811
    person = await new_person(client, PROFILE)
    ctx = {"session_factory": session_factory}
    posting = await new_posting(client, person)
    older = await new_resume(client, person)
    await generate_resume_job(ctx, older["id"])
    newer = await new_resume(client, person)
    await generate_resume_job(ctx, newer["id"])
    targeted = await new_resume(client, person, posting)  # made last, but not a general one
    await generate_resume_job(ctx, targeted["id"], False)
    queued = await new_resume(client, person)  # the newest general one, but not ready

    listed = {r["id"]: r for r in (await client.get("/api/resumes", headers=person.headers)).json()}
    assert {i: r["newest_general"] for i, r in listed.items()} == {
        older["id"]: False, newer["id"]: True, targeted["id"]: False, queued["id"]: False,
    }
    for resume_id, flag in ((newer["id"], True), (older["id"], False), (targeted["id"], False)):
        one = await client.get(f"/api/resumes/{resume_id}", headers=person.headers)
        assert one.json()["newest_general"] is flag

    # a targeted resume whose posting was deleted looks general by its row but is not
    await client.delete(f"/api/job-postings/{posting}", headers=person.headers)
    after = {r["id"]: r["newest_general"] for r in (await client.get("/api/resumes", headers=person.headers)).json()}
    assert after[targeted["id"]] is False and after[newer["id"]] is True


async def test_no_resume_says_so_when_there_is_no_ready_general_one(client, folders, session_factory):
    person = await new_person(client, PROFILE)
    await new_resume(client, person)
    [row] = (await client.get("/api/resumes", headers=person.headers)).json()
    assert row["newest_general"] is False


# --- The site job: the profile it reads, and the photo it publishes ---------------------------------


def recording_build(inputs: list, started=None, gate=None):
    async def build(input_path):
        data = json.loads(Path(input_path).read_text())
        inputs.append(data["portfolio_data"])
        output = Path(data["output_dir"])
        if started is not None:
            started.set()
        if gate is not None:
            await gate.wait()
        output.mkdir(parents=True, exist_ok=True)
        (output / "index.html").write_text("<html></html>")

    return build


async def test_a_site_started_while_an_edit_is_saved_shows_the_edit_and_is_not_stale(
    client, folders, session_factory, monkeypatch
):
    inputs: list = []
    monkeypatch.setattr("app.worker.run_generator", recording_build(inputs))
    person = await new_person(client, PROFILE)
    site = await new_site(client, person)
    marked, go = hold_the_edit_after_it_marks(monkeypatch)

    edit = asyncio.create_task(
        client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Edited"}})
    )
    job = None
    try:
        await asyncio.wait_for(marked.wait(), 10)
        job = asyncio.create_task(generate_site_job({"session_factory": session_factory}, site["id"]))
        await asyncio.sleep(0.5)  # the job has its turn: it waits for the edit
        assert inputs == []
    finally:
        go.set()
    assert (await asyncio.wait_for(edit, 10)).status_code == 200
    await asyncio.wait_for(job, 10)

    assert [i["profile"]["title"] for i in inputs] == ["Edited"]
    assert await stale_flags(client, person, site["id"]) == ([False], False)


async def test_an_edit_during_the_build_is_not_blocked_and_marks_the_site_stale(
    client, folders, session_factory, monkeypatch
):
    inputs: list = []
    started, gate = asyncio.Event(), asyncio.Event()
    monkeypatch.setattr("app.worker.run_generator", recording_build(inputs, started, gate))
    person = await new_person(client, PROFILE)
    site = await new_site(client, person)
    job = asyncio.create_task(generate_site_job({"session_factory": session_factory}, site["id"]))
    try:
        await asyncio.wait_for(started.wait(), 10)
        edit = await asyncio.wait_for(
            client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Staff"}}), 5
        )
        assert edit.status_code == 200  # the share lock was let go before the build
    finally:
        gate.set()
    await asyncio.wait_for(job, 10)
    assert inputs[0]["profile"]["title"] == "Engineer"
    assert await stale_flags(client, person, site["id"]) == ([True], True)


@pytest.mark.parametrize("targeted", [False, True])
async def test_only_an_uploaded_photo_is_published_never_an_address_in_the_profile(
    client, folders, session_factory, monkeypatch, targeted
):
    inputs: list = []
    monkeypatch.setattr("app.worker.run_generator", recording_build(inputs))
    typed = "https://tracker.example/pixel.gif"
    person = await new_person(client, {"basics": {"name": "Jane Doe", "photo": typed}})
    site = await new_site(client, person, targeted=targeted)
    ctx = {"session_factory": session_factory}

    await generate_site_job(ctx, site["id"])
    assert inputs[-1]["profile"]["photo"] is None
    assert typed not in json.dumps(inputs[-1])

    upload = folders / "uploads" / "photos" / "me.jpg"
    upload.parent.mkdir(parents=True)
    upload.write_bytes(b"not really a jpeg")
    async with session_factory() as db:
        await db.execute(update(Profile).where(Profile.user_id == person.id).values(photo_path="photos/me.jpg"))
        await db.execute(update(Site).where(Site.id == uuid.UUID(site["id"])).values(status="queued"))  # asked for again
        await db.commit()
    await generate_site_job(ctx, site["id"])
    address = inputs[-1]["profile"]["photo"]
    assert address.startswith("profile-photo/") and typed not in json.dumps(inputs[-1])
    assert (folders / "output" / site["output_path"] / address).is_file()
    # the stored profile is not touched by any of it
    assert (await stored_profile(session_factory, person)).data["basics"]["photo"] == typed
