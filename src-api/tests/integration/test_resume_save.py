"""Typing in a resume: saving its text, the version kept, and the new PDF the worker makes.

The real API and the real worker job run on a real database; the AI is a stand-in, the
resume's HTML and PDF are real (WeasyPrint). Needs Docker. Invented people only.
"""

import asyncio
import copy
import json
import logging
import threading
import uuid
from datetime import timedelta
from pathlib import Path

import fitz  # pymupdf
import pytest
from sqlalchemy import func, select, update

from app.main import app
from app.models.output_version import OutputVersion
from app.models.profile import Profile
from app.models.resume import Resume
from app.services import content_rules
from app.services.public_files import publish_general_resume
from app.services.resume_generator import render_pdf, render_resume_view
from app.services.resume_service import resume_pdf_path
from app.worker import RENDER_FAILED, render_resume_job
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    new_posting,
    new_site,
    session_factory,
)
from tests.integration.test_resume_content import (  # noqa: F401  (ai is a fixture)
    ANSWER,
    PROFILE,
    add_row,
    ai,
    content_url,
    make_resume,
    row,
    set_status,
)
from app.routers.resumes import CHANGED_ELSEWHERE, RENDER_LOST
from app.services.job_queue import RENDER_NOT_QUEUED
from app.worker import generate_resume_job

SECOND_PERSON = {"basics": {"name": "Rowan Fennimore"}}


def render_url(resume_id) -> str:
    return f"/api/resumes/{resume_id}/render"


async def put(client, person, resume_id, revision, content, reason="edit"):
    return await client.put(
        content_url(resume_id), headers=person.headers, json={"revision": revision, "content": content, "reason": reason}
    )


async def opened(client, person, resume_id) -> dict:
    response = await client.get(content_url(resume_id), headers=person.headers)
    assert response.status_code == 200, response.text
    return response.json()


async def versions(session_factory, resume_id: str) -> list[OutputVersion]:
    async with session_factory() as db:
        found = await db.execute(
            select(OutputVersion)
            .where(OutputVersion.resume_id == uuid.UUID(resume_id))
            .order_by(OutputVersion.created_at, OutputVersion.id)
        )
        return list(found.scalars().all())


def queued_renders() -> list:
    return [c for c in app.state.arq_pool.enqueue_job.await_args_list if c.args[0] == "render_resume_job"]


def pdf_text(data: bytes) -> str:
    return "\n".join(page.get_text() for page in fitz.open(stream=data, filetype="pdf"))


async def a_resume(client, session_factory, ai, person=None):
    ai[0].append(ANSWER)
    person = person or await new_person(client, PROFILE)
    resume_id = await make_resume(client, session_factory, person, ai[0])
    app.state.arq_pool.enqueue_job.reset_mock()
    return person, resume_id


def with_summary(content: dict, text: str) -> dict:
    return {**copy.deepcopy(content), "summary": text}


async def make_portfolio_folder(client, person, folders) -> Path:
    await new_site(client, person)
    folder = folders / "output" / person.username
    folder.mkdir(parents=True, exist_ok=True)
    return folder


# --- saving ------------------------------------------------------------------------------------------


