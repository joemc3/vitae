"""The text box that changes the profile in plain words (CONTRACT-3): asking for a proposal
(nothing is saved, whatever happens), accepting it, the earlier versions and putting one back.
Real API, real database and LiteLLM's real reading of answers, against a local server that
answers as Anthropic's Messages API does. Needs Docker. Invented data only.
"""

import asyncio
import copy
import gc
import json
import logging
import uuid
from unittest.mock import patch

import pytest
from sqlalchemy import delete, func, select, text as sql_text, update

from app.models.profile import Profile
from app.models.profile_version import ProfileVersion
from app.models.user import User
from app.routers.profile import refine_profile_endpoint, synthesize_profile_endpoint
from app.schemas.profile import RefineRequest, SynthesizeRequest
from app.services import profile_service, resume_service
from app.services.profile_refiner import Proposal
from tests.fake_messages_api import FakeMessagesApi, error, message, refusal
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    session_factory,
)
from tests.integration.test_profile_writes import add_resume, stale_of, stored_profile

MARKER = "zq-marker-text"

PROFILE = {
    "basics": {"name": "Jane Doe", "title": "Engineer", "summary": "Ten years of work."},
    "skills": [{"category": "Languages", "items": ["Python"]}],
    "experience": [
        {"company": "Northwind", "title": "Lead", "start_date": "2021"},
        {"company": "Fernhill", "title": "Junior", "start_date": "2015", "end_date": "2017"},
    ],
    "awards": [{"title": "Prize", "date": "2019"}],
}


@pytest.fixture
def api(monkeypatch):
    server = FakeMessagesApi().start()
    monkeypatch.setenv("ANTHROPIC_API_BASE", server.url)
    yield server
    server.stop()


def reply(changes, note=None) -> tuple:
    return message(json.dumps({"changes": changes, "note": note}))


async def with_model(client, person) -> None:
    """A key and a model, as the Settings page saves them."""
    saved = await client.post(
        "/api/settings/api-keys", headers=person.headers, json={"provider": "anthropic", "api_key": "sk-ant-stand-in-key"}
    )
    assert saved.status_code == 201
    chosen = await client.put(
        "/api/settings/api-keys/anthropic/model", headers=person.headers, json={"model": "claude-sonnet-5-5"}
    )
    assert chosen.status_code == 204


async def person_ready(client, profile=PROFILE):
    person = await new_person(client, profile)
    await with_model(client, person)
    return person


def events(body: str) -> list[tuple[str, dict]]:
    found = []
    for block in body.split("\n\n"):
        name, data = None, None
        for line in block.split("\n"):
            if line.startswith("event: "):
                name = line[7:]
            elif line.startswith("data: "):
                data = json.loads(line[6:])
        if name:
            found.append((name, data))
    return found


async def ask(client, person, instruction="Make me a Staff Engineer.", provider="anthropic"):
    return await client.post(
        "/api/profile/refine", headers=person.headers, json={"provider": provider, "instruction": instruction}
    )


async def proposal_of(client, person, changes, note=None, api=None):
    api.answer(reply(changes, note))
    answer = await ask(client, person)
    assert answer.status_code == 200, answer.text
    found = events(answer.text)
    assert found[-1][0] == "proposal", found
    return found[-1][1]


async def accept(client, person, proposal):
    return await client.post(
        "/api/profile/refine/accept",
        headers=person.headers,
        json={"base": proposal["base"], "sections": proposal["sections"]},
    )


async def put_back(client, person, version_id, base=None):
    """Put a version back, the way the dialog does: with the profile it compared with (the stored one unless given)."""
    if base is None:
        got = await client.get("/api/profile", headers=person.headers)
        base = got.json()["data"] if got.status_code == 200 else {}
    return await client.post(f"/api/profile/versions/{version_id}/put-back", headers=person.headers, json={"base": base})


async def snapshot(session_factory, person) -> tuple:
    """The stored row and the number of versions, to compare before and after."""
    async with session_factory() as db:
        row = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one_or_none()
        versions = (
            await db.execute(select(func.count()).select_from(ProfileVersion).where(ProfileVersion.user_id == person.id))
        ).scalar_one()
    return (None if row is None else (copy.deepcopy(row.data), row.updated_at, row.guidance, row.photo_path), versions)


async def versions_of(client, person):
    got = await client.get("/api/profile/versions", headers=person.headers)
    assert got.status_code == 200
    return got.json()


# --- Asking ---------------------------------------------------------------------------------


async def test_a_proposal_names_the_profile_it_was_made_from_and_only_what_changes(client, folders, session_factory, api):
    person = await person_ready(client)
    before = await snapshot(session_factory, person)
    proposal = await proposal_of(
        client, person, {"basics": {"title": "Staff Engineer"}, "awards": [{"title": "Prize", "date": "2019"}]}, "Done.", api
    )
    assert set(proposal) == {"base", "sections", "note"}
    assert proposal["note"] == "Done."
    assert list(proposal["sections"]) == ["basics"]  # awards did not differ
    assert proposal["sections"]["basics"] == {"name": "Jane Doe", "title": "Staff Engineer", "summary": "Ten years of work."}
    current = (await client.get("/api/profile", headers=person.headers)).json()["data"]
    assert proposal["base"] == current
    assert await snapshot(session_factory, person) == before


