"""Saving what a site says on its page, its versions, and publishing the saved text with no model.

The real API and the real worker job run on a real database; the generator's `next build` is a
stand-in, except in the tests that say they build for real (`npm ci` in src-generator). Needs
Docker. Invented people only.
"""

import asyncio
import copy
import json
import uuid
import pytest
from sqlalchemy import delete, select

from app.main import app
from app.models.job_posting import JobPosting
from app.models.output_version import OutputVersion
from app.models.site import Site
from app.services import content_rules, output_content, site_printed, site_service
from app.worker import POSTING_DELETED_HAS_TEXT, generate_site_job
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    new_site,
    session_factory,
    stand_in_build,
)
from tests.integration.test_site_page import (  # noqa: F401  (fixtures and helpers)
    built,
    change,
    real_build,
    real_renderer,
    row,
    stand_in_renderer,
    versions,
)

ODALYS = {
    "basics": {
        "name": "Odalys Fenwick",
        "title": "Lighthouse Keeper",
        "summary": "Kept the lamp lit through nine winters.",
        "email": "odalys@example.com",
        "website": "https://odalys.example.com",
    },
    "experience": [
        {
            "company": "Grey Skerry Light",
            "title": "Keeper",
            "start_date": "2015-03",
            "end_date": "2019-08",
            "location": "Skerry Isle",
            "highlights": ["Kept the lamp lit.", "Charted the shoals."],
        },
        {"company": "Tern Point", "title": "Assistant", "start_date": "2012", "end_date": "2015"},
    ],
    "projects": [{"name": "Tide tables", "url": "https://tides.example.com", "description": "Printed each spring."}],
    "education": [{"institution": "Harbour School", "degree": "Seamanship", "start_date": "2010", "end_date": "2012"}],
    "skills": [{"category": "Craft", "items": ["Splicing", "Signalling"]}],
}

TARGETED_OR_NOT = pytest.mark.parametrize("targeted", [False, True])


async def opened(client, person, site_id) -> dict:
    answer = await client.get(f"/api/sites/{site_id}/content", headers=person.headers)
    assert answer.status_code == 200, answer.text
    return answer.json()


async def save(client, person, site_id, revision, content, reason="edit"):
    # Sent as text with every character escaped: a half emoji cannot go through the client's own encoder.
    body = json.dumps({"revision": revision, "content": content, "reason": reason})
    return await client.put(
        f"/api/sites/{site_id}/content",
        headers={**person.headers, "Content-Type": "application/json"},
        content=body,
    )


async def ready(session_factory, site_id) -> None:
    """The publish is over, as the worker would leave it."""
    await change(session_factory, site_id, status="ready")


def retitled(content: dict, title: str) -> dict:
    out = copy.deepcopy(content)
    out["basics"]["title"] = title
    return out


async def profile_of(client, person) -> dict:
    return (await client.get("/api/profile", headers=person.headers)).json()


async def with_printed_extras(session_factory, site_id) -> None:
    """The text as a model's answer can leave it: a position's location and a project's address (a profile cannot hold them)."""
    stored = copy.deepcopy((await row(session_factory, site_id)).content)
    stored["experience"][0]["location"] = "Skerry Isle"
    stored["projects"][0]["url"] = "https://tides.example.com"
    await change(session_factory, site_id, content=stored)


# --- A save -------------------------------------------------------------------------------


