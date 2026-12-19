"""A resume made from chosen documents only (stage D1): the choice and its refusals, the scope
call, the source and what the resume is written from, the claim's `stale`, a job that runs again,
and everything that must stay as it was when there is no choice.

The real API and the real worker job on a real database. The AI is the real LiteLLM against a
local server that answers as the Messages API does in the first tests, and a stand-in for
`llm_service.complete` where a test has to act in the middle of a call. Needs Docker. Invented
people only.
"""

import copy
import json
import logging
import uuid
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import func, select, text as sql_text, update

from app.models.document import Document
from app.models.job_posting import JobPosting
from app.models.profile import Profile
from app.models.profile_version import ProfileVersion
from app.models.resume import Resume
from app.services import document_scope
from app.services.llm_service import LLMError
from app.services.resume_generator import build_general_prompt, build_targeted_prompt
from app.worker import RESUME_POSTING_DELETED, generate_resume_job
from tests.fake_messages_api import FakeMessagesApi, error, message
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
    "basics": {"name": "Tamsin Okoro", "title": "Analyst", "email": "tamsin.okoro@example.com", "photo": "https://example.com/t.png"},
    "experience": [
        {"company": "Northwind Works", "title": "Lead Analyst", "start_date": "2020", "highlights": ["Led."], "employer_group": "nw"},
        {"company": "Harbor Light", "title": "Typist", "start_date": "2012", "end_date": "2016"},
    ],
    "skills": [{"category": "Tools", "items": ["Python"]}],
}

CV = "Tamsin Okoro. Lead Analyst at Northwind Works since 2020. Kept the dashboards running. MARKER-CV"
NOTES = "Tamsin built the Tidepool Queue at Northwind Works. MARKER-NOTES"
OTHER = "Typist at Harbor Light, 2012 to 2016. MARKER-OTHER"

SCOPE_ANSWER = {
    "basics": {"title": "Lead Analyst", "summary": "Runs dashboards."},
    "experience": [{"company": "Northwind Works", "title": "Lead Analyst", "start_date": "2020", "highlights": ["Kept the dashboards running."]}],
    "projects": [{"name": "Tidepool Queue", "description": "A queue."}],
}
RESUME_ANSWER = {
    "summary": "Keeps dashboards running.",
    "experience": [{"company": "Northwind Works", "title": "Lead Analyst", "start_date": "2020", "bullets": ["Kept the dashboards running."]}],
}


def is_scope(messages) -> bool:
    return "You prepare the source material" in json.dumps(messages)


async def add_document(session_factory, person, name, text, status="completed") -> str:
    async with session_factory() as db:
        doc = Document(
            user_id=person.id, filename=name, content_type="text/plain", file_path=f"/nowhere/{uuid.uuid4()}",
            file_size=len(text or ""), parsed_text=text, status=status,
        )
        db.add(doc)
        await db.commit()
        return str(doc.id)


async def row(session_factory, resume_id) -> dict:
    async with session_factory() as db:
        found = (await db.execute(select(Resume).where(Resume.id == uuid.UUID(str(resume_id))))).scalar_one()
        return {c.name: getattr(found, c.name) for c in Resume.__table__.columns}


async def nulls(session_factory, resume_id) -> str:
    """Which of the four new columns are SQL NULL (not JSON null), as 'dsrl' with a dash for each that is not."""
    async with session_factory() as db:
        got = (
            await db.execute(
                sql_text(
                    "SELECT (documents IS NULL)::int, (source IS NULL)::int, (source_read_at IS NULL)::int, (left_out IS NULL)::int "
                    "FROM resumes WHERE id = :id"
                ),
                {"id": uuid.UUID(str(resume_id))},
            )
        ).one()
    return "".join(c if flag else "-" for c, flag in zip("dsrl", got))


async def profile_state(session_factory, person) -> tuple:
    async with session_factory() as db:
        profile = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()
        versions = (await db.execute(select(func.count()).select_from(ProfileVersion))).scalar_one()
        return copy.deepcopy(profile.data), profile.updated_at, versions


async def post(client, person, kind, ids="absent", **extra):
    body = {"theme": "plain", "page_target": 1, **extra}
    if ids != "absent":
        body["document_ids"] = ids
    return await client.post(f"/api/resumes/{kind}", headers=person.headers, json=body)


