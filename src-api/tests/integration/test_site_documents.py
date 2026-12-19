"""A site made from chosen documents only (stage D2): the requests and their refusals, the scope
call and the source, what the site is made and tailored from, a job that is overtaken or fails, and
taking the choice back when the published text is not made from it.

The real API and the real worker job on a real database. The model is a stand-in for
`llm_service.complete`, which tells the scope call from the tailoring; the generator's `next build` is
a stand-in that records what it was given. Needs Docker. Invented people only.
"""

import copy
import json
import logging
import uuid
from pathlib import Path

import pytest
from sqlalchemy import select, text as sql_text, update

from app.models.document import Document
from app.models.job_posting import JobPosting
from app.models.output_version import OutputVersion
from app.models.profile import Profile
from app.models.site import Site
from app.services import site_service
from app.services.llm_service import LLMError
from app.services.profile_tailor import build_tailoring_prompt
from app.worker import SITE_ANSWER_UNUSABLE, generate_site_job
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    new_posting,
    session_factory,
    set_model,
)

PROFILE = {
    "basics": {
        "name": "Bramwell Quill",
        "title": "Analyst",
        "email": "bramwell.quill@example.com",
        "phone": "+1 555 0100",
        "summary": "Everything he ever did. MARKER-SUMMARY",
    },
    "experience": [
        {"company": "Northwind Works", "title": "Lead Analyst", "start_date": "2020", "highlights": ["Led."]},
        {"company": "Harbor Light", "title": "Typist", "start_date": "2012", "end_date": "2016"},
    ],
    "education": [{"institution": "Fenmoor University", "degree": "BSc Physics", "end_date": "2011"}],
    "skills": [{"category": "Tools", "items": ["Python"]}],
}

CV = "Bramwell Quill. Lead Analyst at Northwind Works since 2020. Kept the dashboards running. MARKER-CV"
NOTES = "Bramwell built the Tidepool Queue at Northwind Works. MARKER-NOTES"
OTHER = "Typist at Harbor Light, 2012 to 2016. MARKER-OTHER"

SCOPE_CV = {
    "basics": {"title": "Lead Analyst", "summary": "Runs dashboards."},
    "experience": [
        {"company": "Northwind Works", "as_written": "Northwind Works", "title": "Lead Analyst", "start_date": "2020", "highlights": ["Kept the dashboards running."]}
    ],
}
SCOPE_NOTES = {
    "basics": {"title": "Builder", "summary": "Builds queues."},
    "projects": [{"name": "Tidepool Queue", "as_written": "Tidepool Queue", "description": "A queue."}],
}
MADE_UP = {
    "basics": {"name": "Somebody Else", "title": "Principal", "summary": "Tailored.", "phone": "+1 999 9999", "email": "fake@example.net"},
    "experience": [
        {"company": "Northwind Works", "title": "Lead Analyst", "start_date": "2020", "highlights": ["Kept the dashboards running."]},
        {"company": "Acme", "title": "Staff Engineer", "start_date": "2021"},
    ],
    "education": [{"institution": "Made Up College", "degree": "PhD"}],
    "certifications": [{"name": "Certified Invented", "issuer": "Nobody"}],
    "languages": [{"language": "Klingon"}],
}


def is_scope(messages) -> bool:
    return "You prepare the source material" in json.dumps(messages)


class Stand:
    """What stands in for the model and the generator. `calls` holds each call as (kind, messages);
    `scope` and `tailor` are the answers taken in turn (a dict, a text, an Exception; None for a
    tailor that gives back the profile it got); `during` maps a kind to an async function run in the
    middle of such a call; `inputs` is what the generator was given."""

    def __init__(self):
        self.calls, self.scope, self.tailor, self.during = [], [SCOPE_CV], [None], {}
        self.inputs, self.pages, self.breaks = [], {}, False

    def kinds(self) -> list[str]:
        return [kind for kind, _ in self.calls]


@pytest.fixture
def stand(monkeypatch, folders):
    state = Stand()

    async def complete(model, messages, user_id, db, timeout=60, max_tokens=None):
        kind = "scope" if is_scope(messages) else "tailor"
        state.calls.append((kind, copy.deepcopy(messages)))
        if kind in state.during:
            await state.during[kind]()
        queue = state.scope if kind == "scope" else state.tailor
        reply = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(reply, Exception):
            raise reply
        if reply is None:
            body = messages[1]["content"].split("## Professional Profile\n\n", 1)[1].split("\n\n## Target Job Posting", 1)[0]
            return body
        return reply if isinstance(reply, str) else json.dumps(reply)

    async def build(input_path):
        data = json.loads(Path(input_path).read_text())
        state.inputs.append(data["portfolio_data"])
        if state.breaks:
            raise RuntimeError("the build broke")
        out = Path(data["output_dir"])
        out.mkdir(parents=True, exist_ok=True)
        (out / "index.html").write_text(json.dumps(data["portfolio_data"]))

    monkeypatch.setattr("app.services.llm_service.complete", complete)
    monkeypatch.setattr("app.worker.run_generator", build)
    return state


async def add_document(session_factory, person, name, text, status="completed") -> str:
    async with session_factory() as db:
        doc = Document(
            user_id=person.id, filename=name, content_type="text/plain", file_path=f"/nowhere/{uuid.uuid4()}",
            file_size=len(text or ""), parsed_text=text, status=status,
        )
        db.add(doc)
        await db.commit()
        return str(doc.id)


async def run(session_factory, site_id):
    await generate_site_job({"session_factory": session_factory}, str(site_id))


async def row(session_factory, site_id) -> Site:
    async with session_factory() as db:
        return await db.get(Site, uuid.UUID(str(site_id)))


async def change(session_factory, site_id, **values) -> None:
    async with session_factory() as db:
        await db.execute(update(Site).where(Site.id == uuid.UUID(str(site_id))).values(**values))
        await db.commit()


async def nulls(session_factory, site_id) -> str:
    """Which of the four columns are SQL NULL (not JSON null), as 'dsrl' with a dash for each that is not."""
    async with session_factory() as db:
        got = (
            await db.execute(
                sql_text(
                    "SELECT (documents IS NULL)::int, (source IS NULL)::int, (source_read_at IS NULL)::int, (left_out IS NULL)::int "
                    "FROM sites WHERE id = :id"
                ),
                {"id": uuid.UUID(str(site_id))},
            )
        ).one()
    return "".join(c if flag else "-" for c, flag in zip("dsrl", got))


async def versions(session_factory, site_id) -> list[OutputVersion]:
    async with session_factory() as db:
        found = await db.execute(
            select(OutputVersion).where(OutputVersion.site_id == uuid.UUID(str(site_id))).order_by(OutputVersion.created_at)
        )
        return list(found.scalars())