async def test_a_save_stores_the_text_keeps_the_old_one_and_asks_for_the_new_pdf(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    before = await opened(client, person, resume_id)
    old_row = await row(session_factory, resume_id)
    async with session_factory() as db:
        profile_before = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()
        profile_state = (profile_before.data, profile_before.updated_at)

    draft = with_summary(before["content"], "  Writes things down carefully.  ")
    saved = await put(client, person, resume_id, before["revision"], draft)
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["revision"] == before["revision"] + 1 and body["pdf_revision"] == before["revision"]
    assert body["content"]["summary"] == "Writes things down carefully."  # trimmed, as every save is
    assert body["render_error"] is None and body["public"] is False
    assert [c.args[1] for c in queued_renders()] == [resume_id]

    after = await row(session_factory, resume_id)
    assert after["status"] == "ready" and after["error_message"] is None
    for untouched in ("generated_at", "stale", "actual_pages", "pdf_revision", "file_path", "created_at"):
        assert after[untouched] == old_row[untouched], untouched
    assert after["content_saved_at"] is not None and after["render_asked_at"] is not None
    assert (await opened(client, person, resume_id))["content"] == body["content"]

    [kept] = await versions(session_factory, resume_id)
    assert kept.content == old_row["tailored_content"] and kept.revision == old_row["revision"]
    assert kept.reason == "edit" and kept.user_id == person.id and kept.site_id is None

    async with session_factory() as db:
        profile = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()
        assert (profile.data, profile.updated_at) == profile_state

    again = await put(client, person, resume_id, body["revision"], draft, reason="chat")
    assert again.json()["revision"] == before["revision"] + 1  # the same text: nothing stored
    third = await put(client, person, resume_id, body["revision"], with_summary(draft, "Another line."), reason="chat")
    assert third.status_code == 200
    assert [v.reason for v in await versions(session_factory, resume_id)] == ["edit", "chat"]


async def test_the_same_save_twice_stores_one_version_and_blanks_at_the_ends_are_no_change(
    client, session_factory, folders, ai
):
    person, resume_id = await a_resume(client, session_factory, ai)
    content = (await opened(client, person, resume_id))["content"]
    draft = with_summary(content, "A new summary.")
    first = await put(client, person, resume_id, 1, draft)
    # The answer was lost: the page sends the same thing with the revision it opened with.
    second = await put(client, person, resume_id, 1, draft)
    assert (first.status_code, second.status_code) == (200, 200)
    assert first.json() == second.json() and second.json()["revision"] == 2
    assert len(await versions(session_factory, resume_id)) == 1
    assert len(queued_renders()) == 2  # the PDF is still behind, so it is asked for again

    blanks = with_summary(draft, "\n  A new summary.  ")
    blanks["skills"] = [*blanks["skills"], {"category": "  ", "items": ["", "  "]}]
    third = await put(client, person, resume_id, 2, blanks)
    assert third.status_code == 200 and third.json()["revision"] == 2
    assert len(await versions(session_factory, resume_id)) == 1
    assert (await row(session_factory, resume_id))["revision"] == 2


async def test_an_unchanged_save_of_a_resume_whose_pdf_is_current_asks_for_nothing(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    content = (await opened(client, person, resume_id))["content"]
    before = await row(session_factory, resume_id)
    saved = await put(client, person, resume_id, 1, content)
    assert saved.status_code == 200 and saved.json()["revision"] == 1
    assert queued_renders() == [] and await row(session_factory, resume_id) == before
    assert await versions(session_factory, resume_id) == []


async def test_another_revision_is_a_conflict_and_of_two_saves_at_once_exactly_one_wins(
    client, session_factory, folders, ai
):
    person, resume_id = await a_resume(client, session_factory, ai)
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "First."))).status_code == 200
    before = await row(session_factory, resume_id)

    for stale in (1, 0, 7):  # an older revision, and one above the stored
        lost = await put(client, person, resume_id, stale, with_summary(content, "Mine instead."))
        assert (lost.status_code, lost.json()["detail"]) == (409, CHANGED_ELSEWHERE)
    assert await row(session_factory, resume_id) == before and len(await versions(session_factory, resume_id)) == 1

    one, two = await asyncio.gather(
        put(client, person, resume_id, 2, with_summary(content, "Left.")),
        put(client, person, resume_id, 2, with_summary(content, "Right.")),
    )
    assert sorted([one.status_code, two.status_code]) == [200, 409]
    winner = one if one.status_code == 200 else two
    stored = await row(session_factory, resume_id)
    assert stored["revision"] == 3 and stored["tailored_content"]["summary"] == winner.json()["content"]["summary"]
    assert len(await versions(session_factory, resume_id)) == 2