@TARGETED_OR_NOT
async def test_a_save_stores_keeps_the_old_text_once_and_leaves_what_a_build_owns(
    client, session_factory, folders, monkeypatch, targeted
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=targeted)
    before = await row(session_factory, site_id)
    profile = await profile_of(client, person)
    body = await opened(client, person, site_id)
    assert body["printed"] == {s: list(f) for s, f in site_printed.printed(before.theme, before.type).items()}
    app.state.arq_pool.enqueue_job.reset_mock()

    answer = await save(client, person, site_id, body["revision"], retitled(body["content"], "Harbour Master"), "chat")
    assert answer.status_code == 200, answer.text
    saved = answer.json()
    assert (saved["revision"], saved["edited"]) == (2, True)
    assert saved["content"]["basics"]["title"] == "Harbour Master"
    assert saved["printed"] == body["printed"]
    assert (saved["site"]["status"], saved["site"]["build_from"], saved["site"]["revision"]) == ("queued", "content", 2)
    assert saved["site"]["edited"] is True
    app.state.arq_pool.enqueue_job.assert_awaited_once_with("generate_site_job", site_id)

    after = await row(session_factory, site_id)
    assert (after.status, after.build_from, after.revision, after.error_message) == ("queued", "content", 2, None)
    assert after.content_saved_at is not None
    assert after.content["basics"]["title"] == "Harbour Master"
    for kept in ("generated_at", "tailored", "theme", "output_path", "slug", "job_posting_id"):
        assert getattr(after, kept) == getattr(before, kept), kept
    [version] = await versions(session_factory, site_id)
    assert (version.reason, version.revision, version.content["basics"]["title"]) == ("chat", 1, "Lighthouse Keeper")
    assert await profile_of(client, person) == profile