async def portfolio(client, person, ids="absent", **extra):
    body = {"theme": "minimal", **extra}
    if ids != "absent":
        body["document_ids"] = ids
    return await client.post("/api/sites/portfolio", headers=person.headers, json=body)


async def targeted(client, person, posting, ids="absent"):
    body = {"theme": "minimal", "job_posting_id": posting}
    if ids != "absent":
        body["document_ids"] = ids
    return await client.post("/api/sites/targeted", headers=person.headers, json=body)


async def get(client, person, site_id) -> dict:
    return (await client.get(f"/api/sites/{site_id}", headers=person.headers)).json()


async def made_portfolio(client, session_factory, person, ids="absent") -> str:
    response = await portfolio(client, person, ids)
    assert response.status_code == 201, response.text
    await run(session_factory, response.json()["id"])
    return response.json()["id"]


async def made_targeted(client, session_factory, person, ids="absent") -> str:
    response = await targeted(client, person, await new_posting(client, person), ids)
    assert response.status_code == 201, response.text
    await run(session_factory, response.json()["id"])
    return response.json()["id"]


async def two_documents(client, session_factory, person):
    await set_model(client, person)
    return await add_document(session_factory, person, "cv.txt", CV), await add_document(session_factory, person, "other.txt", OTHER)


def shown(content) -> str:
    return json.dumps(content)


# --- a portfolio and a targeted site from chosen documents -----------------------------------