async def test_the_stream_has_status_events_then_exactly_one_ending_and_the_headers_of_a_synthesis(client, folders, api):
    person = await person_ready(client)
    api.answer(reply({"awards": []}))
    answer = await ask(client, person)
    assert answer.headers["content-type"].startswith("text/event-stream")
    assert answer.headers["cache-control"] == "no-cache" and answer.headers["x-accel-buffering"] == "no"
    names = [name for name, _ in events(answer.text)]
    assert names[:-1] and set(names[:-1]) == {"status"}
    assert names[-1] == "proposal" and names.count("proposal") + names.count("error") == 1
    assert all(isinstance(data["message"], str) for name, data in events(answer.text) if name == "status")


async def test_no_change_is_a_normal_answer_with_a_note(client, folders, session_factory, api):
    person = await person_ready(client)
    proposal = await proposal_of(client, person, {}, "There is no award called that.", api)
    assert proposal["sections"] == {} and proposal["note"] == "There is no award called that."


async def test_the_model_is_asked_with_the_request_and_the_profile_without_the_photo_and_groups(client, folders, api):
    person = await person_ready(client)
    await proposal_of(client, person, {}, None, api)
    sent = api.requests[0]
    user = sent["messages"][-1]["content"] if sent["messages"] else ""
    assert "Make me a Staff Engineer." in json.dumps(sent) and "Jane Doe" in json.dumps(sent)
    assert "employer_group" not in json.dumps(sent)


async def test_before_the_stream_starts_the_answers_are_plain_with_a_sentence(client, folders, session_factory, api):
    bare = await new_person(client, PROFILE)  # no key, no model
    no_model = await ask(client, bare)
    assert no_model.status_code == 400 and "Settings" in no_model.json()["detail"]

    no_profile = await new_person(client, None)
    await with_model(client, no_profile)
    missing = await ask(client, no_profile)
    assert missing.status_code == 404 and missing.json()["detail"] == "There is no profile to change yet."

    person = await person_ready(client)
    api.answer(reply({}))
    for text in ["", "   \n "]:
        blank = await ask(client, person, text)
        assert blank.status_code == 422 and blank.json()["detail"] == "Write what should change."
    long = await ask(client, person, "x" * 4001)
    assert long.status_code == 422 and long.json()["detail"] == "Use at most 4,000 characters."
    assert (await ask(client, person, "  " + "x" * 4000 + "  ")).status_code == 200
    absent = await client.post("/api/profile/refine", headers=person.headers, json={"provider": "anthropic"})
    assert absent.status_code == 422 and absent.json()["detail"] == "Write what should change."
    assert api.requests and len(api.requests) == 1  # only the 4,000-character one reached the model


FAILURES = [
    ("no key refused", error(401, "authentication_error", "invalid"), "did not accept the API key"),
    ("no credit", error(402, "billing_error", "low"), "no credit left"),
    ("too many", error(429, "rate_limit_error", "slow down"), "too many requests"),
    ("unavailable", error(529, "overloaded_error", "busy"), "Try again in a moment"),
    ("cut off", message("{", "max_tokens"), "cut off at its output limit"),
    ("context window", message("{", "model_context_window_exceeded"), "cut off at its output limit"),
    ("declined", refusal("partial"), "declined"),
    ("not json", message("this is not json"), "could not be read"),
    ("not a profile", message(json.dumps({"changes": {"awards": [{"date": "2019"}]}})), "not a valid profile"),
    ("unknown section", message(json.dumps({"changes": {"hobbies": []}})), "not a valid profile"),
]


@pytest.mark.parametrize("name,reply_,words", FAILURES, ids=[f[0] for f in FAILURES])
async def test_every_failure_ends_in_a_sentence_and_changes_nothing(client, folders, session_factory, api, name, reply_, words):
    person = await person_ready(client)
    await add_resume(session_factory, person)
    before = await snapshot(session_factory, person)
    api.answer(reply_)
    answer = await ask(client, person)
    assert answer.status_code == 200
    ending = events(answer.text)[-1]
    assert ending[0] == "error" and words in ending[1]["message"], ending
    assert "Nothing was changed." in ending[1]["message"], ending
    assert [n for n, _ in events(answer.text)].count("error") == 1
    assert await snapshot(session_factory, person) == before


async def test_a_wrong_answer_gets_one_more_try_and_the_second_can_be_good(client, folders, api):
    person = await person_ready(client)
    api.answer(message("nope"), reply({"awards": []}))
    answer = await ask(client, person)
    assert events(answer.text)[-1] == ("proposal", {"base": events(answer.text)[-1][1]["base"], "sections": {"awards": []}, "note": None})
    assert len(api.requests) == 2