async def test_who_may_save_and_what_cannot_be_saved(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    other = await new_person(client, SECOND_PERSON)
    content = (await opened(client, person, resume_id))["content"]
    draft = with_summary(content, "Mine.")
    before = await row(session_factory, resume_id)

    for response in (
        await put(client, other, resume_id, 1, draft),
        await put(client, person, uuid.uuid4(), 1, draft),
        await client.post(render_url(resume_id), headers=other.headers),
        await client.post(render_url(uuid.uuid4()), headers=person.headers),
    ):
        assert response.status_code == 404 and response.json()["detail"] == "Resume not found"
    no_token = await client.put(content_url(resume_id), json={"revision": 1, "content": draft})
    assert no_token.status_code in (401, 403)
    assert (await client.post(render_url(resume_id))).status_code == no_token.status_code

    # The places are named, never the text; no name, NUL and over 300 kB are refused.
    wrong = await put(client, person, resume_id, 1, {"summary": 5, "experience": [{"company": "A", "bullets": ["ok", 7]}, "text"]})
    assert wrong.status_code == 422
    assert {tuple(p["loc"]) for p in wrong.json()["detail"]} >= {("summary",), ("experience", 0, "bullets", 1), ("experience", 1)}
    nameless = await put(client, person, resume_id, 1, {**draft, "basics": {"title": "Engineer"}})
    assert nameless.status_code == 422 and nameless.json()["detail"][0]["loc"] == ["basics", "name"]
    blank = await put(client, person, resume_id, 1, {**draft, "basics": {"name": "   "}})
    assert blank.status_code == 422
    nul = await put(client, person, resume_id, 1, with_summary(draft, "a\u0000b"))
    assert nul.status_code == 422 and "a\u0000b" not in json.dumps(nul.json())
    big = await put(client, person, resume_id, 1, with_summary(draft, "x" * 300_001))
    assert big.status_code == 422 and big.json()["detail"][0]["loc"] == []
    for bad in ({"content": draft}, {"revision": -1, "content": draft}, {"revision": 1, "content": draft, "reason": "put_back"}):
        assert (await client.put(content_url(resume_id), headers=person.headers, json=bad)).status_code == 422
    assert await row(session_factory, resume_id) == before and await versions(session_factory, resume_id) == []

    for state in ("queued", "tailoring", "rendering"):
        await set_status(session_factory, resume_id, state)
        for response in (await put(client, person, resume_id, 1, draft), await client.post(render_url(resume_id), headers=person.headers)):
            assert (response.status_code, response.json()["detail"]) == (409, "This resume is still being made.")
    await set_status(session_factory, resume_id, "failed")
    for response in (await put(client, person, resume_id, 1, draft), await client.post(render_url(resume_id), headers=person.headers)):
        assert response.status_code == 404 and "no text" in response.json()["detail"]
    assert await versions(session_factory, resume_id) == []


async def test_the_first_save_of_a_row_made_before_contents_were_kept_stores_basics_and_grouping(
    client, session_factory, folders
):
    person = await new_person(client, PROFILE)
    old = {"summary": "S", "experience": [{"company": "Northwind Works", "title": "Lead", "bullets": ["Did."]}]}
    resume_id = await add_row(session_factory, person, old, revision=0)
    opened_content = await opened(client, person, resume_id)
    assert opened_content["revision"] == 0
    completed = opened_content["content"]
    assert completed["basics"]["name"] == "Wren Halloway" and completed["experience"][0]["employer_group"]

    saved = await put(client, person, resume_id, 0, with_summary(completed, "T"))
    assert saved.status_code == 200 and saved.json()["revision"] == 1
    stored = await row(session_factory, resume_id)
    assert stored["tailored_content"]["basics"] == completed["basics"]
    assert stored["tailored_content"]["experience"][0]["employer_group"] == completed["experience"][0]["employer_group"]
    [kept] = await versions(session_factory, resume_id)
    assert kept.content == completed and kept.revision == 0
    assert (stored["pdf_revision"], stored["status"]) == (0, "ready")

    # No file yet (the row has none): the new PDF is made where a targeted one goes.
    await render_resume_job({"session_factory": session_factory}, resume_id)
    done = await row(session_factory, resume_id)
    path = resume_pdf_path(person.id, uuid.UUID(resume_id), general=False)
    assert done["file_path"] == str(path) and done["pdf_revision"] == 1 and "Wren Halloway" in pdf_text(path.read_bytes())


async def test_only_the_newest_twenty_versions_stay_and_only_of_their_own_resume(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    content = (await opened(client, person, resume_id))["content"]
    other_id = await add_row(session_factory, person, content, revision=1)
    assert (await put(client, person, other_id, 1, with_summary(content, "Other."))).status_code == 200

    for n in range(21):
        assert (await put(client, person, resume_id, 1 + n, with_summary(content, f"Text {n}."))).status_code == 200
    kept = await versions(session_factory, resume_id)
    assert [v.revision for v in kept] == list(range(2, 22))  # the version of revision 1 was the 21st
    assert len(await versions(session_factory, other_id)) == 1


# --- the new PDF -------------------------------------------------------------------------------------


async def test_the_worker_makes_the_new_pdf_and_a_generals_public_copy_follows(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    folder = await make_portfolio_folder(client, person, folders)
    ctx = {"session_factory": session_factory}
    await render_resume_job(ctx, resume_id)  # nothing to do: the PDF is current
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "Fresh words on the page."))).status_code == 200

    await render_resume_job(ctx, resume_id)
    found = await row(session_factory, resume_id)
    assert found["pdf_revision"] == found["revision"] == 2 and found["render_error"] is None and found["status"] == "ready"
    download = await client.get(f"/api/resumes/{resume_id}/download", headers=person.headers)
    text = pdf_text(download.content)
    assert "Fresh words on the page." in text and "Builds dependable platforms." not in text
    assert found["actual_pages"] == len(fitz.open(stream=download.content, filetype="pdf"))
    pdf_folder = Path(found["file_path"]).parent
    assert [p.name for p in pdf_folder.iterdir()] == [f"{resume_id}.pdf"]  # no temporary file
    assert (folder / "resume.pdf").read_bytes() == download.content  # published at once
    assert "Fresh words" in pdf_text((folder / "resume.pdf").read_bytes())
    answer = await opened(client, person, resume_id)
    assert (answer["pdf_revision"], answer["public"]) == (2, True)
    await render_resume_job(ctx, resume_id)  # again: nothing changes
    assert (await row(session_factory, resume_id))["pdf_revision"] == 2


