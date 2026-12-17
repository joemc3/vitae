"""Every status ends somewhere true.

A site, a resume or a document that cannot finish says so, in a sentence for a person, and
one that a deploy interrupts is left for the worker to run again. The real API and the real
worker jobs run on a real database; the generator and the AI are stand-ins. Needs Docker.
"""

import asyncio
import uuid
from datetime import timedelta
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import func, update

from app import worker
from app.config import settings
from app.main import app
from app.models.document import Document
from app.models.resume import Resume
from app.models.site import Site
from app.services.job_errors import RESUME_FAILED, SITE_FAILED
from app.services.llm_service import LLMError
from app.services.site_generator import BUILD_TOO_LONG
from app.worker import (
    POSTING_DELETED,
    SITE_NEVER_STARTED,
    SITE_TOO_LONG,
    generate_resume_job,
    generate_site_job,
)
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    new_site,
    session_factory,
    set_model,
    stand_in_build,
)
from tests.integration.test_public_files import new_resume, resume_stand_ins  # noqa: F401


async def site_row(session_factory, site_id: str) -> Site:
    async with session_factory() as db:
        return await db.get(Site, uuid.UUID(site_id))


# --- A site that takes too long ---------------------------------------------------


async def test_a_build_over_its_limit_is_killed_and_the_next_build_goes_on(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client)
    ctx = {"session_factory": session_factory}
    script = folders / "generate.js"
    monkeypatch.setattr(settings, "generator_script", str(script))
    monkeypatch.setattr("app.services.site_generator.BUILD_SECONDS", 1)

    script.write_text("setTimeout(() => {}, 60000)")  # a build that never ends
    site = await new_site(client, person)
    await asyncio.wait_for(generate_site_job(ctx, site["id"]), 20)
    row = await site_row(session_factory, site["id"])
    assert (row.status, row.error_message) == ("failed", BUILD_TOO_LONG)

    # The lock was let go: the next build is not held up behind the dead one.
    script.write_text("process.exit(0)")
    await new_site(client, person)  # the portfolio again, queued
    await asyncio.wait_for(generate_site_job(ctx, site["id"]), 20)
    assert (await site_row(session_factory, site["id"])).status == "ready"


async def test_a_site_waiting_too_long_says_it_never_started(client, session_factory, folders, monkeypatch):
    person = await new_person(client)
    site = await new_site(client, person)
    monkeypatch.setattr("app.worker.SITE_SECONDS", 1)
    built = []
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(built=built))

    lock = worker._site_locks.setdefault(site["id"], asyncio.Lock())
    async with lock:  # another build of this site is under way
        await asyncio.wait_for(generate_site_job({"session_factory": session_factory}, site["id"]), 10)

    row = await site_row(session_factory, site["id"])
    assert (row.status, row.error_message) == ("failed", SITE_NEVER_STARTED)
    assert built == []


async def test_a_site_building_too_long_is_failed_and_frees_its_lock(client, session_factory, folders, monkeypatch):
    person = await new_person(client)
    site = await new_site(client, person)
    monkeypatch.setattr("app.worker.SITE_SECONDS", 1)
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(gate=asyncio.Event()))

    await asyncio.wait_for(generate_site_job({"session_factory": session_factory}, site["id"]), 10)

    row = await site_row(session_factory, site["id"])
    assert (row.status, row.error_message) == ("failed", SITE_TOO_LONG)
    assert not worker._site_locks.get(site["id"], asyncio.Lock()).locked()


async def test_a_job_out_of_time_does_not_end_a_site_that_was_requested_again(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client)
    site = await new_site(client, person)
    started = asyncio.Event()
    monkeypatch.setattr("app.worker.SITE_SECONDS", 1)
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(started, asyncio.Event()))

    job = asyncio.create_task(generate_site_job({"session_factory": session_factory}, site["id"]))
    await asyncio.wait_for(started.wait(), 10)
    await new_site(client, person)  # requested again: the row says `queued` for the job to come
    await asyncio.wait_for(job, 10)

    assert (await site_row(session_factory, site["id"])).status == "queued"