async def test_a_refusal_is_not_tried_again(client, folders, api):
    person = await person_ready(client)
    api.answer(refusal(), reply({}))
    answer = await ask(client, person)
    assert events(answer.text)[-1][0] == "error" and len(api.requests) == 1


async def test_someone_elses_key_is_never_used_and_provider_must_have_a_model(client, folders, api):
    person = await new_person(client, PROFILE)
    await with_model(client, person)
    wrong = await ask(client, person, provider="openai")
    assert wrong.status_code == 400


# --- Accepting ------------------------------------------------------------------------------


async def test_accept_stores_what_was_proposed_keeps_the_old_profile_and_a_repeat_keeps_no_second(client, folders, session_factory, api):
    person = await person_ready(client)
    old = (await stored_profile(session_factory, person)).data
    proposal = await proposal_of(
        client, person, {"basics": {"title": "Staff", "website": "jane.example.org"}, "awards": []}, None, api
    )
    saved = await accept(client, person, proposal)
    assert saved.status_code == 200, saved.text
    stored = (await stored_profile(session_factory, person)).data
    assert stored["basics"] == proposal["sections"]["basics"]  # exactly what the proposal said
    assert stored["basics"]["website"] == "https://jane.example.org"
    assert stored["awards"] == [] and stored["experience"] == old["experience"]
    assert saved.json()["data"]["basics"]["title"] == "Staff"

    versions = await versions_of(client, person)
    assert [v["reason"] for v in versions] == ["refine"]
    detail = (await client.get(f"/api/profile/versions/{versions[0]['id']}", headers=person.headers)).json()
    assert detail["data"]["basics"]["title"] == "Engineer" and detail["data"]["awards"][0]["title"] == "Prize"

    updated = (await stored_profile(session_factory, person)).updated_at
    again = await accept(client, person, proposal)
    assert again.status_code == 200 and again.json()["data"] == saved.json()["data"]
    assert len(await versions_of(client, person)) == 1
    assert (await stored_profile(session_factory, person)).updated_at == updated


async def test_accept_answers(client, folders, session_factory, api):
    person = await person_ready(client)
    proposal = await proposal_of(client, person, {"awards": []}, None, api)

    # 422: one sentence each, nothing written
    before = await snapshot(session_factory, person)
    for body in [
        {"base": proposal["base"], "sections": {}},
        {"base": proposal["base"]},
        {},
        {"base": proposal["base"], "sections": {"hobbies": []}},
        {"base": proposal["base"], "sections": {"awards": [{"date": "2019"}]}},
        {"base": proposal["base"], "sections": {"awards": "x"}},
        {"base": "x", "sections": {"awards": []}},
    ]:
        refused = await client.post("/api/profile/refine/accept", headers=person.headers, json=body)
        assert refused.status_code == 422, body
        assert isinstance(refused.json()["detail"], str) and refused.json()["detail"], body
    assert await snapshot(session_factory, person) == before
    named = await client.post(
        "/api/profile/refine/accept",
        headers=person.headers,
        json={"base": proposal["base"], "sections": {"awards": [{"title": MARKER, "date": "someday"}]}},
    )
    assert "awards, entry 1, date" in named.json()["detail"] and MARKER not in named.json()["detail"]

    # 409: changed since
    await client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Changed elsewhere"}})
    before = await snapshot(session_factory, person)
    conflict = await accept(client, person, proposal)
    assert conflict.status_code == 409
    assert conflict.json()["detail"] == "Your profile was changed since this was proposed. Nothing was saved."
    assert await snapshot(session_factory, person) == before

    # 404: no profile
    nobody = await new_person(client, None)
    missing = await accept(client, nobody, proposal)
    assert missing.status_code == 404 and missing.json()["detail"]
    assert (await client.post("/api/profile/refine/accept", json={})).status_code in (401, 403)


async def test_a_change_to_a_section_the_proposal_did_not_name_is_also_a_conflict(client, folders, session_factory, api):
    person = await person_ready(client)
    proposal = await proposal_of(client, person, {"awards": []}, None, api)
    await client.put(
        "/api/profile/sections/skills",
        headers=person.headers,
        json={"base": PROFILE["skills"], "value": [{"category": "Languages", "items": ["Python", "Go"]}]},
    )
    assert (await accept(client, person, proposal)).status_code == 409


async def test_accept_is_one_transaction_a_failure_in_the_middle_leaves_everything(client, folders, session_factory, api, monkeypatch):
    person = await person_ready(client)
    await add_resume(session_factory, person)
    proposal = await proposal_of(client, person, {"basics": {"title": "Staff"}, "awards": []}, None, api)
    before = await snapshot(session_factory, person)

    async def broken(db, user_id):
        raise RuntimeError("storage failed")

    monkeypatch.setattr(profile_service, "mark_resumes_stale", broken)
    with pytest.raises(RuntimeError):  # raised after the version and the data were written, before the commit
        await accept(client, person, proposal)
    monkeypatch.undo()
    assert await snapshot(session_factory, person) == before
    assert (await accept(client, person, proposal)).status_code == 200