async def test_a_targeted_resume_is_never_published_not_even_after_its_posting_was_deleted(
    client, session_factory, folders, ai
):
    person, _ = await a_resume(client, session_factory, ai)
    folder = await make_portfolio_folder(client, person, folders)
    posting = await new_posting(client, person)
    ai[0].append(ANSWER)
    made = await client.post(
        "/api/resumes/targeted", headers=person.headers, json={"job_posting_id": posting, "theme": "plain", "page_target": 1}
    )
    resume_id = made.json()["id"]
    ctx = {"session_factory": session_factory}
    await generate_resume_job(ctx, resume_id, False)
    assert not (folder / "resume.pdf").exists()
    assert (await client.delete(f"/api/job-postings/{posting}", headers=person.headers)).status_code in (200, 204)
    assert (await row(session_factory, resume_id))["job_posting_id"] is None  # it looks general now

    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "Only for one role."))).status_code == 200
    await render_resume_job(ctx, resume_id)
    found = await row(session_factory, resume_id)
    assert found["pdf_revision"] == 2 and "/general/" not in found["file_path"]
    assert "Only for one role." in pdf_text(Path(found["file_path"]).read_bytes())
    assert not (folder / "resume.pdf").exists()
    assert (await opened(client, person, resume_id))["public"] is False