@pytest.fixture
def ai(monkeypatch):
    """Stand-in for the model. `calls` holds every call as (kind, messages, timeout, max_tokens);
    `scope` and `resume` are the answers (a dict, a text, an Exception) taken in turn; `during`
    maps a kind to an async function run in the middle of such a call."""
    state = type("State", (), {})()
    state.calls, state.scope, state.resume, state.during = [], [], [], {}

    async def complete(model, messages, user_id, db, timeout=60, max_tokens=None):
        kind = "scope" if is_scope(messages) else "resume"
        state.calls.append((kind, copy.deepcopy(messages), timeout, max_tokens))
        if kind in state.during:
            await state.during[kind]()
        queue = state.scope if kind == "scope" else state.resume
        reply = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(reply, Exception):
            raise reply
        return reply if isinstance(reply, str) else json.dumps(reply)

    state.scope.append(SCOPE_ANSWER)
    state.resume.append(RESUME_ANSWER)
    monkeypatch.setattr("app.services.llm_service.complete", complete)
    return state


async def run(session_factory, resume_id, general=True):
    await generate_resume_job({"session_factory": session_factory}, str(resume_id), general)


async def made(client, session_factory, person, ids, kind="general", **extra):
    await set_model(client, person)
    response = await post(client, person, kind, ids, **extra)
    assert response.status_code == 201, response.text
    return response.json()


# --- the choice and its refusals ------------------------------------------------------------


async def test_every_refusal_has_its_own_sentence_and_nothing_is_stored(client, session_factory, folders):
    person, stranger = await new_person(client, PROFILE), await new_person(client, PROFILE)
    await set_model(client, person)
    good = await add_document(session_factory, person, "cv.txt", CV)
    foreign = await add_document(session_factory, stranger, "theirs.txt", CV)
    waiting = await add_document(session_factory, person, "waiting.pdf", None, status="processing")
    broken = await add_document(session_factory, person, "broken.pdf", None, status="failed")
    blank = await add_document(session_factory, person, "blank.txt", " \n\t ")
    big = [await add_document(session_factory, person, f"big{n}.txt", "x" * 150_000) for n in range(3)]
    unknown = str(uuid.uuid4())

    async def refused(ids):
        response = await post(client, person, "general", ids)
        assert response.status_code == 422, (ids, response.text)
        assert isinstance(response.json()["detail"], str)
        return response.json()["detail"]

    assert await refused([]) == "Choose at least one document."
    assert await refused([good] * 3 + [str(uuid.uuid4()) for _ in range(51)]) == "Choose at most 50 documents."
    gone = "One of these documents is gone. Choose again."
    assert await refused([good, unknown]) == gone
    assert await refused([good, foreign]) == gone  # another person's: the same words, so that nothing is told
    assert await refused(["not an id"]) == gone
    assert await refused([waiting]) == '"waiting.pdf" is still being read. Wait a moment and try again.'
    assert await refused([broken]) == '"broken.pdf" could not be read, so it cannot be used.'
    assert await refused([blank]) == 'No text was found in "blank.txt", so it cannot be used.'
    assert await refused("abc") == "Choose at least one document."
    too_long = await refused(big)
    assert too_long.startswith("These documents are too long to be read together: 450,000 characters, and at most 400,000 fit. Choose fewer.")
    assert too_long.count("150,000 characters") == 3
    # twins are one
    ok = await post(client, person, "general", [good, good])
    assert ok.status_code == 201 and ok.json()["documents"] == [{"id": good, "name": "cv.txt"}]
    async with session_factory() as db:
        assert (await db.execute(select(func.count()).select_from(Resume))).scalar_one() == 1


async def test_with_no_model_a_choice_is_the_model_sentence_first_and_a_missing_posting_is_404(client, session_factory, folders):
    person = await new_person(client, PROFILE)
    good = await add_document(session_factory, person, "cv.txt", CV)
    response = await post(client, person, "general", [good])
    assert response.status_code == 400 and "No AI model" in response.json()["detail"]
    posting = await client.post(
        "/api/resumes/targeted", headers=person.headers,
        json={"theme": "plain", "job_posting_id": str(uuid.uuid4()), "document_ids": [good]},
    )
    assert posting.status_code == 404


# --- the whole profile is as it was ---------------------------------------------------------