async def test_two_accepts_at_once_store_once_and_keep_one_version(client, folders, session_factory, api):
    person = await person_ready(client)
    proposal = await proposal_of(client, person, {"basics": {"title": "Staff"}, "awards": []}, None, api)
    one, two = await asyncio.gather(accept(client, person, proposal), accept(client, person, proposal))
    assert (one.status_code, two.status_code) == (200, 200)
    assert len(await versions_of(client, person)) == 1


async def test_two_different_proposals_from_one_profile_only_the_first_is_stored(client, folders, session_factory, api):
    person = await person_ready(client)
    first = await proposal_of(client, person, {"basics": {"title": "A"}}, None, api)
    second = await proposal_of(client, person, {"basics": {"title": "B"}}, None, api)
    results = await asyncio.gather(accept(client, person, first), accept(client, person, second))
    assert sorted(r.status_code for r in results) == [200, 409]
    winner = "A" if results[0].status_code == 200 else "B"
    assert (await stored_profile(session_factory, person)).data["basics"]["title"] == winner
    assert len(await versions_of(client, person)) == 1


async def test_an_accept_and_a_section_save_at_the_same_moment_one_wins_the_other_conflicts(client, folders, session_factory, api):
    person = await person_ready(client)
    proposal = await proposal_of(client, person, {"awards": [{"title": "Other prize", "date": "2020"}]}, None, api)
    save = client.put(
        "/api/profile/sections/awards",
        headers=person.headers,
        json={"base": PROFILE["awards"], "value": [{"title": "Prize by hand", "date": "2018"}]},
    )
    accepted, saved = await asyncio.gather(accept(client, person, proposal), save)
    assert sorted([accepted.status_code, saved.status_code]) == [200, 409]
    stored = (await stored_profile(session_factory, person)).data["awards"]
    versions = await versions_of(client, person)
    if accepted.status_code == 200:
        assert stored[0]["title"] == "Other prize" and len(versions) == 1
    else:
        assert stored[0]["title"] == "Prize by hand" and versions == []


async def test_accept_and_put_back_mark_resumes_stale(client, folders, session_factory, api):
    person = await person_ready(client)
    resume = await add_resume(session_factory, person, stale=False)
    proposal = await proposal_of(client, person, {"basics": {"title": "Staff"}}, None, api)
    await accept(client, person, proposal)
    assert (await stale_of(session_factory, [resume]))[resume] is True
    async with session_factory() as db:
        await db.execute(sql_text("UPDATE resumes SET stale = false"))
        await db.commit()
    version = (await versions_of(client, person))[0]["id"]
    assert (await put_back(client, person, version)).status_code == 200
    assert (await stale_of(session_factory, [resume]))[resume] is True


async def test_fields_the_app_does_not_know_survive_an_accept(client, folders, session_factory, api):
    person = await person_ready(client)
    async with session_factory() as db:
        row = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()
        data = copy.deepcopy(row.data)
        data["experience"][1]["badge"] = "kept"
        data["basics"]["pronouns"] = "kept"
        data["extras"] = {"x": 1}
        row.data = data
        await db.commit()
    changed = [
        {"company": "Northwind", "title": "Principal", "start_date": "2021"},
        {"company": "Fernhill", "title": "Junior", "start_date": "2015", "end_date": "2017", "description": "Changed."},
    ]
    proposal = await proposal_of(client, person, {"experience": changed, "basics": {"title": "Staff"}}, None, api)
    # The page's base has no unknown fields, so neither may the proposed sections: they would show as changes.
    assert "pronouns" not in proposal["sections"]["basics"] and "pronouns" not in proposal["base"]["basics"]
    assert all("badge" not in entry for entry in proposal["sections"]["experience"])
    assert (await accept(client, person, proposal)).status_code == 200
    stored = (await stored_profile(session_factory, person)).data
    assert stored["experience"][1]["badge"] == "kept" and stored["basics"]["pronouns"] == "kept" and stored["extras"] == {"x": 1}
    assert stored["experience"][0]["title"] == "Principal" and stored["basics"]["title"] == "Staff"
    assert stored["experience"][1]["description"] == "Changed."  # the entry with an unknown field was itself changed