# --- A worker that is shut down ---------------------------------------------------


async def test_a_job_cancelled_by_a_shutdown_marks_nothing_failed_and_runs_again(
    client, session_factory, folders, resume_stand_ins, monkeypatch
):
    model_called, gate = resume_stand_ins
    person = await new_person(client)
    ctx = {"session_factory": session_factory}
    site = await new_site(client, person)
    resume = await new_resume(client, person)
    started = asyncio.Event()
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(started, asyncio.Event()))
    gate.clear()

    jobs = [
        asyncio.create_task(generate_site_job(ctx, site["id"])),
        asyncio.create_task(generate_resume_job(ctx, resume["id"])),
    ]
    await asyncio.wait_for(started.wait(), 10)
    await asyncio.wait_for(model_called.wait(), 10)
    for job in jobs:
        job.cancel()  # what arq does to a running job when the worker stops
    for job in jobs:
        with pytest.raises(asyncio.CancelledError):
            await job

    row = await site_row(session_factory, site["id"])
    assert (row.status, row.error_message) == ("generating", None)
    async with session_factory() as db:
        made = await db.get(Resume, uuid.UUID(resume["id"]))
    assert (made.status, made.error_message) == ("tailoring", None)

    # arq runs both again when the worker is back, and they finish.
    gate.set()
    monkeypatch.setattr("app.worker.run_generator", stand_in_build())
    await generate_site_job(ctx, site["id"])
    await generate_resume_job(ctx, resume["id"])
    assert (await site_row(session_factory, site["id"])).status == "ready"
    async with session_factory() as db:
        assert (await db.get(Resume, uuid.UUID(resume["id"]))).status == "ready"


# --- The reason a person is told --------------------------------------------------


async def test_the_reason_is_a_sentence_and_the_detail_stays_in_the_log(
    client, session_factory, folders, resume_stand_ins, monkeypatch, caplog
):
    person = await new_person(client)
    ctx = {"session_factory": session_factory}

    async def broken(input_path):
        raise RuntimeError("Generator failed (exit 1): /srv/app/secret/path.tsx: Type error <script>")

    monkeypatch.setattr("app.worker.run_generator", broken)
    site = await new_site(client, person)
    await generate_site_job(ctx, site["id"])
    row = await site_row(session_factory, site["id"])
    assert (row.status, row.error_message) == ("failed", SITE_FAILED)
    assert "secret/path.tsx" in caplog.text  # in the log, not on the page

    # The AI's own error is a sentence for the person already, and is kept.
    async def busy(*args, **kwargs):
        raise LLMError("The AI service is busy; try again in a minute.")

    monkeypatch.setattr("app.services.llm_service.complete", busy)
    resume = await new_resume(client, person)
    await generate_resume_job(ctx, resume["id"])
    async with session_factory() as db:
        made = await db.get(Resume, uuid.UUID(resume["id"]))
    assert (made.status, made.error_message) == ("failed", "The AI service is busy; try again in a minute.")

    monkeypatch.setattr("app.services.llm_service.complete", AsyncMock(side_effect=KeyError("/etc/internal")))
    resume = await new_resume(client, person)
    await generate_resume_job(ctx, resume["id"])
    async with session_factory() as db:
        made = await db.get(Resume, uuid.UUID(resume["id"]))
    assert made.error_message == RESUME_FAILED


# --- The queue is down ------------------------------------------------------------


async def create_via(client, person, kind: str):
    """Start a site, a resume or a document through the API, as the app does."""
    if kind == "site":
        return await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"})
    if kind == "resume":
        await set_model(client, person)
        return await client.post(
            "/api/resumes/general", headers=person.headers, json={"theme": "plain", "page_target": 1}
        )
    return await client.post(
        "/api/documents", headers=person.headers, files={"files": ("notes.txt", b"Jane Doe", "text/plain")}
    )