async def test_the_same_save_twice_is_one_save_and_after_a_failed_publish_it_queues_again(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    body = await opened(client, person, site_id)
    draft = retitled(body["content"], "Harbour Master")
    app.state.arq_pool.enqueue_job.reset_mock()

    assert (await save(client, person, site_id, 1, draft)).status_code == 200
    again = await save(client, person, site_id, 1, draft)  # the answer was lost: the same request
    assert again.status_code == 200 and again.json()["revision"] == 2
    assert len(await versions(session_factory, site_id)) == 1
    assert app.state.arq_pool.enqueue_job.await_count == 1

    # Whatever revision it names, and when the publish is over.
    await ready(session_factory, site_id)
    assert (await save(client, person, site_id, 7, draft)).status_code == 200
    assert (await row(session_factory, site_id)).status == "ready"
    assert len(await versions(session_factory, site_id)) == 1

    # The publish failed: the same draft asks for it again.
    await change(session_factory, site_id, status="failed", error_message="The build failed.")
    answer = await save(client, person, site_id, 2, draft)
    assert answer.status_code == 200 and answer.json()["site"]["status"] == "queued"
    assert app.state.arq_pool.enqueue_job.await_count == 2
    after = await row(session_factory, site_id)
    assert (after.error_message, after.revision, after.build_from) == (None, 2, "content")
    assert len(await versions(session_factory, site_id)) == 1


async def test_another_revision_is_a_conflict_before_it_is_a_problem_and_writes_nothing(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    body = await opened(client, person, site_id)
    before = await row(session_factory, site_id)
    wrong = retitled(body["content"], "Harbour Master")
    wrong["basics"]["email"] = "nobody"

    for revision in (0, 2, 9):
        answer = await save(client, person, site_id, revision, wrong)
        assert (answer.status_code, answer.json()["detail"]) == (409, site_service.CHANGED_SAVE)
        answer = await save(client, person, site_id, revision, retitled(body["content"], "Harbour Master"))
        assert (answer.status_code, answer.json()["detail"]) == (409, site_service.CHANGED_SAVE)
    # With the right revision the same draft is a problem.
    problem = await save(client, person, site_id, 1, wrong)
    assert problem.status_code == 422
    assert {"loc": ["basics", "email"], "msg": content_rules.section_rules.MSG_EMAIL} in problem.json()["detail"]

    after = await row(session_factory, site_id)
    assert (after.content, after.revision, after.status, after.content_saved_at) == (
        before.content, before.revision, before.status, before.content_saved_at,
    )
    assert await versions(session_factory, site_id) == []


async def test_a_site_that_is_publishing_or_being_made_refuses_and_a_failed_one_can_be_saved(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    body = await opened(client, person, site_id)
    assert (await save(client, person, site_id, 1, retitled(body["content"], "First"))).status_code == 200

    # Publishing: its text can be opened, a second change waits.
    assert (await client.get(f"/api/sites/{site_id}/content", headers=person.headers)).status_code == 200
    busy = await save(client, person, site_id, 2, retitled(body["content"], "Second"))
    assert (busy.status_code, busy.json()["detail"]) == (409, site_service.STILL_PUBLISHING_SAVE)
    [first] = await versions(session_factory, site_id)
    put = await client.post(
        f"/api/sites/{site_id}/versions/{first.id}/put-back", headers=person.headers, json={"revision": 2}
    )
    assert (put.status_code, put.json()["detail"]) == (409, site_service.STILL_PUBLISHING_PUT_BACK)
    assert (await row(session_factory, site_id)).revision == 2

    # Being made from the profile: not a save, not a put back, not versions.
    await change(session_factory, site_id, status="generating", build_from="profile")
    for answer in (
        await save(client, person, site_id, 2, body["content"]),
        await client.post(f"/api/sites/{site_id}/versions/{first.id}/put-back", headers=person.headers, json={"revision": 2}),
        await client.get(f"/api/sites/{site_id}/versions", headers=person.headers),
        await client.get(f"/api/sites/{site_id}/content", headers=person.headers),
    ):
        assert (answer.status_code, answer.json()["detail"]) == (409, site_service.BEING_MADE)

    # A Regenerate that failed: the stored text is published with the edit.
    await change(session_factory, site_id, status="failed", error_message="No credit.", build_from="profile")
    answer = await save(client, person, site_id, 2, retitled(body["content"], "Third"))
    assert answer.status_code == 200
    assert (answer.json()["site"]["status"], answer.json()["site"]["build_from"]) == ("queued", "content")
    assert (await row(session_factory, site_id)).content["basics"]["title"] == "Third"


async def test_no_queue_leaves_a_failed_site_with_the_saved_text_and_retry_publishes_it(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    body = await opened(client, person, site_id)
    app.state.arq_pool.enqueue_job.side_effect = ConnectionError("connection lost")

    answer = await save(client, person, site_id, 1, retitled(body["content"], "Harbour Master"))
    assert answer.status_code == 200
    assert answer.json()["site"]["status"] == "failed" and answer.json()["site"]["error_message"]
    assert answer.json()["content"]["basics"]["title"] == "Harbour Master"
    stored = await row(session_factory, site_id)
    assert (stored.revision, stored.build_from) == (2, "content")

    app.state.arq_pool.enqueue_job.side_effect = None
    retried = await client.post(f"/api/sites/{site_id}/retry", headers=person.headers)
    assert (retried.status_code, retried.json()["status"], retried.json()["build_from"]) == (200, "queued", "content")
    seen = []
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(built=seen))
    await generate_site_job({"session_factory": session_factory}, site_id)
    done = await row(session_factory, site_id)
    assert (done.status, done.revision, done.content) == ("ready", 2, stored.content) and seen


# --- Whose it is --------------------------------------------------------------------------


async def test_another_persons_site_and_versions_are_not_found_on_every_new_route(
    client, session_factory, folders, monkeypatch
):
    owner = await new_person(client, ODALYS)
    other = await new_person(client, ODALYS)
    first = await built(client, session_factory, owner, monkeypatch)
    second = await built(client, session_factory, owner, monkeypatch, targeted=True)
    for site_id in (first, second):
        body = await opened(client, owner, site_id)
        assert (await save(client, owner, site_id, 1, retitled(body["content"], "Harbour Master"))).status_code == 200
        await ready(session_factory, site_id)
    [mine] = await versions(session_factory, first)
    [of_second] = await versions(session_factory, second)
    before = [snapshot_of(await row(session_factory, s)) for s in (first, second)]
    app.state.arq_pool.enqueue_job.reset_mock()
    revision_two = {"revision": 2}

    routes = [
        ("put", f"/api/sites/{first}/content", {"revision": 2, "content": {}, "reason": "edit"}, other),
        ("get", f"/api/sites/{first}/versions", None, other),
        ("get", f"/api/sites/{first}/versions/{mine.id}", None, other),
        ("post", f"/api/sites/{first}/versions/{mine.id}/put-back", revision_two, other),
        # A version of another site of the same person.
        ("get", f"/api/sites/{first}/versions/{of_second.id}", None, owner),
        ("post", f"/api/sites/{first}/versions/{of_second.id}/put-back", revision_two, owner),
        ("get", f"/api/sites/{first}/versions/{uuid.uuid4()}", None, owner),
        ("post", f"/api/sites/{first}/versions/{uuid.uuid4()}/put-back", revision_two, owner),
    ]
    for method, path, payload, who in routes:
        kwargs = {"json": payload} if payload is not None else {}
        answer = await getattr(client, method)(path, headers=who.headers, **kwargs)
        assert answer.status_code == 404, (method, path)
    assert [snapshot_of(await row(session_factory, s)) for s in (first, second)] == before
    app.state.arq_pool.enqueue_job.assert_not_awaited()


def snapshot_of(site: Site) -> tuple:
    return (site.status, site.content, site.revision, site.content_saved_at, site.build_from, site.updated_at)


# --- The rules ----------------------------------------------------------------------------


async def test_location_and_url_survive_adding_and_removing_entries(client, session_factory, folders, monkeypatch):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    await with_printed_extras(session_factory, site_id)
    content = (await opened(client, person, site_id))["content"]
    assert content["experience"][0]["location"] == "Skerry Isle"

    draft = copy.deepcopy(content)
    draft["experience"][1]["title"] = "Senior Assistant"
    draft["experience"].append({"company": "Low Tide Co", "title": "Cook", "location": "The Quay"})
    draft["projects"].insert(0, {"name": "Fog horn", "url": "https://fog.example.com"})
    assert (await save(client, person, site_id, 1, draft)).status_code == 200
    stored = (await row(session_factory, site_id)).content
    assert stored["experience"][0]["location"] == "Skerry Isle"
    assert stored["experience"][2]["location"] == "The Quay"
    assert [p["url"] for p in stored["projects"]] == ["https://fog.example.com", "https://tides.example.com"]

    await ready(session_factory, site_id)
    smaller = copy.deepcopy(stored)
    del smaller["experience"][1]
    del smaller["projects"][0]
    assert (await save(client, person, site_id, 2, smaller)).status_code == 200
    kept = (await row(session_factory, site_id)).content
    assert [e["location"] for e in kept["experience"]] == ["Skerry Isle", "The Quay"]
    assert [p["url"] for p in kept["projects"]] == ["https://tides.example.com"]


async def test_an_address_is_completed_and_the_same_draft_again_is_no_change_and_old_faults_do_not_block(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    content = (await opened(client, person, site_id))["content"]
    draft = copy.deepcopy(content)
    draft["basics"]["website"] = "odalys-keeper.example.org"

    assert (await save(client, person, site_id, 1, draft)).status_code == 200
    assert (await row(session_factory, site_id)).content["basics"]["website"] == "https://odalys-keeper.example.org"
    await ready(session_factory, site_id)
    again = await save(client, person, site_id, 2, draft)
    assert again.status_code == 200 and again.json()["revision"] == 2
    assert len(await versions(session_factory, site_id)) == 1

    # The stored text has an email that is no email and a date nobody can read: a change next to
    # them, in the same entry too, is saved, and they stay as they are.
    broken = copy.deepcopy(content)
    broken["basics"]["email"] = "not an email"
    broken["experience"][0]["start_date"] = "sometime"
    await change(session_factory, site_id, content=broken)
    draft = retitled(broken, "Harbour Master")
    draft["experience"][0]["highlights"].append("Painted the tower.")
    saved = await save(client, person, site_id, 2, draft)
    assert saved.status_code == 200, saved.text
    stored = (await row(session_factory, site_id)).content
    assert stored["basics"]["email"] == "not an email" and stored["experience"][0]["start_date"] == "sometime"
    assert stored["experience"][0]["highlights"][-1] == "Painted the tower."
    # A new wrong value is still refused.
    draft["basics"]["email"] = "still not"
    await ready(session_factory, site_id)
    assert (await save(client, person, site_id, 3, draft)).status_code == 422


async def test_problems_name_the_draft_places_when_empty_entries_stand_before_them(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    draft = (await opened(client, person, site_id))["content"]
    draft["experience"] = [{}, {"highlights": [""]}, {"company": "Low Tide Co", "title": "Cook", "start_date": "someday"}]
    answer = await save(client, person, site_id, 1, draft)
    assert answer.status_code == 422
    assert {"loc": ["experience", 2, "start_date"], "msg": content_rules.section_rules.MSG_DATE} in answer.json()["detail"]
    assert (await row(session_factory, site_id)).revision == 1


@pytest.mark.parametrize(
    "mutate",
    [
        lambda c: c["basics"].update(name="Odalys\x00Fenwick"),
        lambda c: c["basics"].update(title="half an emoji \ud83d"),
        lambda c: c["experience"][0].update(highlights=["x" * 400_000]),
        lambda c: c["experience"][0].update(highlights="not a list"),
        lambda c: c.update(experience={"company": "x"}),
        lambda c: c["experience"][0].update(current="yes"),
        lambda c: c["experience"][0].update(company=5),
        lambda c: c["experience"][0].update(employer_group="g" * 65),
    ],
)
async def test_a_draft_that_cannot_be_kept_is_a_422_and_nothing_is_written(
    client, session_factory, folders, monkeypatch, mutate
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    before = snapshot_of(await row(session_factory, site_id))
    draft = (await opened(client, person, site_id))["content"]
    mutate(draft)
    answer = await save(client, person, site_id, 1, draft)
    assert answer.status_code == 422
    assert all({"loc", "msg"} <= set(p) for p in answer.json()["detail"])
    assert snapshot_of(await row(session_factory, site_id)) == before
    assert await versions(session_factory, site_id) == []


async def test_a_draft_that_is_not_an_object_is_a_422(client, session_factory, folders, monkeypatch):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    for content in ("text", [], 5):
        assert (await save(client, person, site_id, 1, content)).status_code == 422
    assert (await row(session_factory, site_id)).revision == 1


# --- Publishing ---------------------------------------------------------------------------


def no_model(monkeypatch) -> list:
    """Any call of a model from the worker fails the test: what is published is what was saved."""
    calls: list = []

    async def refuse(*args, **kwargs):
        calls.append(1)
        raise AssertionError("a model was called")

    monkeypatch.setattr("app.worker.tailor_profile", refuse)
    monkeypatch.setattr("app.worker.resolve_model", refuse)
    return calls


async def test_a_saved_text_is_what_the_public_page_shows_at_the_same_address(
    client, session_factory, folders, real_build, monkeypatch
):
    person = await new_person(client, ODALYS)
    site = await new_site(client, person)
    await generate_site_job({"session_factory": session_factory}, site["id"])
    first = await row(session_factory, site["id"])
    assert first.status == "ready", first.error_message
    page = folders / "output" / first.output_path / "index.html"
    assert "Lighthouse Keeper" in page.read_text()

    await with_printed_extras(session_factory, site["id"])
    content = (await opened(client, person, site["id"]))["content"]
    draft = retitled(content, "Fog Signal Engineer")
    draft["experience"][1]["title"] = "Senior Assistant"
    draft["experience"].append({"company": "Low Tide Co", "title": "Cook", "location": "The Quay"})
    assert (await save(client, person, site["id"], 1, draft)).status_code == 200
    calls = no_model(monkeypatch)
    stored = await row(session_factory, site["id"])
    await generate_site_job({"session_factory": session_factory}, site["id"])

    done = await row(session_factory, site["id"])
    assert (done.status, done.revision, done.content) == ("ready", 2, stored.content)
    assert (done.generated_at, done.tailored, done.content_saved_at) == (first.generated_at, first.tailored, stored.content_saved_at)
    assert done.output_path == first.output_path and calls == []
    html = page.read_text()
    assert "Fog Signal Engineer" in html and "Senior Assistant" in html and "Low Tide Co" in html
    assert "Lighthouse Keeper" not in html
    assert "Skerry Isle" in html and "https://tides.example.com" in html
    assert "data-edit" not in html and "data-item" not in html


async def test_a_site_whose_posting_was_deleted_is_saved_published_and_retried_from_its_text(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    async with session_factory() as db:
        await db.execute(JobPosting.__table__.delete())
        await db.commit()
    body = await opened(client, person, site_id)
    assert (await save(client, person, site_id, 1, retitled(body["content"], "Harbour Master"))).status_code == 200
    calls = no_model(monkeypatch)
    sent = []
    monkeypatch.setattr("app.worker.build_input_json", lambda **kw: sent.append(kw) or {"output_dir": str(folders / "output" / "x")})
    monkeypatch.setattr("app.worker.write_input_file", lambda *a: "unused")
    monkeypatch.setattr("app.worker.run_generator", stand_in_build_none)
    await generate_site_job({"session_factory": session_factory}, site_id)
    done = await row(session_factory, site_id)
    assert (done.status, done.revision) == ("ready", 2), done.error_message
    assert sent[0]["job_posting"] is None and calls == []

    # A failed Regenerate cannot be run from the profile now: Retry builds from the text.
    await change(session_factory, site_id, status="failed", error_message="x", build_from="profile")
    retried = await client.post(f"/api/sites/{site_id}/retry", headers=person.headers)
    assert (retried.json()["status"], retried.json()["build_from"]) == ("queued", "content")
    sent.clear()
    await generate_site_job({"session_factory": session_factory}, site_id)
    again = await row(session_factory, site_id)
    assert (again.status, again.content, again.revision) == ("ready", done.content, 2)


async def stand_in_build_none(input_path):
    return None


async def test_retry_leaves_build_from_as_it_is_when_the_posting_is_there(client, session_factory, folders, monkeypatch):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    await change(session_factory, site_id, status="failed", error_message="x")
    retried = await client.post(f"/api/sites/{site_id}/retry", headers=person.headers)
    assert retried.json()["build_from"] == "profile"


async def test_a_site_not_tailored_stays_so_and_a_portfolio_stays_stale(client, session_factory, folders, monkeypatch):
    person = await new_person(client, ODALYS)
    targeted = await built(client, session_factory, person, monkeypatch, targeted=True)
    portfolio = await built(client, session_factory, person, monkeypatch)
    assert (await row(session_factory, targeted)).tailored is False
    generated = {s: (await row(session_factory, s)).generated_at for s in (targeted, portfolio)}
    changed = {**ODALYS, "basics": {**ODALYS["basics"], "title": "Wreck Diver"}}
    assert (await client.put("/api/profile", headers=person.headers, json=changed)).status_code == 200
    assert (await client.get(f"/api/sites/{portfolio}", headers=person.headers)).json()["stale"] is True

    for site_id in (targeted, portfolio):
        body = await opened(client, person, site_id)
        assert (await save(client, person, site_id, 1, retitled(body["content"], "Harbour Master"))).status_code == 200
        calls = no_model(monkeypatch)
        await generate_site_job({"session_factory": session_factory}, site_id)
        assert calls == []
        done = await row(session_factory, site_id)
        assert (done.status, done.tailored, done.generated_at) == ("ready", False if site_id == targeted else None, generated[site_id])
    shown = (await client.get(f"/api/sites/{portfolio}", headers=person.headers)).json()
    assert (shown["stale"], shown["edited"], shown["build_from"], shown["revision"]) == (True, True, "content", 2)


@pytest.mark.parametrize("revision", [2, 1], ids=["a save", "the same text published again"])
async def test_a_build_from_the_profile_that_was_overtaken_by_a_save_does_not_touch_the_saved_text(
    client, session_factory, folders, monkeypatch, revision
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    started, gate = asyncio.Event(), asyncio.Event()
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(started, gate))
    assert (await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"})).status_code == 201
    job = asyncio.create_task(generate_site_job({"session_factory": session_factory}, site_id))
    try:
        await asyncio.wait_for(started.wait(), 10)
        # The row was ended while the job ran (nobody seemed to work on it), and the person saved.
        saved = copy.deepcopy((await row(session_factory, site_id)).content)
        saved["basics"]["title"] = "Harbour Master"
        await change(
            session_factory, site_id, status="queued", build_from="content", content=saved, revision=revision
        )
        gate.set()
        await asyncio.wait_for(job, 10)
    finally:
        gate.set()
        job.cancel()
        await asyncio.gather(job, return_exceptions=True)
    after = await row(session_factory, site_id)
    assert (after.content["basics"]["title"], after.revision, after.status, after.build_from) == (
        "Harbour Master", revision, "queued", "content",
    )


async def test_making_a_site_again_after_a_save_keeps_the_saved_text_as_a_version(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    body = await opened(client, person, site_id)
    assert (await save(client, person, site_id, 1, retitled(body["content"], "Harbour Master"))).status_code == 200
    await generate_site_job({"session_factory": session_factory}, site_id)
    assert (await row(session_factory, site_id)).status == "ready"

    assert (await client.post(f"/api/sites/{site_id}/again", headers=person.headers)).status_code == 200
    await generate_site_job({"session_factory": session_factory}, site_id)
    after = await row(session_factory, site_id)
    assert (after.status, after.revision, after.content_saved_at, after.build_from) == ("ready", 3, None, "profile")
    assert after.content["basics"]["title"] == "Lighthouse Keeper"
    kept = {(v.reason): v for v in await versions(session_factory, site_id)}
    assert kept["again"].content["basics"]["title"] == "Harbour Master" and kept["again"].revision == 2
    assert kept["edit"].content["basics"]["title"] == "Lighthouse Keeper"


# --- Versions and put back ----------------------------------------------------------------


async def test_a_put_back_publishes_keeps_the_replaced_text_and_at_most_twenty_stay(
    client, session_factory, folders, monkeypatch, stand_in_renderer
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    content = (await opened(client, person, site_id))["content"]
    for n in range(21):
        assert (await save(client, person, site_id, n + 1, retitled(content, f"Title {n}"))).status_code == 200
        await ready(session_factory, site_id)
    listed = (await client.get(f"/api/sites/{site_id}/versions", headers=person.headers)).json()
    assert len(listed) == 20 and all(set(v) == {"id", "reason", "created_at"} for v in listed)
    stored = await versions(session_factory, site_id)
    assert len(stored) == 20
    titles = [v.content["basics"]["title"] for v in stored]
    assert "Lighthouse Keeper" not in titles and "Title 19" in titles  # the oldest went; the newest replaced stays

    wanted = listed[-1]
    one = await client.get(f"/api/sites/{site_id}/versions/{wanted['id']}", headers=person.headers)
    assert one.status_code == 200 and one.json()["content"]["basics"]["title"] == "Title 0"
    drawn = await client.post(f"/api/sites/{site_id}/view", headers=person.headers, json={"content": one.json()["content"]})
    assert drawn.status_code == 200 and "Title 0" in drawn.json()["html"]

    app.state.arq_pool.enqueue_job.reset_mock()
    answer = await client.post(f"/api/sites/{site_id}/versions/{wanted['id']}/put-back", headers=person.headers, json={"revision": 22})
    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert (body["revision"], body["content"]["basics"]["title"], body["site"]["status"]) == (23, "Title 0", "queued")
    assert body["site"]["build_from"] == "content"
    app.state.arq_pool.enqueue_job.assert_awaited_once_with("generate_site_job", site_id)
    after = await versions(session_factory, site_id)
    assert len(after) == 20
    newest = max(after, key=lambda v: (v.created_at, str(v.id)))
    assert (newest.reason, newest.content["basics"]["title"], newest.revision) == ("put_back", "Title 20", 22)

    # With the page's old revision: a conflict, and nothing is kept.
    await ready(session_factory, site_id)
    other = listed[0]
    conflict = await client.post(f"/api/sites/{site_id}/versions/{other['id']}/put-back", headers=person.headers, json={"revision": 22})
    assert (conflict.status_code, conflict.json()["detail"]) == (409, site_service.CHANGED_PUT_BACK)
    assert len(await versions(session_factory, site_id)) == 20
    # The text it already is: a success that stores nothing, whatever revision.
    same = max(await versions(session_factory, site_id), key=lambda v: (v.created_at, str(v.id)))
    current = (await row(session_factory, site_id)).content
    await change(session_factory, site_id, content=same.content)
    done = await client.post(f"/api/sites/{site_id}/versions/{same.id}/put-back", headers=person.headers, json={"revision": 3})
    assert done.status_code == 200 and done.json()["revision"] == 23
    assert len(await versions(session_factory, site_id)) == 20 and current != same.content


async def test_the_new_fields_are_on_every_answer_that_gives_a_site(client, session_factory, folders, monkeypatch):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    body = await opened(client, person, site_id)
    assert (await save(client, person, site_id, 1, retitled(body["content"], "Harbour Master"))).status_code == 200
    one = (await client.get(f"/api/sites/{site_id}", headers=person.headers)).json()
    listed = (await client.get("/api/sites", headers=person.headers)).json()[0]
    for site in (one, listed):
        assert (site["revision"], site["edited"], site["build_from"]) == (2, True, "content")
    again = (await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"})).json()
    assert (again["revision"], again["edited"], again["build_from"]) == (2, True, "profile")
    assert (await db_row_versions(session_factory, site_id)) == 1


async def db_row_versions(session_factory, site_id) -> int:
    async with session_factory() as db:
        found = await db.execute(select(OutputVersion).where(OutputVersion.site_id == uuid.UUID(site_id)))
        return len(found.scalars().all())


# --- What the review found ----------------------------------------------------------------


async def test_a_saved_text_that_never_became_public_can_still_be_published(client, session_factory, folders, monkeypatch):
    """Its publish failed, then a build from the profile failed too: the same text sent again is published."""
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    body = await opened(client, person, site_id)
    saved = (await save(client, person, site_id, 1, retitled(body["content"], "Harbour Master"))).json()
    await change(session_factory, site_id, status="failed", error_message="No credit.", build_from="profile")
    app.state.arq_pool.enqueue_job.reset_mock()

    again = await save(client, person, site_id, saved["revision"], saved["content"])
    assert again.status_code == 200, again.text
    assert (again.json()["site"]["status"], again.json()["site"]["build_from"]) == ("queued", "content")
    app.state.arq_pool.enqueue_job.assert_awaited_once_with("generate_site_job", site_id)
    after = await row(session_factory, site_id)
    assert (after.revision, after.error_message) == (2, None)
    assert len(await versions(session_factory, site_id)) == 1


async def test_a_regenerate_is_not_lost_when_a_save_commits_in_between(client, session_factory, folders, monkeypatch):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch)
    async with session_factory() as db:
        read_before = await db.get(Site, uuid.UUID(site_id))
        # A save commits now; the row as read still says "ready", built from the profile.
        await change(session_factory, site_id, status="queued", build_from="content")
        await site_service._requeue(db, read_before, read_before.profile_id, "jade")
    after = await row(session_factory, site_id)
    assert (after.status, after.build_from, after.theme) == ("queued", "profile", "jade")


async def test_a_site_deleted_the_moment_after_a_save_is_not_found(client, session_factory, folders, monkeypatch):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    body = await opened(client, person, site_id)
    real_commit = output_content.AsyncSession.commit
    deleted = []

    async def commit_then_delete(self):
        saving = any(isinstance(o, Site) for o in self.dirty) or any(isinstance(o, Site) and o.revision == 2 for o in self)
        await real_commit(self)
        if saving and not deleted:
            deleted.append(True)
            async with session_factory() as other:
                await other.execute(delete(Site).where(Site.id == uuid.UUID(site_id)))
                await real_commit(other)

    monkeypatch.setattr(output_content.AsyncSession, "commit", commit_then_delete)
    answer = await save(client, person, site_id, 1, retitled(body["content"], "Harbour Master"))
    assert deleted and answer.status_code == 404, answer.text


async def test_a_posting_deleted_before_make_again_ran_does_not_tell_to_delete_a_site_with_a_text(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, ODALYS)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    assert (await client.post(f"/api/sites/{site_id}/again", headers=person.headers)).status_code == 200
    await change(session_factory, site_id, job_posting_id=None)
    await generate_site_job({"session_factory": session_factory}, site_id)
    failed = await row(session_factory, site_id)
    assert (failed.status, failed.error_message) == ("failed", POSTING_DELETED_HAS_TEXT)
    assert (await client.post(f"/api/sites/{site_id}/retry", headers=person.headers)).json()["build_from"] == "content"