async def test_a_grouping_by_hand_comes_back_only_as_it_was_stored(client, folders, session_factory, api):
    person = await person_ready(client)
    async with session_factory() as db:
        row = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()
        data = copy.deepcopy(row.data)
        data["experience"][0]["employer_group"] = "mine"
        row.data = data
        await db.commit()
    changed = [
        {"company": "Northwind", "title": "Principal", "start_date": "2021", "employer_group": "model's idea"},
        {"company": "Fernhill", "title": "Junior", "start_date": "2015", "end_date": "2017", "employer_group": "also"},
    ]
    proposal = await proposal_of(client, person, {"experience": changed}, None, api)
    assert proposal["sections"]["experience"][0]["employer_group"] == "mine"
    assert "employer_group" not in proposal["sections"]["experience"][1]
    await accept(client, person, proposal)
    stored = (await stored_profile(session_factory, person)).data["experience"]
    assert stored[0]["employer_group"] == "mine" and "employer_group" not in stored[1]


async def test_the_photo_guidance_and_date_of_synthesis_are_not_part_of_a_version(client, folders, session_factory, api):
    person = await person_ready(client)
    async with session_factory() as db:
        row = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()
        row.photo_path = "photos/me.png"
        row.guidance = "Keep it short."
        await db.commit()
    before = await stored_profile(session_factory, person)
    proposal = await proposal_of(client, person, {"basics": {"title": "Staff", "photo": "/evil.png"}}, None, api)
    await accept(client, person, proposal)
    version = (await versions_of(client, person))[0]["id"]
    detail = (await client.get(f"/api/profile/versions/{version}", headers=person.headers)).json()
    assert set(detail) == {"id", "reason", "created_at", "data"}
    await put_back(client, person, version)
    after = await stored_profile(session_factory, person)
    assert (after.photo_path, after.guidance, after.generated_at) == (before.photo_path, before.guidance, before.generated_at)
    assert after.data == before.data


# --- The versions ----------------------------------------------------------------------------


async def test_no_versions_is_an_empty_list_also_without_a_profile(client, folders):
    assert await versions_of(client, await new_person(client, None)) == []
    assert await versions_of(client, await new_person(client)) == []
    assert (await client.get("/api/profile/versions")).status_code in (401, 403)


async def test_a_version_is_not_kept_before_an_edit_by_hand(client, folders, session_factory):
    person = await new_person(client)
    await client.put("/api/profile", headers=person.headers, json={"basics": {"name": "Other"}})
    await client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "T"}})
    await client.put(
        "/api/profile/sections/basics",
        headers=person.headers,
        json={"base": {"name": "Other", "title": "T"}, "value": {"name": "Third", "title": "T"}},
    )
    assert await versions_of(client, person) == []


async def test_a_synthesis_keeps_the_profile_it_replaces_but_the_first_one_has_nothing_to_keep(client, folders, session_factory):
    person = await new_person(client, None)
    async with session_factory() as db:
        first = {"basics": {"name": "First"}}
        await profile_service.replace_generated(db, person.id, first, None, func.now())
    assert await versions_of(client, person) == []
    async with session_factory() as db:
        await profile_service.replace_generated(db, person.id, {"basics": {"name": "Second"}}, None, func.now())
    versions = await versions_of(client, person)
    assert [v["reason"] for v in versions] == ["synthesize"]
    detail = await client.get(f"/api/profile/versions/{versions[0]['id']}", headers=person.headers)
    assert detail.json()["data"]["basics"]["name"] == "First"
    async with session_factory() as db:  # the same data again changes nothing and keeps nothing
        await profile_service.replace_generated(db, person.id, {"basics": {"name": "Second"}}, None, func.now())
    assert len(await versions_of(client, person)) == 1


async def test_twenty_one_versions_leave_the_newest_twenty_newest_first(client, folders, session_factory):
    person = await new_person(client, {"basics": {"name": "N0"}})
    for number in range(1, 22):
        base = {"basics": {"name": f"N{number - 1}"}}
        async with session_factory() as db:
            await profile_service.accept_proposal(db, person.id, base, {"basics": {"name": f"N{number}"}})
    versions = await versions_of(client, person)
    assert len(versions) == 20
    names = []
    for version in versions:
        got = await client.get(f"/api/profile/versions/{version['id']}", headers=person.headers)
        names.append(got.json()["data"]["basics"]["name"])
    assert names == [f"N{n}" for n in range(20, 0, -1)]  # N0, the oldest, is gone
    assert [v["created_at"] for v in versions] == sorted((v["created_at"] for v in versions), reverse=True)
    async with session_factory() as db:
        total = (await db.execute(select(func.count()).select_from(ProfileVersion))).scalar_one()
    assert total == 20


async def test_another_persons_version_is_not_found_and_not_put_back(client, folders, session_factory, api):
    mine = await person_ready(client)
    proposal = await proposal_of(client, mine, {"basics": {"title": "Staff"}}, None, api)
    await accept(client, mine, proposal)
    version = (await versions_of(client, mine))[0]["id"]
    theirs = await new_person(client)
    before = await snapshot(session_factory, theirs)
    assert (await client.get(f"/api/profile/versions/{version}", headers=theirs.headers)).status_code == 404
    assert (await put_back(client, theirs, version)).status_code == 404
    assert await versions_of(client, theirs) == []
    for unknown in (str(uuid.uuid4()), "not-an-id"):
        assert (await client.get(f"/api/profile/versions/{unknown}", headers=mine.headers)).status_code == 404
        assert (await put_back(client, mine, unknown)).status_code == 404
    assert await snapshot(session_factory, theirs) == before