def answer_row(kind: str, response):
    return response.json()[0] if kind == "document" else response.json()


@pytest.mark.parametrize("kind", ["site", "resume", "document"])
async def test_no_queue_at_the_request_ends_the_row_failed_in_the_same_answer(client, kind, monkeypatch):
    person = await new_person(client)
    app.state.arq_pool = None
    monkeypatch.setattr("arq.create_pool", AsyncMock(side_effect=ConnectionError("no route")))

    response = await create_via(client, person, kind)

    assert response.status_code == 201
    row = answer_row(kind, response)
    assert row["status"] == "failed"
    assert row["error_message"].startswith("The work queue could not be reached")
    assert app.state.arq_pool is None


@pytest.mark.parametrize("kind", ["site", "resume", "document"])
async def test_a_queue_that_fails_the_enqueue_ends_the_row_failed(client, kind):
    person = await new_person(client)
    app.state.arq_pool.enqueue_job.side_effect = ConnectionError("connection lost")

    response = await create_via(client, person, kind)

    assert response.status_code == 201
    assert answer_row(kind, response)["status"] == "failed"


async def test_a_queue_that_never_answers_is_given_up_after_the_limit(client, monkeypatch):
    person = await new_person(client)
    app.state.arq_pool = None

    async def never(*args, **kwargs):
        await asyncio.sleep(60)

    monkeypatch.setattr("arq.create_pool", never)
    monkeypatch.setattr("app.services.job_queue.ENQUEUE_SECONDS", 0.5)

    response = await asyncio.wait_for(create_via(client, person, "site"), 10)

    assert (response.status_code, response.json()["status"]) == (201, "failed")


async def test_the_api_connects_again_when_the_queue_is_back(client, monkeypatch):
    person = await new_person(client)
    app.state.arq_pool = None
    pool = AsyncMock()
    monkeypatch.setattr("arq.create_pool", AsyncMock(return_value=pool))

    response = await create_via(client, person, "site")

    assert (response.status_code, response.json()["status"]) == (201, "queued")
    assert app.state.arq_pool is pool
    pool.enqueue_job.assert_awaited_once_with("generate_site_job", response.json()["id"])


# --- Rows nobody will finish ------------------------------------------------------


async def test_rows_nobody_will_finish_end_failed_when_they_are_read(client, session_factory, resume_stand_ins):
    person = await new_person(client)
    old_site = await new_site(client, person)
    fresh_site = await new_site(client, person, targeted=True)
    old_resume = await new_resume(client, person)
    fresh_resume = await new_resume(client, person)
    old_document = answer_row("document", await create_via(client, person, "document"))
    fresh_document = answer_row("document", await create_via(client, person, "document"))
    long_ago = func.now() - timedelta(minutes=65)


    async with session_factory() as db:
        await db.execute(update(Site).where(Site.id == uuid.UUID(old_site["id"])).values(status="generating", updated_at=long_ago))
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(old_resume["id"])).values(status="rendering", created_at=long_ago))
        await db.execute(update(Document).where(Document.id == uuid.UUID(old_document["id"])).values(updated_at=long_ago))
        await db.commit()

    sites = {s["id"]: s for s in (await client.get("/api/sites", headers=person.headers)).json()}
    resumes = {r["id"]: r for r in (await client.get("/api/resumes", headers=person.headers)).json()}
    documents = {d["id"]: d for d in (await client.get("/api/documents", headers=person.headers)).json()}

    assert sites[old_site["id"]]["status"] == "failed"
    assert "Press Retry" in sites[old_site["id"]]["error_message"]
    assert sites[fresh_site["id"]]["status"] == "queued"
    assert (resumes[old_resume["id"]]["status"], resumes[fresh_resume["id"]]["status"]) == ("failed", "queued")
    assert (documents[old_document["id"]]["status"], documents[fresh_document["id"]]["status"]) == ("failed", "processing")
    assert documents[old_document["id"]]["error_message"]

    # One item asked for alone is judged the same way.
    async with session_factory() as db:
        await db.execute(update(Site).where(Site.id == uuid.UUID(fresh_site["id"])).values(updated_at=long_ago))
        await db.commit()
    one = await client.get(f"/api/sites/{fresh_site['id']}", headers=person.headers)
    assert one.json()["status"] == "failed"