async def test_a_failed_render_leaves_the_old_pdf_its_public_copy_and_its_place_until_it_is_asked_again(
    client, session_factory, folders, ai, monkeypatch, caplog
):
    person, resume_id = await a_resume(client, session_factory, ai)
    folder = await make_portfolio_folder(client, person, folders)
    ctx = {"session_factory": session_factory}
    await publish_general_resume_for(session_factory, person)
    old_public = (folder / "resume.pdf").read_bytes()
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "Words that never reach a PDF."))).status_code == 200

    def broken(html):
        raise RuntimeError("could not lay out Wren Halloway's words")

    monkeypatch.setattr("app.worker.render_pdf", broken)
    with caplog.at_level(logging.ERROR):
        await render_resume_job(ctx, resume_id)
    assert "RuntimeError" in caplog.text and "Halloway" not in caplog.text and "Words that" not in caplog.text
    found = await row(session_factory, resume_id)
    assert (found["status"], found["pdf_revision"], found["revision"]) == ("ready", 1, 2)
    assert found["render_error"] == RENDER_FAILED
    download = await client.get(f"/api/resumes/{resume_id}/download", headers=person.headers)
    assert download.status_code == 200 and "Builds dependable platforms." in pdf_text(download.content)
    assert (folder / "resume.pdf").read_bytes() == old_public
    [listed] = (await client.get("/api/resumes", headers=person.headers)).json()
    assert (listed["status"], listed["newest_general"], listed["pdf_behind"]) == ("ready", True, True)
    assert (await opened(client, person, resume_id))["render_error"] == RENDER_FAILED

    monkeypatch.setattr("app.worker.render_pdf", render_pdf)
    app.state.arq_pool.enqueue_job.reset_mock()
    again = await client.post(render_url(resume_id), headers=person.headers)
    assert again.status_code == 200 and again.json()["render_error"] is None
    assert [c.args[1] for c in queued_renders()] == [resume_id]
    await render_resume_job(ctx, resume_id)
    done = await row(session_factory, resume_id)
    assert (done["pdf_revision"], done["render_error"]) == (2, None)
    assert "Words that never reach a PDF." in pdf_text((folder / "resume.pdf").read_bytes())
    # A current PDF: asking again queues nothing.
    app.state.arq_pool.enqueue_job.reset_mock()
    assert (await client.post(render_url(resume_id), headers=person.headers)).status_code == 200
    assert queued_renders() == []


async def publish_general_resume_for(session_factory, person) -> None:
    async with session_factory() as db:
        await publish_general_resume(db, person.id)


class SlowRender:
    """A `render_pdf` whose first call waits for `release` (and may then fail): a PDF being made."""

    def __init__(self, fail_first=False):
        self.started, self.release, self.calls, self.fail_first = threading.Event(), threading.Event(), 0, fail_first

    def __call__(self, html):
        self.calls += 1
        if self.calls == 1:
            self.started.set()
            assert self.release.wait(30)
            if self.fail_first:
                raise RuntimeError("the first render fails")
        return render_pdf(html)

    async def running(self):
        assert await asyncio.to_thread(self.started.wait, 30)


async def test_a_save_while_the_pdf_is_made_ends_with_the_newest_pdf(client, session_factory, folders, ai, monkeypatch):
    person, resume_id = await a_resume(client, session_factory, ai)
    ctx = {"session_factory": session_factory}
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "Second text."))).status_code == 200
    slow = SlowRender()
    monkeypatch.setattr("app.worker.render_pdf", slow)
    first = asyncio.create_task(render_resume_job(ctx, resume_id))
    await slow.running()
    assert (await put(client, person, resume_id, 2, with_summary(content, "Third text."))).status_code == 200
    second = asyncio.create_task(render_resume_job(ctx, resume_id))  # waits for the first
    await asyncio.sleep(0.2)
    slow.release.set()
    await asyncio.gather(first, second)

    found = await row(session_factory, resume_id)
    assert found["pdf_revision"] == found["revision"] == 3 and found["render_error"] is None
    assert "Third text." in pdf_text(Path(found["file_path"]).read_bytes())
    assert [p.name for p in Path(found["file_path"]).parent.iterdir()] == [f"{resume_id}.pdf"]