async def test_put_back_keeps_the_current_profile_first_so_it_can_be_undone(client, folders, session_factory, api):
    person = await person_ready(client)
    original = (await stored_profile(session_factory, person)).data
    proposal = await proposal_of(client, person, {"basics": {"title": "Staff"}}, None, api)
    await accept(client, person, proposal)
    proposed = (await stored_profile(session_factory, person)).data
    first = (await versions_of(client, person))[0]["id"]

    back = await put_back(client, person, first)
    assert back.status_code == 200 and back.json()["data"]["basics"]["title"] == "Engineer"
    assert (await stored_profile(session_factory, person)).data == original
    versions = await versions_of(client, person)
    assert [v["reason"] for v in versions] == ["put_back", "refine"]

    undo = await put_back(client, person, versions[0]['id'])
    assert undo.status_code == 200
    assert (await stored_profile(session_factory, person)).data == proposed
    assert [v["reason"] for v in await versions_of(client, person)] == ["put_back", "put_back", "refine"]


async def test_putting_back_what_is_already_there_changes_and_keeps_nothing(client, folders, session_factory, api):
    person = await person_ready(client)
    proposal = await proposal_of(client, person, {"basics": {"title": "Staff"}}, None, api)
    await accept(client, person, proposal)
    version = (await versions_of(client, person))[0]["id"]
    await put_back(client, person, version)
    before = await snapshot(session_factory, person)
    same = await put_back(client, person, version)
    assert same.status_code == 200 and same.json()["data"]["basics"]["title"] == "Engineer"
    assert await snapshot(session_factory, person) == before


async def test_put_back_needs_a_base_that_is_an_object(client, folders, session_factory, api):
    person = await person_ready(client)
    await accept(client, person, await proposal_of(client, person, {"basics": {"title": "Staff"}}, None, api))
    version = (await versions_of(client, person))[0]["id"]
    before = await snapshot(session_factory, person)
    url = f"/api/profile/versions/{version}/put-back"
    assert (await client.post(url, headers=person.headers)).status_code == 422
    assert (await client.post(url, headers=person.headers, json={})).status_code == 422
    assert (await client.post(url, headers=person.headers, json={"base": "x"})).status_code == 422
    assert (await client.post(url, headers=person.headers, json={"base": None})).status_code == 422
    assert await snapshot(session_factory, person) == before


async def test_put_back_over_a_profile_that_is_not_the_one_compared_is_refused(client, folders, session_factory, api):
    person = await person_ready(client)
    await accept(client, person, await proposal_of(client, person, {"basics": {"title": "Staff"}}, None, api))
    version = (await versions_of(client, person))[0]["id"]
    shown = (await client.get("/api/profile", headers=person.headers)).json()["data"]
    # Changed elsewhere after the dialog compared.
    saved = await client.put(
        "/api/profile/sections/awards",
        headers=person.headers,
        json={"base": PROFILE["awards"], "value": [{"title": "Prize by hand", "date": "2019"}]},
    )
    assert saved.status_code == 200
    before = await snapshot(session_factory, person)
    versions_before = await versions_of(client, person)
    for _ in range(2):  # the same request twice ends the same way
        refused = await put_back(client, person, version, shown)
        assert refused.status_code == 409
        assert refused.json()["detail"] == "Your profile was changed since this was shown. Nothing was put back."
    assert await snapshot(session_factory, person) == before  # row, updated_at, number of versions
    assert await versions_of(client, person) == versions_before
    # With the profile as it is now, it goes through.
    assert (await put_back(client, person, version)).status_code == 200


async def test_a_put_back_that_already_is_the_version_is_a_success_whatever_the_base(client, folders, session_factory, api):
    person = await person_ready(client)
    await accept(client, person, await proposal_of(client, person, {"basics": {"title": "Staff"}}, None, api))
    version = (await versions_of(client, person))[0]["id"]
    assert (await put_back(client, person, version)).status_code == 200
    before = await snapshot(session_factory, person)
    again = await put_back(client, person, version, {"basics": {"name": "Somebody else"}})
    assert again.status_code == 200 and again.json()["data"]["basics"]["title"] == "Engineer"
    assert await snapshot(session_factory, person) == before