@pytest.mark.parametrize("ids", ["absent", None])
@pytest.mark.parametrize("targeted", [False, True])
async def test_with_no_choice_there_is_one_call_the_prompt_is_as_before_and_no_column_is_set(
    client, session_factory, folders, ai, ids, targeted
):
    person = await new_person(client, PROFILE)
    extra = {}
    if targeted:
        extra["job_posting_id"] = await new_posting(client, person)
    answer = await made(client, session_factory, person, ids, "targeted" if targeted else "general", **extra)
    assert answer["documents"] is None and answer["left_out"] is None and answer["step"] is None
    await run(session_factory, answer["id"], not targeted)

    assert [c[0] for c in ai.calls] == ["resume"]
    async with session_factory() as db:
        stored = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one().data
    if targeted:
        async with session_factory() as db:
            found = (await db.execute(select(JobPosting).where(JobPosting.user_id == person.id))).scalar_one()
        posting = {"title": found.title, "company": found.company, "description": found.description, "requirements": found.requirements}
        assert ai.calls[0][1] == build_targeted_prompt(stored, posting, 1)
    else:
        assert ai.calls[0][1] == build_general_prompt(stored, 1)
    assert ai.calls[0][2:] == (120, None)  # the same timeout, and no limit on the answer
    assert await nulls(session_factory, answer["id"]) == "dsrl"
    assert (await row(session_factory, answer["id"]))["status"] == "ready"


# --- from chosen documents ------------------------------------------------------------------


@pytest.fixture
def messages_api(monkeypatch):
    server = FakeMessagesApi().start()
    monkeypatch.setenv("ANTHROPIC_API_BASE", server.url)

    def respond(request):
        sent = json.dumps(request)
        return message(json.dumps(SCOPE_ANSWER if "You prepare the source material" in sent else RESUME_ANSWER))

    server.responder = respond
    yield server
    server.stop()


async def test_the_scope_request_holds_the_chosen_texts_and_the_resume_request_the_source_only(
    client, session_factory, folders, messages_api
):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    notes = await add_document(session_factory, person, "notes.txt", NOTES)
    await add_document(session_factory, person, "other.txt", OTHER)
    before = await profile_state(session_factory, person)

    answer = await made(client, session_factory, person, [cv, notes])
    assert answer["step"] is None and answer["status"] == "queued"
    assert answer["documents"] == [{"id": cv, "name": "cv.txt"}, {"id": notes, "name": "notes.txt"}]
    assert "source" not in answer
    await run(session_factory, answer["id"])

    requests = messages_api.requests
    assert len(requests) == 2
    scope, resume = (json.dumps(r) for r in requests)
    assert "You prepare the source material" in scope and "MARKER-CV" in scope and "MARKER-NOTES" in scope
    assert "MARKER-OTHER" not in scope
    assert "Harbor Light" in scope  # the profile goes to the scope call, which leaves it out
    assert requests[0]["max_tokens"] == document_scope.SCOPE_MAX_TOKENS
    assert "Staff Engineer" not in scope and "Acme" not in scope
    assert "Tidepool Queue" in resume and "Northwind Works" in resume and "Harbor Light" not in resume and "MARKER" not in resume
    assert "t.png" not in resume

    found = await row(session_factory, answer["id"])
    assert found["status"] == "ready" and found["stale"] is False and found["error_message"] is None
    assert found["source_read_at"] is not None
    source = found["source"]
    assert source["basics"] == {"name": "Tamsin Okoro", "email": "tamsin.okoro@example.com", "title": "Lead Analyst", "summary": "Runs dashboards."}
    assert [e["company"] for e in source["experience"]] == ["Northwind Works"]
    assert found["left_out"] == [
        {"section": "skills", "label": "Python"},
        {"section": "experience", "label": "Typist, Harbor Light (2012 \u2013 2016)"},
    ]
    assert found["tailored_content"]["basics"]["name"] == "Tamsin Okoro"
    assert await nulls(session_factory, answer["id"]) == "----"
    assert await profile_state(session_factory, person) == before  # profile and versions untouched

    listed = (await client.get("/api/resumes", headers=person.headers)).json()
    assert listed[0]["documents"] == answer["documents"] and listed[0]["step"] is None
    assert listed[0]["left_out"] == found["left_out"] and "source" not in listed[0]
    one = (await client.get(f"/api/resumes/{answer['id']}", headers=person.headers)).json()
    assert one == listed[0]