async def test_an_older_render_finishing_last_changes_nothing_and_its_failure_writes_no_error_over_a_newer_save(
    client, session_factory, folders, ai, monkeypatch
):
    person, resume_id = await a_resume(client, session_factory, ai)
    ctx = {"session_factory": session_factory}
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "Second text."))).status_code == 200
    path = Path((await row(session_factory, resume_id))["file_path"])

    # Another process has already made the newer PDF while this one was still at work.
    slow = SlowRender()
    monkeypatch.setattr("app.worker.render_pdf", slow)
    older = asyncio.create_task(render_resume_job(ctx, resume_id))
    await slow.running()
    async with session_factory() as db:
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(resume_id)).values(revision=3, pdf_revision=3))
        await db.commit()
    path.write_bytes(b"%PDF-the newer one")
    slow.release.set()
    await older
    found = await row(session_factory, resume_id)
    assert (found["pdf_revision"], found["revision"]) == (3, 3) and path.read_bytes() == b"%PDF-the newer one"
    assert [p.name for p in path.parent.iterdir()] == [path.name]

    # An older render that fails after a newer save: that save's answer stays clean.
    async with session_factory() as db:
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(resume_id)).values(pdf_revision=2))
        await db.commit()
    failing = SlowRender(fail_first=True)
    monkeypatch.setattr("app.worker.render_pdf", failing)
    older = asyncio.create_task(render_resume_job(ctx, resume_id))
    await failing.running()
    async with session_factory() as db:
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(resume_id)).values(revision=4))
        await db.commit()
    failing.release.set()
    await older
    found = await row(session_factory, resume_id)
    assert (found["revision"], found["pdf_revision"], found["render_error"], found["status"]) == (4, 2, None, "ready")


async def test_a_resume_deleted_while_its_pdf_is_made_leaves_no_file_and_no_public_copy(
    client, session_factory, folders, ai, monkeypatch
):
    person, resume_id = await a_resume(client, session_factory, ai)
    folder = await make_portfolio_folder(client, person, folders)
    await publish_general_resume_for(session_factory, person)
    assert (folder / "resume.pdf").is_file()
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "Never printed."))).status_code == 200
    pdf_folder = Path((await row(session_factory, resume_id))["file_path"]).parent

    slow = SlowRender()
    monkeypatch.setattr("app.worker.render_pdf", slow)
    job = asyncio.create_task(render_resume_job({"session_factory": session_factory}, resume_id))
    await slow.running()
    assert (await client.delete(f"/api/resumes/{resume_id}", headers=person.headers)).status_code == 204
    slow.release.set()
    await job
    assert list(pdf_folder.iterdir()) == []
    assert not (folder / "resume.pdf").exists()


# --- when the queue is away, and a PDF nobody reports on ----------------------------------------------


async def test_with_no_queue_a_save_still_stores_and_says_so_and_the_resume_stays_ready(
    client, session_factory, folders, ai
):
    person, resume_id = await a_resume(client, session_factory, ai)
    async with session_factory() as db:  # an old resume that has been edited
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(resume_id)).values(created_at=func.now() - timedelta(days=3)))
        await db.commit()
    content = (await opened(client, person, resume_id))["content"]
    app.state.arq_pool.enqueue_job.side_effect = ConnectionError("down")
    saved = await put(client, person, resume_id, 1, with_summary(content, "Saved anyway."))
    assert saved.status_code == 200, saved.text
    assert saved.json()["render_error"] == RENDER_NOT_QUEUED and saved.json()["revision"] == 2
    [listed] = (await client.get("/api/resumes", headers=person.headers)).json()  # runs fail_overdue
    assert (listed["status"], listed["error_message"]) == ("ready", None)
    found = await row(session_factory, resume_id)
    assert found["status"] == "ready" and found["error_message"] is None and found["render_error"] == RENDER_NOT_QUEUED

    # Asking again with the queue back works.
    app.state.arq_pool.enqueue_job.side_effect = None
    again = await client.post(render_url(resume_id), headers=person.headers)
    assert again.json()["render_error"] is None
    await render_resume_job({"session_factory": session_factory}, resume_id)
    assert (await row(session_factory, resume_id))["pdf_revision"] == 2


async def test_a_pdf_nobody_reports_on_for_ten_minutes_is_called_lost_in_the_answer_only(
    client, session_factory, folders, ai
):
    person, resume_id = await a_resume(client, session_factory, ai)
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "Waiting."))).status_code == 200
    assert (await opened(client, person, resume_id))["render_error"] is None  # just asked: updating

    async with session_factory() as db:
        await db.execute(
            update(Resume).where(Resume.id == uuid.UUID(resume_id)).values(render_asked_at=func.now() - timedelta(minutes=11))
        )
        await db.commit()
    before = await row(session_factory, resume_id)
    assert (await opened(client, person, resume_id))["render_error"] == RENDER_LOST
    assert await row(session_factory, resume_id) == before  # computed, stored nowhere
    async with session_factory() as db:
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(resume_id)).values(render_asked_at=None))
        await db.commit()
    assert (await opened(client, person, resume_id))["render_error"] == RENDER_LOST

    app.state.arq_pool.enqueue_job.reset_mock()
    asked = await client.post(render_url(resume_id), headers=person.headers)
    assert asked.json()["render_error"] is None and len(queued_renders()) == 1
    assert (await row(session_factory, resume_id))["render_asked_at"] is not None