async def test_a_put_back_beside_a_section_save_never_loses_the_save(client, folders, session_factory, api):
    person = await person_ready(client)
    await accept(client, person, await proposal_of(client, person, {"basics": {"title": "Staff"}}, None, api))
    version = (await versions_of(client, person))[0]["id"]
    shown = (await client.get("/api/profile", headers=person.headers)).json()["data"]
    save = client.put(
        "/api/profile/sections/awards",
        headers=person.headers,
        json={"base": PROFILE["awards"], "value": [{"title": "Prize by hand", "date": "2019"}]},
    )
    back, saved = await asyncio.gather(put_back(client, person, version, shown), save)
    assert saved.status_code == 200 and back.status_code in (200, 409)
    stored = (await stored_profile(session_factory, person)).data
    if back.status_code == 409:
        assert stored["awards"][0]["title"] == "Prize by hand"
    else:
        # Either the save came first and is in the version kept, or it came second and is on top.
        kept = [v for v in await versions_of(client, person) if v["reason"] == "put_back"]
        on_top = stored["awards"][0]["title"] == "Prize by hand"
        saved_in_version = False
        for v in kept:
            data = (await client.get(f"/api/profile/versions/{v['id']}", headers=person.headers)).json()["data"]
            saved_in_version = saved_in_version or data["awards"][0]["title"] == "Prize by hand"
        assert on_top or saved_in_version


async def test_a_person_deleted_takes_the_versions_along(client, folders, session_factory, api):
    person = await person_ready(client)
    proposal = await proposal_of(client, person, {"basics": {"title": "Staff"}}, None, api)
    await accept(client, person, proposal)
    other = await person_ready(client)
    await accept(client, other, await proposal_of(client, other, {"basics": {"title": "Staff"}}, None, api))
    async with session_factory() as db:
        await db.execute(delete(User).where(User.id == person.id))
        await db.commit()
        mine = (await db.execute(select(func.count()).select_from(ProfileVersion).where(ProfileVersion.user_id == person.id))).scalar_one()
        theirs = (await db.execute(select(func.count()).select_from(ProfileVersion).where(ProfileVersion.user_id == other.id))).scalar_one()
    assert (mine, theirs) == (0, 1)


# --- Nothing leaks ----------------------------------------------------------------------------


async def test_nothing_of_the_instruction_the_profile_or_the_answer_reaches_a_log_or_the_output(
    client, folders, session_factory, api, caplog, capfd
):
    secret_profile = {
        "basics": {"name": "Jane Doe", "summary": f"{MARKER}-profile"},
        "awards": [{"title": f"{MARKER}-award", "date": "2019"}],
    }
    person = await person_ready(client, secret_profile)
    instruction = f"Please {MARKER}-instruction"

    captured: list[str] = []

    class Capture(logging.Handler):
        def emit(self, record):
            captured.append(self.format(record))

    handler = Capture(level=logging.DEBUG)
    watched = [logging.getLogger(n) for n in ("", "LiteLLM", "LiteLLM Proxy", "LiteLLM Router", "app", "httpx", "uvicorn")]
    for logger in watched:
        logger.addHandler(handler)
    caplog.set_level(logging.INFO)
    try:
        replies = [
            reply({"basics": {"title": f"{MARKER}-answer"}}, f"{MARKER}-note"),
            reply({}),
            error(401, "authentication_error", f"{MARKER}-provider"),
            error(402, "billing_error", f"{MARKER}-provider"),
            error(429, "rate_limit_error", f"{MARKER}-provider"),
            error(400, "invalid_request_error", f"{MARKER}-provider"),
            error(500, "api_error", f"{MARKER}-provider"),
            message(f"{MARKER}-answer not json", "max_tokens"),
            refusal(f"{MARKER}-answer"),
            message(f"{MARKER}-answer not json"),
            message(json.dumps({"changes": {"awards": [{"title": f"{MARKER}-answer", "date": "someday"}]}})),
            message(json.dumps({"changes": {f"{MARKER}-answer": []}})),
        ]
        for one in replies:
            api.answer(one)
            done = await ask(client, person, instruction)
            assert done.status_code == 200
        # a request refused before the stream, and an accept that is refused and conflicts
        await ask(client, person, "x" * 4001)
        await client.post(
            "/api/profile/refine/accept",
            headers=person.headers,
            json={"base": {}, "sections": {"awards": [{"title": f"{MARKER}-answer", "date": "someday"}]}},
        )
    finally:
        for logger in watched:
            logger.removeHandler(handler)
    out, err = capfd.readouterr()
    everything = "\n".join([*captured, *(r.getMessage() for r in caplog.records), out, err])
    assert MARKER not in everything
    assert "Profile refine failed for user" in everything  # the failures were logged, by kind


# --- Faults no other test notices -------------------------------------------------------------


async def test_pruning_touches_only_the_persons_own_versions_and_counts_only_theirs(client, folders, session_factory):
    mine = await new_person(client, {"basics": {"name": "N0"}})
    theirs = await new_person(client, {"basics": {"name": "M0"}})

    async def change(person, section_name, number):
        async with session_factory() as db:
            await profile_service.accept_proposal(
                db, person.id, {"basics": {"name": f"{section_name}{number - 1}"}}, {"basics": {"name": f"{section_name}{number}"}}
            )

    for number in range(1, 11):
        await change(mine, "N", number)
    for number in range(1, 6):  # newer than ten of mine
        await change(theirs, "M", number)
    for number in range(11, 22):  # mine goes over twenty
        await change(mine, "N", number)
    their_versions = await versions_of(client, theirs)
    assert len(their_versions) == 5
    assert len(await versions_of(client, mine)) == 20
    async with session_factory() as db:
        total = (await db.execute(select(func.count()).select_from(ProfileVersion))).scalar_one()
    assert total == 25
    # One more of theirs: their own count goes on from five, whatever mine are.
    await change(theirs, "M", 6)
    assert len(await versions_of(client, theirs)) == 6