async def test_a_portfolio_from_one_of_two_documents_holds_nothing_of_the_other(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv, other = await two_documents(client, session_factory, person)

    response = await portfolio(client, person, [cv])
    assert response.status_code == 201
    site_id = response.json()["id"]
    assert response.json()["documents"] == [{"id": cv, "name": "cv.txt"}] and response.json()["step"] is None
    await run(session_factory, site_id)

    assert stand.kinds() == ["scope"]
    prompt = json.dumps(stand.calls[0][1])
    assert "MARKER-CV" in prompt and "MARKER-OTHER" not in prompt
    assert "resume" not in prompt.lower() and "portfolio site" in prompt
    assert len(stand.inputs) == 1
    for seen in (shown(stand.inputs[0]), shown((await row(session_factory, site_id)).content)):
        assert "Harbor Light" not in seen and "MARKER-SUMMARY" not in seen and "Fenmoor" not in seen
        assert "Northwind Works" in seen and "bramwell.quill@example.com" in seen
    site = await row(session_factory, site_id)
    assert (site.status, site.tailored, site.documents) == ("ready", True, [{"id": cv, "name": "cv.txt"}])
    assert site.source is not None and site.source_read_at == site.generated_at
    assert any("Harbor Light" in e["label"] for e in site.left_out)

    answer = await get(client, person, site_id)
    assert answer["documents"] == [{"id": cv, "name": "cv.txt"}] == answer["documents_asked"]
    assert answer["tailored"] is True and answer["step"] is None
    assert any("Harbor Light" in e["label"] for e in answer["left_out"])
    listed = (await client.get("/api/sites", headers=person.headers)).json()
    assert listed[0]["documents"] == answer["documents"] and listed[0]["left_out"] == answer["left_out"]


async def test_a_targeted_site_from_documents_cannot_make_anything_up(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv, other = await two_documents(client, session_factory, person)
    stand.tailor = [MADE_UP]
    site_id = await made_targeted(client, session_factory, person, [cv])

    assert stand.kinds() == ["scope", "tailor"]
    system = stand.calls[1][1][0]["content"]
    assert "Use only what this profile says" in system
    user = stand.calls[1][1][1]["content"]
    assert "Kept the dashboards running" in user and "Harbor Light" not in user and "MARKER" not in user.replace("MARKER-CV", "")
    site = await row(session_factory, site_id)
    assert site.status == "ready" and site.tailored is True
    for seen in (shown(site.content), shown({k: v for k, v in stand.inputs[0].items() if k != "jobPosting"})):
        for made_up in ("Acme", "Made Up College", "Certified Invented", "Klingon", "+1 999 9999", "fake@example.net", "Somebody Else", "PhD"):
            assert made_up not in seen, made_up
    assert site.content["basics"]["name"] == "Bramwell Quill"
    assert site.content["basics"]["phone"] == "+1 555 0100"
    assert site.content["basics"]["title"] == "Principal" and site.content["basics"]["summary"] == "Tailored."
    assert [e["company"] for e in site.content["experience"]] == ["Northwind Works"]
    assert "education" not in site.content and "languages" not in site.content


async def test_without_a_choice_nothing_is_different(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    await set_model(client, person)
    # a portfolio: no call at all, and nothing says a model wrote it
    site_id = await made_portfolio(client, session_factory, person)
    assert stand.calls == []
    site = await row(session_factory, site_id)
    assert (site.tailored, site.documents, site.source) == (None, None, None) and "MARKER-SUMMARY" in shown(site.content)
    assert await nulls(session_factory, site_id) == "dsrl"
    # a targeted site: the tailoring prompt is the one it always was
    posting = await new_posting(client, person)
    response = await targeted(client, person, posting)
    await run(session_factory, response.json()["id"])
    assert stand.kinds() == ["tailor"]
    async with session_factory() as db:
        job = (await db.execute(select(JobPosting).where(JobPosting.id == uuid.UUID(posting)))).scalar_one()
        stored = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one().data
    expected = build_tailoring_prompt(
        stored, {"title": job.title, "company": job.company, "description": job.description, "requirements": job.requirements}
    )
    assert stand.calls[0][1] == expected
    assert (await get(client, person, response.json()["id"]))["documents"] is None
    # a targeted site with no model at all is still built from the whole profile
    bare = await new_person(client, PROFILE)
    again = await targeted(client, bare, await new_posting(client, bare))
    assert again.status_code == 201
    await run(session_factory, again.json()["id"])
    assert stand.kinds() == ["tailor"] and (await row(session_factory, again.json()["id"])).tailored is False


# --- the requests and their refusals --------------------------------------------------------


async def test_every_refusal_leaves_the_site_as_it_was(client, session_factory, stand):
    person, stranger = await new_person(client, PROFILE), await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    foreign = await add_document(session_factory, stranger, "theirs.txt", CV)
    waiting = await add_document(session_factory, person, "waiting.pdf", None, status="processing")
    site_id = await made_targeted(client, session_factory, person)
    mine = await made_portfolio(client, session_factory, person)
    before = [await row(session_factory, s) for s in (site_id, mine)]

    posting = await new_posting(client, person)
    for call in (
        lambda ids: portfolio(client, person, ids),
        lambda ids: targeted(client, person, posting, ids),
        lambda ids: client.post(f"/api/sites/{site_id}/again", headers=person.headers, json={"document_ids": ids}),
    ):
        for ids in ([], [foreign], [waiting], [cv, str(uuid.uuid4())]):
            response = await call(ids)
            assert response.status_code == 422 and isinstance(response.json()["detail"], str), (ids, response.text)
    after = [await row(session_factory, s) for s in (site_id, mine)]
    for old, new in zip(before, after):
        assert (old.status, old.documents, old.updated_at, old.source) == (new.status, new.documents, new.updated_at, new.source)
    assert stand.kinds() == ["tailor"]  # only the first targeted site's own tailoring


async def test_a_choice_without_a_model_is_a_400_on_all_three_routes_and_changes_nothing(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    site_id = await made_targeted(client, session_factory, person)
    mine = await made_portfolio(client, session_factory, person)
    before = [await row(session_factory, s) for s in (site_id, mine)]
    posting = await new_posting(client, person)

    answers = [
        await portfolio(client, person, [cv]),
        await targeted(client, person, posting, [cv]),
        await client.post(f"/api/sites/{site_id}/again", headers=person.headers, json={"document_ids": [cv]}),
    ]
    for response in answers:
        assert response.status_code == 400 and "No AI model" in response.json()["detail"], response.text
    async with session_factory() as db:
        assert len((await db.execute(select(Site.id))).all()) == 2
    for old, new in zip(before, [await row(session_factory, s) for s in (site_id, mine)]):
        assert (old.status, old.documents, old.updated_at, old.build_from) == (new.status, new.documents, new.updated_at, new.build_from)
    # without a choice a model is not needed, and `again` takes no body at all
    assert (await portfolio(client, person)).status_code == 201
    assert (await client.post(f"/api/sites/{site_id}/again", headers=person.headers)).status_code == 200


async def test_what_is_impossible_anyway_is_said_before_the_model_and_the_documents(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)  # and no model
    other = await new_person(client, PROFILE)
    await set_model(client, other)
    # a portfolio is a portfolio: only a targeted site can be made again
    mine = await made_portfolio(client, session_factory, person)
    refused = await client.post(f"/api/sites/{mine}/again", headers=person.headers, json={"document_ids": [cv]})
    assert refused.status_code == 400 and "Only a site made for a job posting" in refused.json()["detail"]
    # a posting that is not there
    missing = await targeted(client, person, str(uuid.uuid4()), [cv])
    assert missing.status_code == 404
    # a site being made
    posting = await new_posting(client, person)
    queued = (await targeted(client, person, posting)).json()["id"]
    busy = await client.post(f"/api/sites/{queued}/again", headers=person.headers, json={"document_ids": [cv]})
    assert busy.status_code == 409
    # no username, no profile
    nameless = await client.post(
        "/api/auth/register", json={"email": f"n-{uuid.uuid4().hex[:6]}@example.com", "password": "SecurePass123!"}
    )
    headers = {"Authorization": f"Bearer {nameless.json()['access_token']}"}
    nothing = await client.post("/api/sites/portfolio", headers=headers, json={"theme": "minimal", "document_ids": [cv]})
    assert nothing.status_code == 400 and "username" in nothing.json()["detail"]


async def test_an_address_that_is_taken_is_said_before_the_choice(client, session_factory, stand):
    first = await new_person(client, PROFILE)
    await made_portfolio(client, session_factory, first)
    async with session_factory() as db:
        mine = (await db.execute(select(Site))).scalar_one()
    second = await new_person(client, PROFILE)
    cv = await add_document(session_factory, second, "cv.txt", CV)  # no model either
    async with session_factory() as db:
        await db.execute(update(Site).where(Site.id == mine.id).values(output_path=second.username))
        await db.commit()
    response = await portfolio(client, second, [cv])
    assert response.status_code == 409
    again = await targeted(client, second, await new_posting(client, second), [cv])
    assert again.status_code == 409
    async with session_factory() as db:
        assert len((await db.execute(select(Site.id))).all()) == 1


async def test_a_new_row_and_a_requeued_one_both_carry_the_choice_as_sql_null_or_value(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv, other = await two_documents(client, session_factory, person)
    first = await portfolio(client, person)
    assert await nulls(session_factory, first.json()["id"]) == "dsrl"
    second = await portfolio(client, person, [cv])
    assert second.json()["id"] == first.json()["id"] and await nulls(session_factory, first.json()["id"]) == "-srl"
    third = await portfolio(client, person, None)
    assert third.status_code == 201 and await nulls(session_factory, first.json()["id"]) == "dsrl"


async def test_a_request_that_lost_the_race_to_make_the_portfolio_hands_the_choice_on(client, session_factory, stand, monkeypatch):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    existing = await portfolio(client, person)
    real = site_service._own_portfolio
    calls = []

    async def blind_once(db, user_id):
        calls.append(1)
        return None if len(calls) <= 2 else await real(db, user_id)

    monkeypatch.setattr(site_service, "_own_portfolio", blind_once)
    answer = await portfolio(client, person, [cv])
    assert answer.status_code == 201 and answer.json()["id"] == existing.json()["id"]
    assert (await row(session_factory, existing.json()["id"])).documents == [{"id": cv, "name": "cv.txt"}]


# --- Retry, Regenerate and the source ---------------------------------------------------------


async def test_retry_after_a_failed_build_uses_the_stored_source_and_its_date(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = (await portfolio(client, person, [cv])).json()["id"]
    stand.breaks = True
    await run(session_factory, site_id)
    failed = await row(session_factory, site_id)
    assert failed.status == "failed" and failed.source is not None and stand.kinds() == ["scope"]
    answer = await get(client, person, site_id)
    assert answer["documents"] == [{"id": cv, "name": "cv.txt"}] and answer["build_from"] == "profile"

    # the profile is edited before the Retry
    edited = {**PROFILE, "basics": {**PROFILE["basics"], "title": "Chief Analyst"}}
    assert (await client.put("/api/profile", headers=person.headers, json=edited)).status_code == 200
    # nor does the Retry need a model: the source is there
    assert (await client.delete("/api/settings/api-keys/anthropic", headers=person.headers)).status_code == 204
    stand.breaks = False
    retried = await client.post(f"/api/sites/{site_id}/retry", headers=person.headers)
    assert retried.status_code == 200 and retried.json()["documents"] == answer["documents"]
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert site.status == "ready" and stand.kinds() == ["scope"]  # no second scope call
    assert site.generated_at == failed.source_read_at == site.source_read_at
    assert (await get(client, person, site_id))["stale"] is True
    assert "Chief Analyst" not in shown(site.content)


async def test_regenerate_with_another_choice_does_not_use_the_old_source(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv, other = await two_documents(client, session_factory, person)
    notes = await add_document(session_factory, person, "notes.txt", NOTES)
    site_id = await made_portfolio(client, session_factory, person, [cv])
    assert "Northwind" in shown((await row(session_factory, site_id)).content)

    stand.scope = [SCOPE_NOTES]
    response = await portfolio(client, person, [notes])
    assert await nulls(session_factory, site_id) == "-srl"
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert stand.kinds() == ["scope", "scope"]
    assert "Tidepool Queue" in shown(site.content) and "Northwind" not in shown(site.content)
    assert site.documents == [{"id": notes, "name": "notes.txt"}]
    # back to the whole profile: all four are null, and the page is the profile
    await portfolio(client, person, None)
    assert await nulls(session_factory, site_id) == "dsrl"
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert stand.kinds() == ["scope", "scope"] and site.tailored is None and "Harbor Light" in shown(site.content)
    answer = await get(client, person, site_id)
    assert (answer["documents"], answer["documents_asked"], answer["left_out"], answer["tailored"]) == (None, None, None, None)


async def test_the_old_text_of_a_portfolio_made_from_documents_is_kept_but_a_plain_one_is_not(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = await made_portfolio(client, session_factory, person)  # the profile itself
    await portfolio(client, person, [cv])
    await run(session_factory, site_id)
    assert await versions(session_factory, site_id) == []  # a whole-profile portfolio nobody edited
    await portfolio(client, person, None)
    await run(session_factory, site_id)
    [kept] = await versions(session_factory, site_id)  # a model wrote the one from documents
    assert kept.reason == "again" and "MARKER-SUMMARY" not in shown(kept.content) and "Northwind" in shown(kept.content)
    await portfolio(client, person, None)
    await run(session_factory, site_id)
    assert len(await versions(session_factory, site_id)) == 1  # whole profile again: nothing new to keep


# --- overtaken, deleted, or failing -----------------------------------------------------------


@pytest.mark.parametrize("second", ["another", "whole", "same"])
async def test_a_portfolio_asked_for_again_while_the_scope_runs_publishes_nothing_and_stores_no_source(
    client, session_factory, stand, second
):
    person = await new_person(client, PROFILE)
    cv, other = await two_documents(client, session_factory, person)
    notes = await add_document(session_factory, person, "notes.txt", NOTES)
    first = await portfolio(client, person, [cv])
    site_id = first.json()["id"]
    stand.scope = [SCOPE_CV, SCOPE_CV if second == "same" else SCOPE_NOTES]
    ids = {"another": [notes], "whole": None, "same": [cv]}[second]

    async def asked_again():
        assert (await portfolio(client, person, ids)).status_code == 201

    stand.during["scope"] = asked_again
    await run(session_factory, site_id)  # the first job
    assert stand.inputs == []
    site = await row(session_factory, site_id)
    assert (site.status, site.source, site.content) == ("queued", None, None)
    assert site.documents == (None if ids is None else [{"id": ids[0], "name": "notes.txt" if second == "another" else "cv.txt"}])

    del stand.during["scope"]
    await run(session_factory, site_id)  # the one that replaced it, from its own choice
    site = await row(session_factory, site_id)
    assert site.status == "ready" and len(stand.inputs) == 1
    seen = shown(site.content)
    if second == "another":
        assert "Tidepool Queue" in seen and "Northwind" not in seen
    elif second == "whole":
        assert "Harbor Light" in seen and site.source is None
    else:
        assert "Northwind" in seen and "Harbor Light" not in seen


async def test_a_site_deleted_while_the_scope_runs_leaves_nothing_behind(client, session_factory, stand, folders):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = (await targeted(client, person, await new_posting(client, person), [cv])).json()["id"]

    async def deleted():
        assert (await client.delete(f"/api/sites/{site_id}", headers=person.headers)).status_code == 204

    stand.during["scope"] = deleted
    await run(session_factory, site_id)
    assert stand.inputs == [] and await row(session_factory, site_id) is None
    assert stand.kinds() == ["scope"]


@pytest.mark.parametrize("choice", ["another", "whole", "same"])
async def test_a_targeted_site_replaced_while_the_tailoring_runs_is_not_published_unless_it_is_the_same_choice(
    client, session_factory, stand, choice
):
    person = await new_person(client, PROFILE)
    cv, other = await two_documents(client, session_factory, person)
    site_id = (await targeted(client, person, await new_posting(client, person), [cv])).json()["id"]
    stand.tailor = [{"basics": {"title": "Tailored"}, "experience": SCOPE_CV["experience"]}]
    replaced = {"another": [{"id": other, "name": "other.txt"}], "whole": None, "same": [{"id": cv, "name": "cv.txt"}]}[choice]

    async def asked_again():
        # What `again` writes when the row can be asked for again: the new choice, no source, queued.
        await change(session_factory, site_id, status="queued", documents=replaced, source=None, source_read_at=None, left_out=None)

    stand.during["tailor"] = asked_again
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    if choice == "same":
        assert len(stand.inputs) == 1 and site.content is not None and site.status == "queued"
    else:
        assert stand.inputs == [] and site.content is None and site.documents == replaced
        assert site.status == "queued"


async def test_the_whole_profile_replaced_by_a_choice_while_a_targeted_site_is_tailored_stops_the_build(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = (await targeted(client, person, await new_posting(client, person))).json()["id"]

    async def asked_again():
        await change(session_factory, site_id, status="queued", documents=[{"id": cv, "name": "cv.txt"}])

    stand.during["tailor"] = asked_again
    await run(session_factory, site_id)
    assert stand.inputs == [] and (await row(session_factory, site_id)).content is None


FAILURES = {
    "document deleted": ("One of the documents this site was to be made from has been deleted, so nothing was published. "
                         "Regenerate the portfolio with a new choice."),
    "no model": "No AI model is set up",
    "nothing found": ("Nothing that belongs on a site was found in the documents you chose, so nothing was published. "
                      "Regenerate the portfolio with other documents."),
    "unreadable": SITE_ANSWER_UNUSABLE,
}


@pytest.mark.parametrize("failure", list(FAILURES))
async def test_a_making_from_documents_that_cannot_be_done_keeps_the_old_page_and_text(client, session_factory, stand, failure):
    person = await new_person(client, PROFILE)
    cv, other = await two_documents(client, session_factory, person)
    site_id = await made_portfolio(client, session_factory, person)
    old = await row(session_factory, site_id)
    page = (Path((await _output(session_factory, site_id))) / "index.html").read_text()

    if failure == "nothing found":
        stand.scope = [{"experience": []}]
    elif failure == "unreadable":
        stand.scope = ["no json at all"]
    assert (await portfolio(client, person, [cv])).status_code == 201
    if failure == "document deleted":
        async with session_factory() as db:
            await db.delete(await db.get(Document, uuid.UUID(cv)))
            await db.commit()
    if failure == "no model":
        assert (await client.delete("/api/settings/api-keys/anthropic", headers=person.headers)).status_code == 204
    await run(session_factory, site_id)

    site = await row(session_factory, site_id)
    assert site.status == "failed" and FAILURES[failure] in site.error_message
    assert (site.content, site.revision, site.generated_at) == (old.content, old.revision, old.generated_at)
    assert (Path(await _output(session_factory, site_id)) / "index.html").read_text() == page
    assert len(stand.inputs) == 1  # only the first, plain build
    if failure == "no model":
        assert stand.kinds() == []  # never the whole profile instead, and never a call
    # the row says what was asked, and the old text is not said to be made from it
    answer = await get(client, person, site_id)
    assert answer["status"] == "failed" and answer["documents_asked"] is not None


async def _output(session_factory, site_id) -> str:
    from app.config import settings

    site = await row(session_factory, site_id)
    return str(Path(settings.output_dir) / site.output_path)


async def test_an_ai_error_with_a_document_in_its_words_is_not_in_the_log(client, session_factory, stand, caplog):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    stand.scope = [LLMError("The provider said: MARKER-CV Northwind Works Lead Analyst", kind="unavailable")]
    site_id = (await portfolio(client, person, [cv])).json()["id"]
    with caplog.at_level(logging.DEBUG):
        await run(session_factory, site_id)
    assert (await row(session_factory, site_id)).status == "failed"
    log = "\n".join(r.getMessage() + (r.exc_text or "") for r in caplog.records)
    assert "MARKER-CV" not in log and "Northwind" not in log and "unavailable" in log
    assert not any(r.exc_info for r in caplog.records if "Failed to generate site" in r.getMessage())


# --- taking the choice back --------------------------------------------------------------------


async def _opened(client, person, site_id) -> dict:
    return (await client.get(f"/api/sites/{site_id}/content", headers=person.headers)).json()


async def _with_a_failed_choice(client, session_factory, stand, person, cv, how):
    """A portfolio of text T0 and an edited T1 (so that a version of T0 exists), then a Regenerate
    with a choice that failed, in the scope or in the build."""
    site_id = await made_portfolio(client, session_factory, person)
    opened = await _opened(client, person, site_id)
    edited = {**opened["content"], "basics": {**opened["content"]["basics"], "title": "Edited by hand"}}
    saved = await client.put(
        f"/api/sites/{site_id}/content", headers=person.headers, json={"revision": opened["revision"], "content": edited}
    )
    assert saved.status_code == 200
    await run(session_factory, site_id)
    [first] = await versions(session_factory, site_id)
    assert (await portfolio(client, person, [cv])).status_code == 201
    if how == "scope":
        stand.scope = [LLMError("The model is down.", kind="unavailable")]
    else:
        stand.breaks = True
    await run(session_factory, site_id)
    assert (await row(session_factory, site_id)).status == "failed"
    stand.breaks = False
    return site_id, first, edited


@pytest.mark.parametrize("how", ["scope", "build"])
@pytest.mark.parametrize("then", ["save", "publish this text", "put back"])
async def test_after_a_failed_regenerate_with_a_choice_the_old_text_is_published_and_the_row_stops_saying_made_from(
    client, session_factory, stand, how, then
):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id, first, edited = await _with_a_failed_choice(client, session_factory, stand, person, cv, how)
    asked = [{"id": cv, "name": "cv.txt"}]
    assert (await get(client, person, site_id))["documents"] == asked  # "Making it from 1 document failed"
    calls = len(stand.calls)
    opened = await _opened(client, person, site_id)
    assert opened["content"]["basics"]["title"] == "Edited by hand"

    if then == "save":
        again = {**edited, "basics": {**edited["basics"], "title": "Edited once more"}}
        answer = await client.put(
            f"/api/sites/{site_id}/content", headers=person.headers, json={"revision": opened["revision"], "content": again}
        )
    elif then == "publish this text":
        answer = await client.put(
            f"/api/sites/{site_id}/content", headers=person.headers, json={"revision": opened["revision"], "content": edited}
        )
    else:
        answer = await client.post(
            f"/api/sites/{site_id}/versions/{first.id}/put-back", headers=person.headers, json={"revision": opened["revision"]}
        )
    assert answer.status_code == 200, answer.text
    body = answer.json()["site"]
    assert (body["status"], body["build_from"]) == ("queued", "content")
    assert (body["documents"], body["left_out"], body["documents_asked"]) == (None, None, asked)
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert site.status == "ready" and len(stand.calls) == calls  # no model call for a text that is there
    assert (site.documents, site.source, site.source_read_at, site.left_out) == (asked, None, None, None)
    final = await get(client, person, site_id)
    assert (final["documents"], final["left_out"], final["documents_asked"], final["step"]) == (None, None, asked, None)
    page = json.loads((Path(await _output(session_factory, site_id)) / "index.html").read_text())
    assert "Harbor Light" in shown(page)  # the old text, which is made of the whole profile


async def test_a_save_on_a_ready_site_made_from_documents_keeps_them_and_a_put_back_from_before_the_last_build_takes_them_back(
    client, session_factory, stand
):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = await made_portfolio(client, session_factory, person)
    opened = await _opened(client, person, site_id)
    older = {**opened["content"], "basics": {**opened["content"]["basics"], "title": "Before the documents"}}
    assert (
        await client.put(f"/api/sites/{site_id}/content", headers=person.headers, json={"revision": opened["revision"], "content": older})
    ).status_code == 200
    await run(session_factory, site_id)
    await portfolio(client, person, [cv])
    await run(session_factory, site_id)  # the old text is kept as 'again'
    asked = [{"id": cv, "name": "cv.txt"}]

    opened = await _opened(client, person, site_id)
    mine = {**opened["content"], "basics": {**opened["content"]["basics"], "title": "Edited from documents"}}
    saved = await client.put(
        f"/api/sites/{site_id}/content", headers=person.headers, json={"revision": opened["revision"], "content": mine}
    )
    assert saved.status_code == 200
    body = saved.json()["site"]
    assert body["documents"] == asked and body["left_out"] is not None and body["documents_asked"] == asked
    await run(session_factory, site_id)
    kept = await versions(session_factory, site_id)
    after_the_build = next(v for v in kept if v.reason == "edit" and v.content["basics"]["title"] == "Lead Analyst")
    before_the_build = next(v for v in kept if v.reason == "again")
    assert after_the_build.created_at > before_the_build.created_at

    opened = await _opened(client, person, site_id)
    back = await client.post(
        f"/api/sites/{site_id}/versions/{after_the_build.id}/put-back", headers=person.headers, json={"revision": opened["revision"]}
    )
    assert back.status_code == 200 and back.json()["site"]["documents"] == asked
    await run(session_factory, site_id)
    opened = await _opened(client, person, site_id)
    back = await client.post(
        f"/api/sites/{site_id}/versions/{before_the_build.id}/put-back", headers=person.headers, json={"revision": opened["revision"]}
    )
    assert back.status_code == 200
    body = back.json()["site"]
    assert (body["documents"], body["left_out"], body["documents_asked"]) == (None, None, asked)
    await run(session_factory, site_id)
    assert (await nulls(session_factory, site_id)) == "-srl"
    assert "Before the documents" in shown((await row(session_factory, site_id)).content)


async def test_retry_of_a_targeted_site_whose_posting_is_gone_publishes_its_text_and_takes_the_choice_back(
    client, session_factory, stand
):
    person = await new_person(client, PROFILE)
    cv, other = await two_documents(client, session_factory, person)
    posting = await new_posting(client, person)
    site_id = (await targeted(client, person, posting, [cv])).json()["id"]
    stand.tailor = [{"basics": {"title": "Tailored"}, "experience": SCOPE_CV["experience"]}]
    await run(session_factory, site_id)
    old = await row(session_factory, site_id)
    assert old.status == "ready" and old.source is not None

    asked = [{"id": other, "name": "other.txt"}]
    assert (await client.post(f"/api/sites/{site_id}/again", headers=person.headers, json={"document_ids": [other]})).status_code == 200
    stand.scope = [LLMError("The model is down.", kind="unavailable")]
    await run(session_factory, site_id)
    assert (await row(session_factory, site_id)).status == "failed"
    async with session_factory() as db:
        await db.delete(await db.get(JobPosting, uuid.UUID(posting)))
        await db.commit()
    calls = len(stand.calls)

    retried = await client.post(f"/api/sites/{site_id}/retry", headers=person.headers)
    assert retried.status_code == 200
    body = retried.json()
    assert (body["build_from"], body["documents"], body["left_out"], body["documents_asked"]) == ("content", None, None, asked)
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert site.status == "ready" and len(stand.calls) == calls and site.content == old.content
    assert (site.documents, site.source, site.source_read_at, site.left_out) == (asked, None, None, None)


async def test_a_retry_that_keeps_building_from_the_profile_keeps_the_source(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = (await portfolio(client, person, [cv])).json()["id"]
    stand.breaks = True
    await run(session_factory, site_id)
    before = await row(session_factory, site_id)
    assert (await client.post(f"/api/sites/{site_id}/retry", headers=person.headers)).status_code == 200
    after = await row(session_factory, site_id)
    assert (after.source, after.source_read_at, after.left_out, after.documents) == (
        before.source, before.source_read_at, before.left_out, before.documents,
    )


async def test_the_list_does_not_read_the_source_and_the_step_is_reading_while_it_is_made(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = (await portfolio(client, person, [cv])).json()["id"]
    seen = []

    async def looking():
        seen.append((await get(client, person, site_id))["step"])
        listed = (await client.get("/api/sites", headers=person.headers)).json()
        seen.append(listed[0]["step"])

    stand.during["scope"] = looking
    await run(session_factory, site_id)
    assert seen == ["reading", "reading"]
    assert (await get(client, person, site_id))["step"] is None


# --- nothing of a making that was replaced becomes public --------------------------------------


def _page(site) -> str:
    from app.config import settings

    return (Path(settings.output_dir) / site.output_path / "index.html").read_text()


def _watch_build(monkeypatch, hook=None):
    """The generator as the worker runs it: one build at a time, with `hook` run once inside it."""
    import app.services.site_generator as generator
    import app.worker as worker

    real = worker.run_generator
    once: list[int] = []

    async def build(path):
        async with generator._generator_lock:
            if hook is not None and not once:
                once.append(1)
                await hook()
            await real(path)

    monkeypatch.setattr("app.worker.run_generator", build)


@pytest.mark.parametrize("when", ["builds", "waits"])
async def test_a_whole_profile_replaced_by_a_choice_is_never_public_even_when_the_second_job_fails(
    client, session_factory, stand, monkeypatch, when
):
    import asyncio

    import app.services.site_generator as generator

    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = await made_portfolio(client, session_factory, person, [cv])
    before = await row(session_factory, site_id)
    page = _page(before)
    assert "Harbor Light" not in page

    assert (await portfolio(client, person, None)).status_code == 201  # by mistake: the whole profile

    async def at_once_only_from_the_cv():
        assert (await portfolio(client, person, [cv])).status_code == 201

    if when == "builds":
        _watch_build(monkeypatch, at_once_only_from_the_cv)
        await run(session_factory, site_id)
    else:
        _watch_build(monkeypatch)
        await generator._generator_lock.acquire()
        job = asyncio.create_task(run(session_factory, site_id))
        try:
            await asyncio.sleep(1)  # the job is built and waits for the generator
            await at_once_only_from_the_cv()
        finally:
            generator._generator_lock.release()
        await job
    after = await row(session_factory, site_id)
    assert _page(after) == page and "Harbor Light" not in _page(after)
    assert after.content == before.content and after.revision == before.revision
    assert after.status == "queued" and after.documents == [{"id": cv, "name": "cv.txt"}]

    # the job that replaced it fails for lack of a model: the page and the text from before stay
    assert (await client.delete("/api/settings/api-keys/anthropic", headers=person.headers)).status_code == 204
    await run(session_factory, site_id)
    failed = await row(session_factory, site_id)
    assert failed.status == "failed" and "No AI model" in failed.error_message
    assert _page(failed) == page and failed.content == before.content


async def test_a_choice_replaced_by_another_while_it_builds_publishes_only_the_last(client, session_factory, stand, monkeypatch):
    person = await new_person(client, PROFILE)
    cv, other = await two_documents(client, session_factory, person)
    notes = await add_document(session_factory, person, "notes.txt", NOTES)
    site_id = (await portfolio(client, person, [cv])).json()["id"]
    stand.scope = [SCOPE_CV, SCOPE_NOTES]

    async def another():
        assert (await portfolio(client, person, [notes])).status_code == 201

    _watch_build(monkeypatch, another)
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert site.content is None and site.status == "queued" and not (Path(await _output(session_factory, site_id)) / "index.html").exists()
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert site.status == "ready" and "Tidepool" in _page(site) and "Northwind" not in _page(site)


async def test_the_same_choice_asked_for_twice_goes_on_as_before(client, session_factory, stand, monkeypatch):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = (await portfolio(client, person, [cv])).json()["id"]

    async def again():
        assert (await portfolio(client, person, [cv])).status_code == 201

    _watch_build(monkeypatch, again)
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert "Northwind" in _page(site) and site.content is not None and site.status == "queued"


async def test_a_saved_text_waiting_to_be_published_is_not_overtaken_by_a_build_from_the_profile(client, session_factory, stand, monkeypatch):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = await made_portfolio(client, session_factory, person, None)
    before = await row(session_factory, site_id)
    page = _page(before)
    assert (await portfolio(client, person, None)).status_code == 201

    async def saved_meanwhile():
        # What a save does once the site is no longer being made from the profile.
        await change(session_factory, site_id, build_from="content")

    _watch_build(monkeypatch, saved_meanwhile)
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert _page(site) == page and site.content == before.content and site.revision == before.revision


async def test_a_text_being_published_is_not_published_when_documents_were_asked_for_meanwhile(client, session_factory, stand, monkeypatch):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = await made_portfolio(client, session_factory, person, None)
    opened = await _opened(client, person, site_id)
    edited = {**opened["content"], "basics": {**opened["content"]["basics"], "title": "Saved title"}}
    saved = await client.put(f"/api/sites/{site_id}/content", headers=person.headers, json={"revision": opened["revision"], "content": edited})
    assert saved.status_code == 200
    assert (await portfolio(client, person, [cv])).status_code == 201  # before the save's job began
    await run(session_factory, site_id)  # the save's job: the row is another making now
    assert "Saved title" not in _page(await row(session_factory, site_id))
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert site.status == "ready" and "Northwind" in _page(site) and "Harbor Light" not in _page(site)
    assert any("Saved title" in shown(v.content) for v in await versions(session_factory, site_id))


async def test_a_site_deleted_while_it_builds_leaves_no_folder(client, session_factory, stand, monkeypatch, folders):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = (await targeted(client, person, await new_posting(client, person), [cv])).json()["id"]
    out = Path(await _output(session_factory, site_id))

    async def deleted():
        assert (await client.delete(f"/api/sites/{site_id}", headers=person.headers)).status_code == 204

    _watch_build(monkeypatch, deleted)
    await run(session_factory, site_id)
    assert not out.exists() and not (folders / "generation" / site_id).exists()


async def test_the_build_goes_into_a_folder_of_the_job_and_the_public_folder_gets_every_file(
    client, session_factory, stand, folders, monkeypatch
):
    import app.worker as worker

    seen = []
    stand_build = worker.run_generator

    async def build(path):
        data = json.loads(Path(path).read_text())
        seen.append(data["output_dir"])
        out = Path(data["output_dir"])
        (out / "_next/static").mkdir(parents=True, exist_ok=True)
        (out / "_next/static/app.js").write_text("// script")
        await stand_build(path)

    person = await new_person(client, PROFILE)
    site_id = await made_portfolio(client, session_factory, person)
    public = Path(await _output(session_factory, site_id))
    (public / "preview").mkdir(parents=True)  # what an earlier generator published
    (public / "preview/index.html").write_text("old")
    (public / "keep.txt").write_text("not ours to remove")
    monkeypatch.setattr("app.worker.run_generator", build)
    await portfolio(client, person, None)
    await run(session_factory, site_id)
    assert seen == [str(folders / "generation" / site_id / "site")]
    assert (public / "_next/static/app.js").read_text() == "// script" and (public / "index.html").is_file()
    assert not (public / "preview").exists() and (public / "keep.txt").exists()
    assert not (folders / "generation" / site_id).exists()


# --- a source used again has today's contact details ---------------------------------------------


@pytest.mark.parametrize("kind", ["portfolio", "targeted"])
async def test_retry_with_the_stored_source_publishes_todays_contact_details(client, session_factory, stand, kind):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    stand.breaks = True
    site_id = await (made_portfolio if kind == "portfolio" else made_targeted)(client, session_factory, person, [cv])
    failed = await row(session_factory, site_id)
    assert failed.status == "failed" and failed.source["basics"]["phone"] == "+1 555 0100"
    edited = json.loads(json.dumps(PROFILE))
    del edited["basics"]["phone"]
    edited["basics"]["email"] = "bramwell.new@example.com"
    assert (await client.put("/api/profile", headers=person.headers, json=edited)).status_code == 200
    stand.breaks = False
    assert (await client.post(f"/api/sites/{site_id}/retry", headers=person.headers)).status_code == 200
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    assert site.status == "ready" and stand.kinds().count("scope") == 1
    assert "555 0100" not in _page(site) and "555 0100" not in shown(site.content)
    assert site.content["basics"]["email"] == "bramwell.new@example.com" and "phone" not in site.content["basics"]
    assert site.source["basics"]["phone"] == "+1 555 0100" and site.source_read_at == failed.source_read_at


# --- a request from a page that is behind -------------------------------------------------------


async def _with_a_choice(client, session_factory, stand):
    person = await new_person(client, PROFILE)
    cv, other = await two_documents(client, session_factory, person)
    pid = await made_portfolio(client, session_factory, person, [cv])
    tid = await made_targeted(client, session_factory, person, [cv, other])
    return person, cv, other, pid, tid


def _routes(client, person, pid, tid):
    async def portfolio_route(**body):
        return await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal", **body})

    async def again_route(**body):
        return await client.post(f"/api/sites/{tid}/again", headers=person.headers, json=body or None)

    return {"portfolio": portfolio_route, "again": again_route}


@pytest.mark.parametrize("route", ["portfolio", "again"])
async def test_a_page_that_shows_another_choice_than_the_row_is_refused_and_nothing_is_started(client, session_factory, stand, route):
    from app.services.site_service import STALE_PAGE, STALE_SEEN

    person, cv, other, pid, tid = await _with_a_choice(client, session_factory, stand)
    send = _routes(client, person, pid, tid)[route]
    target = pid if route == "portfolio" else tid
    row_ids = [cv] if route == "portfolio" else [cv, other]
    before = await row(session_factory, target)

    for body, sentence in (
        ({"document_ids": row_ids, "documents_seen": []}, STALE_SEEN),
        ({"document_ids": row_ids, "documents_seen": None}, STALE_SEEN),  # the page saw no choice, the row has one
        ({"document_ids": None, "documents_seen": [other] if route == "portfolio" else [cv]}, STALE_SEEN),
        ({"document_ids": row_ids}, None),  # no documents_seen at all: an old page that does send the field
        ({}, STALE_PAGE),  # a body without document_ids: a page from before this version
        ({"documents_seen": row_ids}, STALE_PAGE),
    ):
        answer = await send(**body)
        if sentence is None:
            assert answer.status_code in (200, 201), (body, answer.text)
            await run(session_factory, target)
            before = await row(session_factory, target)
            continue
        assert answer.status_code == 409 and answer.json()["detail"] == sentence, (body, answer.text)
        now = await row(session_factory, target)
        assert (now.status, now.documents, now.updated_at, now.source) == (before.status, before.documents, before.updated_at, before.source)
    assert stand.kinds().count("scope") >= 2

    # the same ids in another order, or an explicit null on a row without a choice, go through
    ok = await send(document_ids=row_ids, documents_seen=list(reversed(row_ids)))
    assert ok.status_code in (200, 201), ok.text
    await run(session_factory, target)
    whole = await send(document_ids=None, documents_seen=row_ids)
    assert whole.status_code in (200, 201)
    await run(session_factory, target)
    assert (await row(session_factory, target)).documents is None
    # without a choice on the row a body with no field is not behind anything
    plain = await send()
    assert plain.status_code in (200, 201), plain.text


async def test_an_explicit_null_without_documents_seen_is_the_whole_profile_as_before(client, session_factory, stand):
    person, cv, other, pid, tid = await _with_a_choice(client, session_factory, stand)
    answer = await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal", "document_ids": None})
    assert answer.status_code == 201 and answer.json()["documents"] is None
    fresh = await new_person(client, PROFILE)  # no portfolio yet: nothing to be behind
    assert (await client.post("/api/sites/portfolio", headers=fresh.headers, json={"theme": "minimal"})).status_code == 201


# --- a build from the text needs the row to say so still -------------------------------------------


async def test_a_text_put_back_is_not_published_when_the_same_choice_is_asked_for_while_it_is_published(
    client, session_factory, stand, monkeypatch
):
    person = await new_person(client, PROFILE)
    cv, _ = await two_documents(client, session_factory, person)
    site_id = await made_portfolio(client, session_factory, person)  # the whole profile
    opened = await _opened(client, person, site_id)
    edited = {**opened["content"], "basics": {**opened["content"]["basics"], "title": "Edited by hand"}}
    assert (
        await client.put(f"/api/sites/{site_id}/content", headers=person.headers, json={"revision": opened["revision"], "content": edited})
    ).status_code == 200
    await run(session_factory, site_id)
    [whole] = await versions(session_factory, site_id)
    assert (await portfolio(client, person, None)).status_code == 201
    assert (await portfolio(client, person, [cv])).status_code == 201
    await run(session_factory, site_id)  # made from cv.txt
    from_cv = await row(session_factory, site_id)
    page = _page(from_cv)
    assert "Harbor Light" not in page and from_cv.status == "ready"

    opened = await _opened(client, person, site_id)
    back = await client.post(
        f"/api/sites/{site_id}/versions/{whole.id}/put-back", headers=person.headers, json={"revision": opened["revision"]}
    )
    assert back.status_code == 200

    async def asked_again():
        # while that is published, the same choice is asked for again
        assert (await portfolio(client, person, [cv], documents_seen=[cv])).status_code == 201

    _watch_build(monkeypatch, asked_again)
    await run(session_factory, site_id)  # the put back's job: the row is another making now
    now = await row(session_factory, site_id)
    assert _page(now) == page and "Harbor Light" not in _page(now)

    # and when the job that replaced it fails, the whole-profile page never went public
    stand.scope = [LLMError("The model is down.", kind="unavailable")]
    await run(session_factory, site_id)
    failed = await row(session_factory, site_id)
    assert failed.status == "failed" and _page(failed) == page and "Harbor Light" not in _page(failed)
    answer = await get(client, person, site_id)
    assert (answer["status"], answer["build_from"], answer["documents"]) == ("failed", "profile", [{"id": cv, "name": "cv.txt"}])


@pytest.mark.parametrize("second", ["succeeds", "fails"])
async def test_a_quick_regenerate_after_a_save_keeps_the_saved_text_until_the_second_job_is_done(
    client, session_factory, stand, monkeypatch, second
):
    person = await new_person(client, PROFILE)
    site_id = await made_portfolio(client, session_factory, person)
    old_page = _page(await row(session_factory, site_id))
    opened = await _opened(client, person, site_id)
    saved = {**opened["content"], "basics": {**opened["content"]["basics"], "title": "Saved title"}}
    assert (
        await client.put(f"/api/sites/{site_id}/content", headers=person.headers, json={"revision": opened["revision"], "content": saved})
    ).status_code == 200

    async def asked_again():
        assert (await portfolio(client, person, None)).status_code == 201

    _watch_build(monkeypatch, asked_again)
    await run(session_factory, site_id)  # the save's job: stands down
    site = await row(session_factory, site_id)
    assert _page(site) == old_page and site.content["basics"]["title"] == "Saved title" and site.status == "queued"

    stand.breaks = second == "fails"
    await run(session_factory, site_id)
    site = await row(session_factory, site_id)
    if second == "succeeds":
        assert site.status == "ready" and "Saved title" not in _page(site) and site.content["basics"]["title"] == "Analyst"
        assert any(v.reason == "again" and v.content["basics"]["title"] == "Saved title" for v in await versions(session_factory, site_id))
    else:
        # nothing public changed, and the stored text is the saved one that was never published
        assert site.status == "failed" and _page(site) == old_page and site.content["basics"]["title"] == "Saved title"
        assert (await get(client, person, site_id))["build_from"] == "profile"


# --- the copy and the store are never cut in two -----------------------------------------------


async def test_a_job_cancelled_while_it_copies_ends_the_copy_and_the_store_first(client, session_factory, stand, monkeypatch):
    import asyncio
    import threading
    import time

    import app.worker as worker

    person = await new_person(client, PROFILE)
    site_id = (await portfolio(client, person)).json()["id"]
    started, real = threading.Event(), worker.publish_pages

    def slow(built, public):
        started.set()
        time.sleep(1.5)
        real(built, public)

    monkeypatch.setattr("app.worker.publish_pages", slow)
    job = asyncio.create_task(run(session_factory, site_id))
    while not started.is_set():
        await asyncio.sleep(0.05)
    job.cancel()
    with pytest.raises(asyncio.CancelledError):
        await job
    site = await row(session_factory, site_id)
    assert site.content is not None and site.revision == 1  # stored with the pages, not left out
    assert "MARKER-SUMMARY" in _page(site)