async def test_public_is_true_only_for_the_newest_general_resume_with_a_pdf_at_the_portfolios_address(
    client, session_factory, folders, ai
):
    person, resume_id = await a_resume(client, session_factory, ai)
    assert (await opened(client, person, resume_id))["public"] is False  # no portfolio

    folder = await make_portfolio_folder(client, person, folders)
    assert (await opened(client, person, resume_id))["public"] is False  # a portfolio without the PDF
    await publish_general_resume_for(session_factory, person)
    (folder / "index.html").write_text("<html>a page without the link</html>")
    assert (await opened(client, person, resume_id))["public"] is True  # linked or not
    (folder / "resume.pdf").unlink()
    assert (await opened(client, person, resume_id))["public"] is False

    await publish_general_resume_for(session_factory, person)
    ai[0].append(ANSWER)
    newer = await make_resume(client, session_factory, person, ai[0])
    await publish_general_resume_for(session_factory, person)
    assert (await opened(client, person, newer))["public"] is True
    assert (await opened(client, person, resume_id))["public"] is False  # not the newest

    ai[0].append(ANSWER)
    posting = await new_posting(client, person)
    targeted = (
        await client.post("/api/resumes/targeted", headers=person.headers, json={"job_posting_id": posting, "theme": "plain", "page_target": 1})
    ).json()["id"]
    await generate_resume_job({"session_factory": session_factory}, targeted, False)
    assert (await opened(client, person, targeted))["public"] is False


# --- the heading over several positions ---------------------------------------------------------------


def test_the_heading_over_several_positions_names_the_others_whose_name_it_prints():
    content = {
        "basics": {"name": "Wren Halloway"},
        "experience": [
            {"company": "Northwind Works", "title": "Lead", "start_date": "2022", "employer_group": "g"},
            {"company": "Northwind Works, Inc.", "title": "Engineer", "start_date": "2020", "end_date": "2021", "employer_group": "g"},
            {"company": "A Really Other Name", "title": "Advisor", "start_date": "2018", "end_date": "2019", "employer_group": "g"},
            {"title": "Intern", "start_date": "2016", "end_date": "2017", "employer_group": "g"},
        ],
    }
    html = render_resume_view(content_rules.shape("resume", content), "plain")
    assert html.count("data-with=") == 1
    assert '<span data-edit="experience.0.company" data-with="experience.1.company">Northwind Works</span>' in html
    assert '<span data-edit="experience.2.company">A Really Other Name</span>' in html  # prints its own

    alone = {**content, "experience": [content["experience"][0], content["experience"][3]]}
    assert "data-with" not in render_resume_view(content_rules.shape("resume", alone), "plain")
    single = {"basics": {"name": "W"}, "experience": [content["experience"][0]]}
    assert "data-with" not in render_resume_view(content_rules.shape("resume", single), "plain")


def test_tidied_trims_like_a_save_and_never_raises():
    stored = {"summary": "  S  ", "skills": [{"category": " ", "items": ["", " a "]}, {"items": []}], "basics": {"name": " W "}}
    assert content_rules.tidied("resume", content_rules.normalise("resume", stored)) == {
        "summary": "S", "skills": [{"items": ["a"]}], "basics": {"name": "W"},
    }
    assert content_rules.tidied("resume", {}) == {}
    assert content_rules.check("resume", stored) == content_rules.tidied("resume", content_rules.shape("resume", stored))


# --- after the review ----------------------------------------------------------------------------------