async def test_a_targeted_resume_from_documents_never_shows_the_scope_call_the_posting(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    posting = await new_posting(client, person)
    answer = await made(client, session_factory, person, [cv], "targeted", job_posting_id=posting)
    await run(session_factory, answer["id"], False)
    kinds = [c[0] for c in ai.calls]
    assert kinds == ["scope", "resume"]
    assert "Staff Engineer" not in json.dumps(ai.calls[0][1]) and "Acme" not in json.dumps(ai.calls[0][1])
    assert "Staff Engineer" in json.dumps(ai.calls[1][1]) and "Harbor Light" not in json.dumps(ai.calls[1][1])
    assert ai.calls[0][2:] == (document_scope.SCOPE_TIMEOUT_SECONDS, document_scope.SCOPE_MAX_TOKENS)
    assert (await row(session_factory, answer["id"]))["status"] == "ready"


async def test_the_resume_is_written_from_a_copy_and_the_stored_source_is_what_the_scope_call_made(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    answer = await made(client, session_factory, person, [cv])
    await run(session_factory, answer["id"])
    stored = (await row(session_factory, answer["id"]))["source"]
    sent = json.loads(ai.calls[1][1][1]["content"].split("## Professional Profile\n\n")[1].split("\n\n## Instructions")[0])
    for entry in stored["experience"]:
        entry.pop("employer_group", None)
    assert sent == stored


async def test_what_the_resume_call_makes_up_beside_the_source_is_not_in_the_resume(client, session_factory, folders, ai):
    """Seen in the walk with a small model: a degree nobody has, and the posting as a past job."""
    made_up = {
        **RESUME_ANSWER,
        "experience": [
            *RESUME_ANSWER["experience"],
            {"company": "Acme", "title": "Staff Engineer", "bullets": ["Invented."]},
            {"company": "Northwind Works (Leeds)", "title": "Lead Analyst", "bullets": ["Written differently."]},
        ],
        "education": [{"institution": "North Haven University", "degree": "BSc"}],
        "skills": [{"category": "Work", "items": ["Dashboards"]}],
    }
    ai.resume[:] = [made_up]
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    posting = await new_posting(client, person)
    chosen = await made(client, session_factory, person, [cv], "targeted", job_posting_id=posting)
    await run(session_factory, chosen["id"], False)
    content = (await row(session_factory, chosen["id"]))["tailored_content"]
    assert "education" not in content and content["skills"]
    assert [e["company"] for e in content["experience"]] == ["Northwind Works", "Northwind Works (Leeds)"]
    assert "Use only what this profile says" in ai.calls[1][1][0]["content"]

    # With the whole profile the answer is taken as it always was.
    whole = await made(client, session_factory, person, None, "targeted", job_posting_id=posting)
    await run(session_factory, whole["id"], False)
    content = (await row(session_factory, whole["id"]))["tailored_content"]
    assert content["education"] and len(content["experience"]) == 3


# --- the job around the scope call -----------------------------------------------------------


async def test_a_posting_deleted_before_the_job_fails_it_without_a_scope_call(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    posting = await new_posting(client, person)
    answer = await made(client, session_factory, person, [cv], "targeted", job_posting_id=posting)
    assert (await client.delete(f"/api/job-postings/{posting}", headers=person.headers)).status_code in (200, 204)
    await run(session_factory, answer["id"], False)
    found = await row(session_factory, answer["id"])
    assert found["status"] == "failed" and found["error_message"] == RESUME_POSTING_DELETED
    assert ai.calls == [] and found["source"] is None


async def test_a_document_deleted_between_the_request_and_the_job_ends_it_with_a_sentence(client, session_factory, folders, ai, caplog):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv-secret-name.txt", CV)
    notes = await add_document(session_factory, person, "notes.txt", NOTES)
    answer = await made(client, session_factory, person, [cv, notes])
    assert (await client.delete(f"/api/documents/{notes}", headers=person.headers)).status_code in (200, 204)
    caplog.set_level(logging.INFO)
    await run(session_factory, answer["id"])
    found = await row(session_factory, answer["id"])
    assert found["status"] == "failed"
    assert found["error_message"] == document_scope.RESUME_DOCUMENT_DELETED
    assert "cv-secret-name" not in found["error_message"] and "notes" not in found["error_message"]
    assert ai.calls == [] and found["source"] is None
    assert found["documents"] == [{"id": cv, "name": "cv-secret-name.txt"}, {"id": notes, "name": "notes.txt"}]
    assert "cv-secret-name" not in caplog.text


async def test_another_persons_document_cannot_be_read_by_the_job_even_if_the_row_names_it(client, session_factory, folders, ai):
    person, stranger = await new_person(client, PROFILE), await new_person(client, PROFILE)
    theirs = await add_document(session_factory, stranger, "theirs.txt", CV)
    answer = await made(client, session_factory, person, None)
    async with session_factory() as db:
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(answer["id"])).values(documents=[{"id": theirs, "name": "theirs.txt"}]))
        await db.commit()
    await run(session_factory, answer["id"])
    assert (await row(session_factory, answer["id"]))["status"] == "failed" and ai.calls == []


async def test_a_job_run_again_after_the_source_is_stored_makes_no_scope_call(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    answer = await made(client, session_factory, person, [cv])
    ai.resume[:] = [LLMError("The AI service is busy.", "unavailable")]
    await run(session_factory, answer["id"])
    first = await row(session_factory, answer["id"])
    assert first["status"] == "failed" and first["source"] is not None and first["error_message"] == "The AI service is busy."
    assert [c[0] for c in ai.calls] == ["scope", "resume"]

    # arq runs a job again only while the row says it is still being made
    ai.resume[:] = [RESUME_ANSWER]
    async with session_factory() as db:
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(answer["id"])).values(status="queued", error_message=None))
        await db.commit()
    # the document may be gone by now: the source is used, the documents are not read
    assert (await client.delete(f"/api/documents/{cv}", headers=person.headers)).status_code in (200, 204)
    await run(session_factory, answer["id"])
    second = await row(session_factory, answer["id"])
    assert [c[0] for c in ai.calls] == ["scope", "resume", "resume"]
    assert second["status"] == "ready" and second["stale"] is False
    assert second["source"] == first["source"] and second["source_read_at"] == first["source_read_at"]
    assert second["documents"] == [{"id": cv, "name": "cv.txt"}]  # the name outlives the document


