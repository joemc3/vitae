"""Every profile write goes through one function: it locks the row, marks resumes stale in
the same transaction and moves nothing when nothing changed. Real API and database;
the AI is a stand-in. Needs Docker. Invented data only.
"""

import asyncio
import json
import uuid
from datetime import datetime, timezone
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import func, select

from app.models.document import Document
from app.models.profile import Profile
from app.models.resume import Resume
from app.models.site import Site
from app.services import profile_service, resume_generator
from app.services.profile_synthesizer import synthesize_profile
from app.worker import generate_resume_job
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    new_site,
    session_factory,
)
from tests.integration.test_freed_username import hold_first_commit
from tests.integration.test_public_files import build_site, new_resume, resume_stand_ins  # noqa: F401

PROFILE = {
    "basics": {"name": "Jane Doe", "title": "Engineer"},
    "skills": [{"category": "Languages", "items": ["Python"]}],
    "experience": [
        {"company": "Northwind", "title": "Lead", "start_date": "2021"},
        {"company": "Northwind Inc.", "title": "Engineer", "start_date": "2017", "end_date": "2020"},
        {"company": "Fernhill", "title": "Junior", "start_date": "2015", "end_date": "2017"},
    ],
}


async def stored_profile(session_factory, person) -> Profile:
    async with session_factory() as db:
        return (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()


async def add_resume(session_factory, person, status="ready", stale=False) -> uuid.UUID:
    profile = await stored_profile(session_factory, person)
    async with session_factory() as db:
        resume = Resume(
            user_id=person.id, profile_id=profile.id, theme="plain", page_target=1, status=status, stale=stale
        )
        db.add(resume)
        await db.commit()
        return resume.id


async def stale_of(session_factory, ids) -> dict:
    async with session_factory() as db:
        rows = (await db.execute(select(Resume.id, Resume.stale).where(Resume.id.in_(ids)))).all()
        return {row.id: row.stale for row in rows}


# --- The answers carry the grouping ---------------------------------------------------


async def test_every_profile_answer_carries_the_groups(client, folders, session_factory):
    person = await new_person(client, PROFILE)
    expected = [[0, 1], [2]]  # Northwind and "Northwind Inc." are one company; the current one first

    got = await client.get("/api/profile", headers=person.headers)
    assert got.json()["experience_groups"] == expected
    put = await client.put("/api/profile", headers=person.headers, json=PROFILE)
    assert put.json()["experience_groups"] == expected
    patched = await client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Staff"}})
    assert patched.json()["experience_groups"] == expected
    saved = await client.put(
        "/api/profile/sections/basics",
        headers=person.headers,
        json={"base": {"name": "Jane Doe", "title": "Staff"}, "value": {"name": "Jane D"}},
    )
    assert saved.json()["experience_groups"] == expected


async def test_a_profile_without_work_entries_has_no_groups(client, folders):
    person = await new_person(client)
    assert (await client.get("/api/profile", headers=person.headers)).json()["experience_groups"] == []


async def test_grouping_by_hand_is_kept_and_decides_alone(client, folders, session_factory):
    person = await new_person(client, PROFILE)
    experience = (await client.get("/api/profile", headers=person.headers)).json()["data"]["experience"]
    base = [{k: v for k, v in e.items() if v is not None} for e in experience]
    value = [dict(base[0], employer_group="g1"), dict(base[1], employer_group="g2"), base[2]]

    saved = await client.put(
        "/api/profile/sections/experience", headers=person.headers, json={"base": base, "value": value}
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["experience_groups"] == [[0], [1], [2]]
    assert (await stored_profile(session_factory, person)).data["experience"][0]["employer_group"] == "g1"

    together = [dict(value[0], employer_group="g"), dict(value[1], employer_group="g"), value[2]]
    again = await client.put(
        "/api/profile/sections/experience", headers=person.headers, json={"base": value, "value": together}
    )
    assert again.json()["experience_groups"] == [[0, 1], [2]]


async def test_a_group_longer_than_64_characters_is_refused(client, folders):
    person = await new_person(client, PROFILE)
    entry = {"company": "A", "title": "B", "employer_group": "x" * 65}
    answer = await client.put("/api/profile", headers=person.headers, json={"experience": [entry]})
    assert answer.status_code == 422


async def test_a_stored_profile_without_the_field_reads_back_unchanged(client, folders, session_factory):
    person = await new_person(client, None)
    raw = {
        "basics": {"name": "Old Profile"},
        "experience": [{"company": "Acme", "title": "Dev", "highlights": ["Did things."]}],
        "projects": [{"name": "Thing"}],
    }
    async with session_factory() as db:
        db.add(Profile(user_id=person.id, data=raw))
        await db.commit()
    before = await stored_profile(session_factory, person)

    got = (await client.get("/api/profile", headers=person.headers)).json()
    assert got["data"]["experience"][0]["employer_group"] is None
    assert got["experience_groups"] == [[0]]
    # What the page sends back (nulls and all) changes nothing: not the data, not the date.
    assert (await client.put("/api/profile", headers=person.headers, json=got["data"])).status_code == 200
    after = await stored_profile(session_factory, person)
    assert after.data == raw
    assert after.updated_at == before.updated_at


# --- A save that changes nothing changes nothing ----------------------------------------


async def test_a_save_that_changes_nothing_does_not_move_updated_at_or_mark_resumes(
    client, folders, session_factory
):
    person = await new_person(client, PROFILE)
    resume = await add_resume(session_factory, person)
    before = await stored_profile(session_factory, person)

    for call in (
        lambda: client.put("/api/profile", headers=person.headers, json=PROFILE),
        lambda: client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Engineer"}}),
        lambda: client.put(
            "/api/profile/sections/skills",
            headers=person.headers,
            json={"base": PROFILE["skills"], "value": PROFILE["skills"]},
        ),
    ):
        assert (await call()).status_code == 200
    after = await stored_profile(session_factory, person)
    assert after.updated_at == before.updated_at
    assert await stale_of(session_factory, [resume]) == {resume: False}

    await client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Staff"}})
    assert (await stored_profile(session_factory, person)).updated_at > before.updated_at
    assert await stale_of(session_factory, [resume]) == {resume: True}


async def test_a_refused_save_marks_nothing(client, folders, session_factory):
    person = await new_person(client, PROFILE)
    resume = await add_resume(session_factory, person)
    refused = await client.put(
        "/api/profile/sections/basics",
        headers=person.headers,
        json={"base": {"name": "Somebody Else"}, "value": {"name": "New"}},
    )
    assert refused.status_code == 409
    assert await stale_of(session_factory, [resume]) == {resume: False}
    assert (await stored_profile(session_factory, person)).data["basics"] == PROFILE["basics"]


# --- Resumes ----------------------------------------------------------------------------


async def test_a_change_marks_the_resumes_made_before_it_but_not_one_still_queued(
    client, folders, session_factory
):
    person = await new_person(client, PROFILE)
    ready = await add_resume(session_factory, person, "ready")
    failed = await add_resume(session_factory, person, "failed")
    queued = await add_resume(session_factory, person, "queued")
    working = await add_resume(session_factory, person, "tailoring")

    await client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Staff"}})

    assert await stale_of(session_factory, [ready, failed, queued, working]) == {
        ready: True,
        failed: True,
        queued: False,  # it will read the new profile
        working: True,
    }
    listed = {r["id"]: r["stale"] for r in (await client.get("/api/resumes", headers=person.headers)).json()}
    assert listed[str(ready)] is True and listed[str(queued)] is False


async def test_the_worker_clears_the_mark_when_it_starts_and_a_change_while_it_works_sets_it_again(
    client, folders, session_factory, resume_stand_ins  # noqa: F811
):
    model_called, gate = resume_stand_ins
    person = await new_person(client, PROFILE)
    resume = await new_resume(client, person)
    resume_id = uuid.UUID(resume["id"])
    async with session_factory() as db:  # as an earlier change would have left it
        row = await db.get(Resume, resume_id)
        row.stale = True
        await db.commit()

    ctx = {"session_factory": session_factory}
    gate.clear()
    job = asyncio.create_task(generate_resume_job(ctx, resume["id"], True))
    try:
        await asyncio.wait_for(model_called.wait(), 10)
        # Released in the finally below: a failing assertion must fail the test, not hang it.
        assert await stale_of(session_factory, [resume_id]) == {resume_id: False}
        await client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Staff"}})
    finally:
        gate.set()
    await asyncio.wait_for(job, 10)

    [row] = (await client.get("/api/resumes", headers=person.headers)).json()
    assert row["status"] == "ready" and row["stale"] is True


async def test_a_resume_made_after_the_last_change_is_not_stale(
    client, folders, session_factory, resume_stand_ins  # noqa: F811
):
    person = await new_person(client, PROFILE)
    await client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Staff"}})
    resume = await new_resume(client, person)
    await generate_resume_job({"session_factory": session_factory}, resume["id"], True)
    [row] = (await client.get("/api/resumes", headers=person.headers)).json()
    assert (row["status"], row["stale"]) == ("ready", False)


# --- The first synthesis ----------------------------------------------------------------


async def test_the_first_synthesis_creates_the_profile_and_a_changing_one_marks_resumes(
    client, folders, session_factory, monkeypatch
):
    person = await new_person(client, None)
    async with session_factory() as db:
        db.add(
            Document(
                user_id=person.id, filename="cv.txt", content_type="text/plain", file_path="x",
                file_size=1, parsed_text="Jane Doe, engineer.", status="completed",
            )
        )
        await db.commit()
    reply = json.dumps({"basics": {"name": "Jane Doe"}, "experience": [{"company": "A", "title": "T", "employer_group": "x"}]})
    monkeypatch.setattr("app.services.llm_service.complete", AsyncMock(return_value=reply))

    async with session_factory() as db:
        data, profile = await synthesize_profile(db, person.id, "m", "Focus on code")
    stored = await stored_profile(session_factory, person)
    assert stored.id == profile.id and stored.guidance == "Focus on code" and stored.generated_at is not None
    # What the model puts in the field is not kept: grouping by hand starts again with a new profile.
    assert "employer_group" not in stored.data["experience"][0]

    resume = await add_resume(session_factory, person)
    async with session_factory() as db:  # the same answer again: the profile is what it was
        await synthesize_profile(db, person.id, "m", None)
    assert await stale_of(session_factory, [resume]) == {resume: False}

    other = json.dumps({"basics": {"name": "Jane Q. Doe"}})
    monkeypatch.setattr("app.services.llm_service.complete", AsyncMock(return_value=other))
    async with session_factory() as db:
        await synthesize_profile(db, person.id, "m", None)
    assert await stale_of(session_factory, [resume]) == {resume: True}


# --- Two saves at the same moment -------------------------------------------------------


async def test_a_save_waits_for_a_write_in_progress_and_then_builds_on_it(client, folders, session_factory):
    """The row is locked: the second save reads what the first wrote, not what was there before."""
    person = await new_person(client, PROFILE)
    async with session_factory() as first, session_factory() as second:
        held = await profile_service._lock_profile(first, person.id)  # a write is in progress
        saving = asyncio.create_task(
            profile_service.save_section(
                second, person.id, "skills", PROFILE["skills"], [{"category": "Tools", "items": ["Docker"]}]
            )
        )
        await asyncio.sleep(0.5)
        assert not saving.done(), "the second save did not wait for the first"

        held.data = {**held.data, "basics": {"name": "Jane Doe", "title": "Staff"}}
        await first.commit()
        await asyncio.wait_for(saving, 10)

    data = (await stored_profile(session_factory, person)).data
    assert data["basics"]["title"] == "Staff"  # the first save is not lost
    assert data["skills"] == [{"category": "Tools", "items": ["Docker"]}]


async def test_saves_at_the_same_moment_on_different_sections_lose_nothing(client, folders, session_factory):
    person = await new_person(client, PROFILE)
    sections = {
        "basics": lambda i: {"name": f"Name {i}"},
        "skills": lambda i: [{"category": f"Category {i}", "items": ["x"]}],
        "projects": lambda i: [{"name": f"Project {i}"}],
        "awards": lambda i: [{"title": f"Award {i}"}],
    }
    base = {s: PROFILE.get(s) for s in sections}
    for round_ in range(8):
        answers = await asyncio.gather(
            *(
                client.put(
                    f"/api/profile/sections/{section}",
                    headers=person.headers,
                    json={"base": base[section], "value": make(round_)},
                )
                for section, make in sections.items()
            )
        )
        assert [a.status_code for a in answers] == [200] * len(sections), [a.text for a in answers]
        base = {s: make(round_) for s, make in sections.items()}
        data = (await stored_profile(session_factory, person)).data
        for section, make in sections.items():
            assert data[section] == make(round_), (round_, section)
        assert data["experience"] == PROFILE["experience"]  # untouched


async def test_two_saves_of_the_same_section_end_as_one_saved_and_one_conflict(client, folders, session_factory):
    person = await new_person(client, PROFILE)
    old = PROFILE["basics"]
    answers = await asyncio.gather(
        *(
            client.put(
                "/api/profile/sections/basics",
                headers=person.headers,
                json={"base": old, "value": {"name": name}},
            )
            for name in ("First", "Second")
        )
    )
    assert sorted(a.status_code for a in answers) == [200, 409]
    stored = (await stored_profile(session_factory, person)).data["basics"]
    assert stored in ({"name": "First"}, {"name": "Second"})


async def test_the_first_writes_of_a_new_profile_at_the_same_moment_make_one_profile(client, folders, session_factory):
    person = await new_person(client, None)
    answers = await asyncio.gather(
        *(client.put("/api/profile", headers=person.headers, json={"basics": {"name": f"N{i}"}}) for i in range(4))
    )
    assert [a.status_code for a in answers] == [200] * 4
    async with session_factory() as db:
        assert len((await db.execute(select(Profile).where(Profile.user_id == person.id))).scalars().all()) == 1


# --- The section endpoint ---------------------------------------------------------------


async def test_a_section_is_saved_when_the_page_had_the_stored_one(client, folders, session_factory):
    person = await new_person(client, PROFILE)
    value = [{"category": "Tools", "items": ["Docker"]}]
    saved = await client.put(
        "/api/profile/sections/skills", headers=person.headers, json={"base": PROFILE["skills"], "value": value}
    )
    assert saved.status_code == 200
    assert saved.json()["data"]["skills"][0]["category"] == "Tools"
    assert (await stored_profile(session_factory, person)).data["skills"] == value


async def test_saving_again_after_a_lost_answer_is_a_success(client, folders):
    person = await new_person(client, PROFILE)
    body = {"base": PROFILE["skills"], "value": [{"category": "Tools", "items": ["Docker"]}]}
    first = await client.put("/api/profile/sections/skills", headers=person.headers, json=body)
    second = await client.put("/api/profile/sections/skills", headers=person.headers, json=body)
    assert (first.status_code, second.status_code) == (200, 200)
    assert second.json()["data"]["skills"][0]["category"] == "Tools"


async def test_a_section_changed_elsewhere_is_a_conflict_and_nothing_is_written(client, folders, session_factory):
    person = await new_person(client, PROFILE)
    await client.patch("/api/profile", headers=person.headers, json={"skills": [{"category": "Other", "items": ["Go"]}]})
    before = await stored_profile(session_factory, person)

    refused = await client.put(
        "/api/profile/sections/skills",
        headers=person.headers,
        json={"base": PROFILE["skills"], "value": [{"category": "Mine", "items": ["x"]}]},
    )
    assert refused.status_code == 409
    assert refused.json()["detail"] == "This section was changed somewhere else since you opened it. Nothing was saved."
    assert (await stored_profile(session_factory, person)).data == before.data


async def test_missing_null_and_empty_are_equal_when_compared(client, folders, session_factory):
    person = await new_person(client, PROFILE)  # no certifications stored at all
    for base in (None, []):
        saved = await client.put(
            "/api/profile/sections/certifications",
            headers=person.headers,
            json={"base": base, "value": [{"name": "Cloud Practitioner"}]},
        )
        assert saved.status_code == 200, base
        # put back for the next round
        await client.put(
            "/api/profile/sections/certifications",
            headers=person.headers,
            json={"base": [{"name": "Cloud Practitioner"}], "value": None},
        )
    assert (await stored_profile(session_factory, person)).data.get("certifications") in (None, [])
    # An entry with nothing in it is an entry (it can be removed), so it is not "no entries".
    other = await client.put(
        "/api/profile/sections/certifications",
        headers=person.headers,
        json={"base": [{"name": None}], "value": [{"name": "Cloud Practitioner"}]},
    )
    assert other.status_code == 409


async def test_empty_fields_inside_entries_compare_equal_to_missing_ones(client, folders):
    person = await new_person(client, {"projects": [{"name": "Thing"}]})
    saved = await client.put(
        "/api/profile/sections/projects",
        headers=person.headers,
        json={"base": [{"name": "Thing", "technologies": [], "role": None}], "value": [{"name": "Thing", "role": "Author"}]},
    )
    assert saved.status_code == 200


async def test_the_section_endpoint_refusals(client, folders):
    person = await new_person(client, PROFILE)
    none_yet = await new_person(client, None)
    body = {"base": None, "value": []}

    assert (await client.put("/api/profile/sections/skills", headers=none_yet.headers, json=body)).status_code == 404
    assert (await client.put("/api/profile/sections/unknown", headers=person.headers, json=body)).status_code == 422
    assert (await client.put("/api/profile/sections/skills", headers=person.headers, json={"base": None, "value": "text"})).status_code == 422
    assert (await client.put("/api/profile/sections/basics", headers=person.headers, json={"base": None, "value": [1]})).status_code == 422
    assert (await client.put("/api/profile/sections/skills", headers=person.headers, json=[1])).status_code == 422
    assert (await client.put("/api/profile/sections/skills", json=body)).status_code in (401, 403)
    # what is refused is never echoed back
    refused = await client.put(
        "/api/profile/sections/skills", headers=person.headers, json={"base": None, "value": [{"category": ["secret text"]}]}
    )
    assert refused.status_code == 422 and "secret text" not in refused.text


# --- When a change is dated ---------------------------------------------------------------


async def test_a_synthesis_that_ends_after_a_site_was_built_makes_the_site_stale(
    client, folders, session_factory, monkeypatch
):
    """The synthesis opened its transaction before the site was built; the new profile is dated when written."""
    person = await new_person(client)
    site = await new_site(client, person)
    async with session_factory() as db:
        db.add(
            Document(
                user_id=person.id, filename="cv.txt", content_type="text/plain", file_path="x",
                file_size=1, parsed_text="Jane Doe, engineer.", status="completed",
            )
        )
        await db.commit()
    started, gate = asyncio.Event(), asyncio.Event()

    async def complete(*args, **kwargs):
        started.set()
        await gate.wait()
        return json.dumps({"basics": {"name": "Jane Q. Doe"}})

    monkeypatch.setattr("app.services.llm_service.complete", complete)

    async def synthesise():
        async with session_factory() as db:
            await synthesize_profile(db, person.id, "m", None)

    task = asyncio.create_task(synthesise())
    try:
        await asyncio.wait_for(started.wait(), 10)
        # Built while the AI works: it shows the old profile.
        await build_site({"session_factory": session_factory}, site, monkeypatch)
    finally:
        gate.set()
    await asyncio.wait_for(task, 10)

    [row] = (await client.get("/api/sites", headers=person.headers)).json()
    assert row["status"] == "ready" and row["stale"] is True


async def test_a_save_that_waited_for_the_lock_is_dated_after_the_save_it_waited_for(
    client, folders, session_factory
):
    person = await new_person(client, PROFILE)
    async with session_factory() as first, session_factory() as second:
        await profile_service._lock_profile(first, person.id)
        later = asyncio.create_task(profile_service.patch_profile(second, person.id, {"basics": {"title": "Late"}}))
        await asyncio.sleep(0.3)
        assert not later.done()
        released = (await first.execute(select(func.clock_timestamp()))).scalar_one()
        await first.commit()
        saved = await asyncio.wait_for(later, 10)
    assert saved.updated_at > released


async def test_the_first_profile_is_dated_when_it_is_written(client, folders, session_factory):
    person = await new_person(client, None)
    async with session_factory() as db:
        await db.execute(select(1))  # the transaction starts here, as a synthesis's does
        await asyncio.sleep(0.2)
        before = (await db.execute(select(func.clock_timestamp()))).scalar_one()
        profile = await profile_service.update_profile(db, person.id, {"basics": {"name": "J"}})
    assert profile.updated_at > before


# --- A resume that is claimed while an edit is being made ------------------------------------


def hold_the_edit_after_it_marks(monkeypatch):
    """Stops a profile edit between its marking UPDATE and its COMMIT, until `go` is set."""
    marked, go = asyncio.Event(), asyncio.Event()
    real = profile_service.mark_resumes_stale

    async def mark(db, user_id):
        await real(db, user_id)
        marked.set()
        await go.wait()

    monkeypatch.setattr(profile_service, "mark_resumes_stale", mark)
    return marked, go


def record_the_profile_titles_used(monkeypatch):
    from app import worker

    titles, real = [], worker.build_general_prompt
    monkeypatch.setattr(
        worker, "build_general_prompt", lambda data, pages: titles.append(data["basics"]["title"]) or real(data, pages)
    )
    return titles


@pytest.mark.parametrize("status, stale", [("queued", False), ("queued", True), ("tailoring", True)])
async def test_a_resume_the_worker_starts_on_while_an_edit_is_made_reads_the_edit_and_is_not_stale(
    client, folders, session_factory, resume_stand_ins, monkeypatch, status, stale  # noqa: F811
):
    person = await new_person(client, PROFILE)
    resume = await new_resume(client, person)
    resume_id = uuid.UUID(resume["id"])
    async with session_factory() as db:  # a row the edit's marking would skip
        row = await db.get(Resume, resume_id)
        row.status, row.stale = status, stale
        await db.commit()
    titles = record_the_profile_titles_used(monkeypatch)
    marked, go = hold_the_edit_after_it_marks(monkeypatch)

    edit = asyncio.create_task(
        client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Edited"}})
    )
    job = None
    try:
        await asyncio.wait_for(marked.wait(), 10)
        job = asyncio.create_task(generate_resume_job({"session_factory": session_factory}, resume["id"], True))
        await asyncio.sleep(0.5)  # the worker has its turn: it waits for the edit
    finally:
        go.set()
    assert (await asyncio.wait_for(edit, 10)).status_code == 200
    await asyncio.wait_for(job, 10)

    [row] = (await client.get("/api/resumes", headers=person.headers)).json()
    assert titles == ["Edited"]
    assert (row["status"], row["stale"]) == ("ready", False)


async def test_an_edit_during_the_ai_call_is_not_blocked_and_marks_the_resume(
    client, folders, session_factory, resume_stand_ins  # noqa: F811
):
    model_called, gate = resume_stand_ins
    person = await new_person(client, PROFILE)
    resume = await new_resume(client, person)
    gate.clear()
    job = asyncio.create_task(generate_resume_job({"session_factory": session_factory}, resume["id"], True))
    try:
        await asyncio.wait_for(model_called.wait(), 10)
        edit = await asyncio.wait_for(
            client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Staff"}}), 5
        )
        assert edit.status_code == 200
    finally:
        gate.set()
    await asyncio.wait_for(job, 10)
    [row] = (await client.get("/api/resumes", headers=person.headers)).json()
    assert (row["status"], row["stale"]) == ("ready", True)


# --- The section body ------------------------------------------------------------------------


@pytest.mark.parametrize("body", [{"base": [{"company": "Acme"}]}, {"value": []}, {}, {"base": [], "valeu": []}])
async def test_a_section_save_needs_both_base_and_value_and_writes_nothing_without(
    client, folders, session_factory, body
):
    experience = [{"company": "Acme", "title": "Lead"}]
    person = await new_person(client, {"basics": {"name": "J"}, "experience": experience})
    before = await stored_profile(session_factory, person)
    answer = await client.put("/api/profile/sections/experience", headers=person.headers, json=body)
    assert answer.status_code == 422
    after = await stored_profile(session_factory, person)
    assert after.data == before.data and after.updated_at == before.updated_at


async def test_an_explicit_null_value_still_empties_a_section(client, folders, session_factory):
    experience = [{"company": "Acme", "title": "Lead"}]
    person = await new_person(client, {"basics": {"name": "J"}, "experience": experience})
    answer = await client.put(
        "/api/profile/sections/experience", headers=person.headers, json={"base": experience, "value": None}
    )
    assert answer.status_code == 200
    assert not (await stored_profile(session_factory, person)).data.get("experience")


# --- What the other tests of this file did not prove ----------------------------------------


async def test_the_profile_change_and_the_marking_are_one_transaction(
    client, folders, session_factory, monkeypatch
):
    person = await new_person(client, PROFILE)
    resume = await add_resume(session_factory, person)
    marked, go = hold_the_edit_after_it_marks(monkeypatch)

    edit = asyncio.create_task(
        client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Staff"}})
    )
    try:
        await asyncio.wait_for(marked.wait(), 10)
        # Seen from outside, both or neither: a profile already changed with its resume unmarked is the fault.
        title = (await stored_profile(session_factory, person)).data["basics"]["title"]
        stale = (await stale_of(session_factory, [resume]))[resume]
        assert (title == "Staff") == stale
    finally:
        go.set()
    await asyncio.wait_for(edit, 10)
    assert await stale_of(session_factory, [resume]) == {resume: True}


async def test_a_hand_made_group_reaches_the_resume_the_worker_makes(
    client, folders, session_factory, resume_stand_ins, monkeypatch  # noqa: F811
):
    """Real HTML, only the PDF is a stand-in: the worker hands the profile's work entries to the page."""
    person = await new_person(
        client,
        {
            "basics": {"name": "Jane Doe"},
            "experience": [
                {"company": "Alpha Works", "title": "Lead", "start_date": "2020", "employer_group": "mine"},
                {"company": "Beta Labs", "title": "Engineer", "start_date": "2015", "end_date": "2020", "employer_group": "mine"},
            ],
        },
    )
    content = {
        "summary": "A summary.",
        "skills": [],
        "experience": [
            {"company": "Alpha Works", "title": "Lead", "start_date": "2020", "highlights": ["Led a team."]},
            {"company": "Beta Labs", "title": "Engineer", "start_date": "2015", "end_date": "2020", "highlights": ["Built."]},
        ],
    }
    monkeypatch.setattr("app.services.llm_service.complete", AsyncMock(return_value=json.dumps(content)))
    monkeypatch.setattr("app.worker.render_resume_html", resume_generator.render_resume_html)
    pages = []
    monkeypatch.setattr("app.worker.render_pdf", lambda html: pages.append(html) or b"%PDF-1")

    resume = await new_resume(client, person)
    await generate_resume_job({"session_factory": session_factory}, resume["id"], True)

    assert pages and pages[-1].count('class="employer-name"') == 1  # two employers, shown as one by hand


async def test_two_first_writes_that_really_collide_both_succeed_and_make_one_profile(
    client, folders, session_factory, monkeypatch
):
    person = await new_person(client, None)
    hold_first_commit(monkeypatch, 2)  # both have seen "no profile" and both write

    async def write(name):
        async with session_factory() as db:
            return await profile_service.update_profile(db, person.id, {"basics": {"name": name}})

    results = await asyncio.wait_for(asyncio.gather(write("a"), write("b"), return_exceptions=True), 20)
    assert all(isinstance(r, Profile) for r in results), results
    async with session_factory() as db:
        assert len((await db.execute(select(Profile).where(Profile.user_id == person.id))).scalars().all()) == 1


async def test_a_synthesis_that_returns_the_same_profile_does_not_move_updated_at(
    client, folders, session_factory
):
    person = await new_person(client, PROFILE)
    resume = await add_resume(session_factory, person)
    before = await stored_profile(session_factory, person)
    async with session_factory() as db:
        again = await profile_service.replace_generated(
            db, person.id, PROFILE, "New guidance", datetime.now(timezone.utc)
        )
    assert again.guidance == "New guidance" and again.generated_at is not None
    assert again.updated_at == before.updated_at
    assert await stale_of(session_factory, [resume]) == {resume: False}


async def test_a_session_that_read_the_profile_earlier_builds_on_what_was_committed_since(
    client, folders, session_factory
):
    person = await new_person(client, PROFILE)
    async with session_factory() as old_reader:
        await profile_service.get_profile(old_reader, person.id)  # the row is now in this session
        async with session_factory() as other:
            await profile_service.patch_profile(other, person.id, {"basics": {"title": "Staff"}})
        await profile_service.patch_profile(old_reader, person.id, {"skills": []})
    data = (await stored_profile(session_factory, person)).data
    assert data["basics"]["title"] == "Staff" and data["skills"] == []