async def test_a_portfolio_build_that_copied_the_old_pdf_does_not_leave_it_over_the_new_one(
    client, session_factory, folders, ai, monkeypatch
):
    import shutil

    from app.services import public_files

    person, resume_id = await a_resume(client, session_factory, ai)
    folder = await make_portfolio_folder(client, person, folders)
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "Corrected words."))).status_code == 200

    real, copied, go, first = shutil.copyfile, threading.Event(), threading.Event(), [True]

    def slow(source, target, **kwargs):
        done = real(source, target, **kwargs)
        if first[0]:  # the build has copied the old PDF and is slow to put it down
            first[0] = False
            copied.set()
            assert go.wait(30)
        return done

    monkeypatch.setattr(public_files.shutil, "copyfile", slow)
    build = asyncio.create_task(publish_general_resume_for(session_factory, person))
    assert await asyncio.to_thread(copied.wait, 30)
    await render_resume_job({"session_factory": session_factory}, resume_id)
    assert "Corrected words." in pdf_text((folder / "resume.pdf").read_bytes())
    go.set()
    await build
    assert "Corrected words." in pdf_text((folder / "resume.pdf").read_bytes())
    assert [p.name for p in folder.iterdir() if p.name.startswith(".")] == []


async def test_a_pdf_that_could_not_be_published_is_not_called_up_to_date_and_the_button_does_it_again(
    client, session_factory, folders, ai, monkeypatch
):
    import app.worker as worker

    person, resume_id = await a_resume(client, session_factory, ai)
    folder = await make_portfolio_folder(client, person, folders)
    await publish_general_resume_for(session_factory, person)
    ctx = {"session_factory": session_factory}
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "Phone number taken out."))).status_code == 200

    async def broken(*args):
        raise OSError("disk full")

    monkeypatch.setattr(worker, "publish_general_resume", broken)
    await render_resume_job(ctx, resume_id)
    found = await row(session_factory, resume_id)
    assert (found["pdf_revision"], found["revision"]) == (1, 2) and found["render_error"] == worker.RENDER_NOT_PUBLISHED
    assert (await opened(client, person, resume_id))["render_error"] == worker.RENDER_NOT_PUBLISHED
    assert "Phone number" not in pdf_text((folder / "resume.pdf").read_bytes())

    monkeypatch.setattr(worker, "publish_general_resume", publish_general_resume)
    again = await client.post(render_url(resume_id), headers=person.headers)
    assert again.json()["render_error"] is None
    await render_resume_job(ctx, resume_id)
    found = await row(session_factory, resume_id)
    assert (found["pdf_revision"], found["render_error"]) == (2, None)
    assert "Phone number taken out." in pdf_text((folder / "resume.pdf").read_bytes())

    # Without a portfolio nothing can fail to be published: a stray error does not undo the PDF.
    person2, other_id = await a_resume(client, session_factory, ai, await new_person(client, SECOND_PERSON | {"basics": {"name": "Rowan Fennimore"}}))
    content = (await opened(client, person2, other_id))["content"]
    assert (await put(client, person2, other_id, 1, with_summary(content, "Edited."))).status_code == 200
    monkeypatch.setattr(worker, "publish_general_resume", broken)
    await render_resume_job(ctx, other_id)
    found = await row(session_factory, other_id)
    assert (found["pdf_revision"], found["render_error"]) == (2, None)


async def test_a_render_that_runs_out_of_time_waiting_for_the_lock_says_so_unless_a_reason_is_there(
    client, session_factory, folders, ai, monkeypatch
):
    import app.worker as worker

    person, resume_id = await a_resume(client, session_factory, ai)
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "Waiting."))).status_code == 200
    monkeypatch.setattr(worker, "RENDER_SECONDS", 0.3)
    lock = worker._render_locks.setdefault(resume_id, asyncio.Lock())
    async with lock:  # another render of this resume is at work
        await render_resume_job({"session_factory": session_factory}, resume_id)
        found = await row(session_factory, resume_id)
        assert found["render_error"] == worker.RENDER_TOO_LONG and found["pdf_revision"] == 1

        async with session_factory() as db:
            await db.execute(update(Resume).where(Resume.id == uuid.UUID(resume_id)).values(render_error="An earlier reason."))
            await db.commit()
        await render_resume_job({"session_factory": session_factory}, resume_id)
        assert (await row(session_factory, resume_id))["render_error"] == "An earlier reason."