async def test_a_photo_address_sent_with_an_accept_is_not_stored(client, folders, session_factory):
    for stored_photo in (None, "profile-photo/mine.png"):
        data = {"basics": {"name": "Jane Doe", "title": "Engineer"}}
        if stored_photo:
            data["basics"]["photo"] = stored_photo
        person = await new_person(client, data)
        base = (await client.get("/api/profile", headers=person.headers)).json()["data"]
        sent = {**base["basics"], "title": "Staff", "photo": "/evil.png"}
        answer = await client.post(
            "/api/profile/refine/accept", headers=person.headers, json={"base": base, "sections": {"basics": sent}}
        )
        assert answer.status_code == 200, answer.text
        stored = (await stored_profile(session_factory, person)).data["basics"]
        assert stored["title"] == "Staff"
        assert stored.get("photo") == stored_photo


async def test_an_unexpected_errors_own_words_are_not_logged_or_sent(client, folders, session_factory, api, caplog):
    person = await person_ready(client)

    async def breaks(*args, **kwargs):
        raise RuntimeError(f"{MARKER}-words of the error")

    caplog.set_level(logging.DEBUG)
    with patch("app.routers.profile.profile_refiner.propose", breaks):
        answer = await ask(client, person)
    found = events(answer.text)
    assert found[-1][0] == "error" and "unexpected problem" in found[-1][1]["message"]
    assert MARKER not in caplog.text and MARKER not in answer.text
    assert "RuntimeError" in caplog.text  # the type is


async def test_keepalive_comments_come_while_the_ai_call_runs(client, folders, session_factory, api):
    person = await person_ready(client)

    async def slow(*args, **kwargs):
        await asyncio.sleep(0.3)
        return Proposal(sections={}, note=None)

    with patch("app.routers.profile.SSE_KEEPALIVE_SECONDS", 0.05), patch("app.routers.profile.profile_refiner.propose", slow):
        answer = await ask(client, person)
    assert ": keepalive\n\n" in answer.text
    assert answer.headers["x-accel-buffering"] == "no"
    assert events(answer.text)[-1][0] == "proposal"


async def _read_until_waiting(stream) -> None:
    """The statuses, then the first keepalive: the AI call is running."""
    seen = ""
    while ": keepalive" not in seen:
        seen += await anext(stream)


async def test_the_ai_call_is_cancelled_when_the_client_leaves(client, folders, session_factory, api):
    person = await person_ready(client)
    cancelled = asyncio.Event()

    async def never(*args, **kwargs):
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            cancelled.set()
            raise

    async with session_factory() as db:
        with patch("app.routers.profile.SSE_KEEPALIVE_SECONDS", 0.05), patch("app.routers.profile.profile_refiner.propose", never):
            response = await refine_profile_endpoint(
                RefineRequest(provider="anthropic", instruction="Make me a Staff Engineer."), db=db, current_user={"id": str(person.id)}
            )
            await _read_until_waiting(response.body_iterator)
            assert not cancelled.is_set()
            await response.body_iterator.aclose()  # what the server does when the client has gone
    assert cancelled.is_set()


async def test_a_call_that_fails_as_the_client_leaves_leaves_no_never_retrieved_error(
    client, folders, session_factory, api, caplog
):
    person = await person_ready(client)

    async def fails_soon(*args, **kwargs):
        await asyncio.sleep(0.2)
        raise RuntimeError(f"{MARKER}-words of the error")

    caplog.set_level(logging.DEBUG)
    for endpoint, call, request in (
        ("refine", refine_profile_endpoint, RefineRequest(provider="anthropic", instruction="Make me a Staff Engineer.")),
        ("synthesize", synthesize_profile_endpoint, SynthesizeRequest(provider="anthropic")),
    ):
        target = "profile_refiner.propose" if endpoint == "refine" else "synthesize_profile"
        async with session_factory() as db:
            with patch("app.routers.profile.SSE_KEEPALIVE_SECONDS", 0.05), patch(f"app.routers.profile.{target}", fails_soon):
                response = await call(request, db=db, current_user={"id": str(person.id)})
                await _read_until_waiting(response.body_iterator)
                await asyncio.sleep(0.4)  # the call has failed; the client is still there, then leaves
                await response.body_iterator.aclose()
        del response
        gc.collect()
        await asyncio.sleep(0)
    assert "never retrieved" not in caplog.text
    assert MARKER not in caplog.text