async def test_a_profile_changed_between_two_runs_marks_the_resume_stale_and_an_unchanged_one_does_not(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    answer = await made(client, session_factory, person, [cv])
    ai.resume[:] = [LLMError("Busy.", "unavailable")]
    await run(session_factory, answer["id"])
    ids = {"changed": answer["id"]}
    changed = copy.deepcopy(PROFILE)
    changed["basics"]["title"] = "Principal Analyst"
    assert (await client.put("/api/profile", headers=person.headers, json=changed)).status_code == 200
    ai.resume[:] = [RESUME_ANSWER]
    async with session_factory() as db:
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(ids["changed"])).values(status="queued"))
        await db.commit()
    await run(session_factory, ids["changed"])
    assert (await row(session_factory, ids["changed"]))["stale"] is True  # the source is older than the profile

    # and a resume whose profile did not change after its source: not stale, though a stale mark was set meanwhile
    answer = await made(client, session_factory, person, [cv])
    ai.resume[:] = [LLMError("Busy.", "unavailable")]
    await run(session_factory, answer["id"])
    async with session_factory() as db:
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(answer["id"])).values(status="queued", stale=True))
        await db.commit()
    ai.resume[:] = [RESUME_ANSWER]
    await run(session_factory, answer["id"])
    assert (await row(session_factory, answer["id"]))["stale"] is False