# --- Retry ------------------------------------------------------------------------


async def fail(session_factory, site_id: str, reason: str = "It broke."):

    async with session_factory() as db:
        await db.execute(
            update(Site).where(Site.id == uuid.UUID(site_id)).values(status="failed", error_message=reason)
        )
        await db.commit()


async def test_retry_runs_a_failed_site_again_once(client, session_factory):
    person = await new_person(client)
    other = await new_person(client)
    site = await new_site(client, person, targeted=True)
    app.state.arq_pool.enqueue_job.reset_mock()

    assert (await client.post(f"/api/sites/{site['id']}/retry", headers=person.headers)).status_code == 409
    await fail(session_factory, site["id"])
    assert (await client.post(f"/api/sites/{site['id']}/retry", headers=other.headers)).status_code == 404

    first = await client.post(f"/api/sites/{site['id']}/retry", headers=person.headers)
    second = await client.post(f"/api/sites/{site['id']}/retry", headers=person.headers)

    assert first.status_code == 200
    assert (first.json()["status"], first.json()["error_message"]) == ("queued", None)
    assert second.status_code == 409
    app.state.arq_pool.enqueue_job.assert_awaited_once_with("generate_site_job", site["id"])


async def test_retry_of_a_portfolio_builds_it(client, session_factory, folders, monkeypatch):
    person = await new_person(client)
    site = await new_site(client, person)
    await fail(session_factory, site["id"])
    monkeypatch.setattr("app.worker.run_generator", stand_in_build())

    assert (await client.post(f"/api/sites/{site['id']}/retry", headers=person.headers)).status_code == 200
    await generate_site_job({"session_factory": session_factory}, site["id"])

    assert (await client.get(f"/api/sites/{site['id']}", headers=person.headers)).json()["status"] == "ready"


async def test_a_targeted_site_whose_posting_was_deleted_fails_with_that_reason(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client)
    site = await new_site(client, person, targeted=True)
    posting = site["job_posting_id"]
    assert (await client.delete(f"/api/job-postings/{posting}", headers=person.headers)).status_code == 204
    built = []
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(built=built))

    await generate_site_job({"session_factory": session_factory}, site["id"])

    row = await site_row(session_factory, site["id"])
    assert (row.status, row.error_message) == ("failed", POSTING_DELETED)
    assert built == []  # the whole profile was not published in its place
    assert not (folders / "output" / site["output_path"]).exists()


# --- Two current general resumes --------------------------------------------------


async def test_two_current_general_resumes_do_not_fail_a_site(client, session_factory, folders, monkeypatch):

    person = await new_person(client)
    site = await new_site(client, person)
    async with session_factory() as db:
        profile_id = (await db.get(Site, uuid.UUID(site["id"]))).profile_id
        for number in (1, 2):
            resume = Resume(
                id=uuid.uuid4(), user_id=person.id, profile_id=profile_id, theme="plain", page_target=1,
                status="ready", generated_at=func.now() + timedelta(minutes=number),
            )
            pdf = folders / "output" / "resumes" / str(person.id) / "general" / f"{resume.id}.pdf"
            pdf.parent.mkdir(parents=True, exist_ok=True)
            pdf.write_bytes(b"%%PDF-%d" % number)
            resume.file_path = str(pdf)
            db.add(resume)
        await db.commit()
    monkeypatch.setattr("app.worker.run_generator", stand_in_build())

    await generate_site_job({"session_factory": session_factory}, site["id"])

    row = await site_row(session_factory, site["id"])
    assert (row.status, row.error_message) == ("ready", None)
    assert (folders / "output" / person.username / "resume.pdf").read_bytes() == b"%PDF-2"