async def test_a_profile_edit_during_the_scope_call_marks_the_resume_stale(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    answer = await made(client, session_factory, person, [cv])

    async def edit():
        changed = copy.deepcopy(PROFILE)
        changed["basics"]["title"] = "Edited While Reading"
        assert (await client.put("/api/profile", headers=person.headers, json=changed)).status_code == 200

    ai.during["scope"] = edit
    await run(session_factory, answer["id"])
    found = await row(session_factory, answer["id"])
    assert found["status"] == "ready" and found["stale"] is True
    # the source was made from the profile as the job read it, so it is older than the edit
    async with session_factory() as db:
        updated = (await db.execute(select(Profile.updated_at).where(Profile.user_id == person.id))).scalar_one()
    assert found["source_read_at"] < updated


async def test_the_row_says_reading_while_the_documents_are_read_and_not_after(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    answer = await made(client, session_factory, person, [cv])
    seen = {}

    async def look(kind):
        seen[kind] = (await client.get(f"/api/resumes/{answer['id']}", headers=person.headers)).json()

    async def during_scope():
        await look("scope")

    async def during_resume():
        await look("resume")

    ai.during.update({"scope": during_scope, "resume": during_resume})
    await run(session_factory, answer["id"])
    assert (seen["scope"]["status"], seen["scope"]["step"]) == ("tailoring", "reading")
    assert (seen["resume"]["status"], seen["resume"]["step"]) == ("tailoring", None)
    assert (await client.get(f"/api/resumes/{answer['id']}", headers=person.headers)).json()["step"] is None


async def test_a_resume_deleted_during_the_scope_call_leaves_nothing_and_asks_nothing_more(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    answer = await made(client, session_factory, person, [cv])

    async def delete():
        assert (await client.delete(f"/api/resumes/{answer['id']}", headers=person.headers)).status_code == 204

    ai.during["scope"] = delete
    await run(session_factory, answer["id"])
    assert [c[0] for c in ai.calls] == ["scope"]
    async with session_factory() as db:
        assert (await db.execute(select(func.count()).select_from(Resume))).scalar_one() == 0


async def test_a_chosen_document_deleted_afterwards_changes_nothing_that_is_made(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    answer = await made(client, session_factory, person, [cv])
    await run(session_factory, answer["id"])
    before = await row(session_factory, answer["id"])
    assert (await client.delete(f"/api/documents/{cv}", headers=person.headers)).status_code in (200, 204)
    after = await row(session_factory, answer["id"])
    assert after == before
    shown = (await client.get(f"/api/resumes/{answer['id']}", headers=person.headers)).json()
    assert shown["documents"] == [{"id": cv, "name": "cv.txt"}] and shown["status"] == "ready"


async def test_an_answer_that_is_empty_twice_ends_the_job_with_the_nothing_found_sentence_and_stores_no_source(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    answer = await made(client, session_factory, person, [cv])
    ai.scope[:] = ["{}"]
    await run(session_factory, answer["id"])
    found = await row(session_factory, answer["id"])
    assert found["status"] == "failed" and found["error_message"] == document_scope.MSG_NOTHING_FOUND
    assert [c[0] for c in ai.calls] == ["scope", "scope"] and found["source"] is None and found["source_read_at"] is None
    assert not any(k == "resume" for k, *_ in ai.calls)


async def test_the_log_holds_no_text_of_the_person(client, session_factory, folders, ai, caplog):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "tamsins-private-cv.txt", CV)
    answer = await made(client, session_factory, person, [cv])
    ai.scope[:] = ["not json, Tamsin Okoro MARKER-CV", SCOPE_ANSWER]
    caplog.set_level(logging.DEBUG)
    await run(session_factory, answer["id"])
    assert (await row(session_factory, answer["id"]))["status"] == "ready"
    for secret in ("Tamsin", "Okoro", "MARKER", "tamsins-private-cv", "Northwind", "Harbor", "Tidepool", "dashboards"):
        assert secret not in caplog.text, secret



async def test_the_log_holds_nothing_the_provider_quotes_of_a_document(client, session_factory, folders, messages_api, caplog):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV + " Treated for SECRETILLNESS in 2019.")
    answer = await made(client, session_factory, person, [cv])
    messages_api.responder = lambda r: error(400, "invalid_request_error", "Input refused near: Treated for SECRETILLNESS in 2019")
    caplog.set_level(logging.INFO)
    await run(session_factory, answer["id"])
    found = await row(session_factory, answer["id"])
    assert found["status"] == "failed" and found["error_message"]
    assert "SECRETILLNESS" not in caplog.text and "Treated for" not in caplog.text
    assert answer["id"] in caplog.text


async def test_a_theme_that_does_not_exist_is_refused_before_anything_is_stored(client, session_factory, folders):
    person = await new_person(client, PROFILE)
    await set_model(client, person)
    cv = await add_document(session_factory, person, "cv.txt", CV)
    posting = await new_posting(client, person)
    for kind, extra in (("general", {}), ("targeted", {"job_posting_id": posting})):
        response = await post(client, person, kind, [cv], theme="nope", **extra)
        assert response.status_code == 422 and response.json()["detail"] == "This theme does not exist. Choose another."
    async with session_factory() as db:
        assert (await db.execute(select(func.count()).select_from(Resume))).scalar_one() == 0


async def test_a_skill_the_document_says_is_not_listed_as_left_out(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    cv = await add_document(session_factory, person, "cv.txt", CV + " Daily Python scripting.")
    answer = await made(client, session_factory, person, [cv])
    await run(session_factory, answer["id"])
    found = await row(session_factory, answer["id"])
    assert {"section": "skills", "label": "Python"} not in found["left_out"]
