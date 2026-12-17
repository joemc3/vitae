"""What is public is what should be: a deleted site and a deleted resume are not served.

The real API and the real worker jobs run against a real database; only the generator and
the AI are stand-ins (the generator writes its files when the test lets it, as a slow build
does). Every address is fetched from nginx with the configuration production uses.
Needs Docker.
"""

import asyncio
import itertools
import json
import shutil
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import func, select, update

from app.main import app
from app.models.profile import Profile
from app.models.resume import Resume
from app.services import public_files
from app.services.site_generator import build_input_json
from app.worker import generate_resume_job, generate_site_job, startup, shutdown
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    fetch_until,
    folders,
    new_person,
    new_posting,
    new_site,
    public_sites,
    set_model,
    session_factory,
    stand_in_build,
)

LEFTOVER = "Zz9_-Aa1bCd"  # a targeted site's slug: 11 characters of A-Za-z0-9_-


async def build_site(ctx, site, monkeypatch, **kwargs):
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(**kwargs))
    await generate_site_job(ctx, site["id"])


async def test_a_targeted_site_deleted_while_it_is_built_is_not_served(
    client, session_factory, folders, public_sites, monkeypatch
):
    person = await new_person(client)
    site = await new_site(client, person, targeted=True)
    started, gate = asyncio.Event(), asyncio.Event()
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(started, gate))

    job = asyncio.create_task(generate_site_job({"session_factory": session_factory}, site["id"]))
    await asyncio.wait_for(started.wait(), 10)
    assert (await client.delete(f"/api/sites/{site['id']}", headers=person.headers)).status_code == 204
    gate.set()  # the build writes its files after the deletion
    await job

    for address in ("", "/", "/_next/static/app.js"):
        assert fetch_until(public_sites, f"/{site['output_path']}{address}", 404).status_code == 404, address
    assert not (folders / "output" / site["output_path"]).exists()


async def test_a_targeted_site_deleted_while_it_waits_is_never_built(
    client, session_factory, folders, public_sites, monkeypatch
):
    person = await new_person(client)
    site = await new_site(client, person, targeted=True)
    started, gate, built = asyncio.Event(), asyncio.Event(), []
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(started, gate, built))

    ctx = {"session_factory": session_factory}
    first = asyncio.create_task(generate_site_job(ctx, site["id"]))
    await asyncio.wait_for(started.wait(), 10)
    # Requested again: the second job waits for the first, on the same site.
    second = asyncio.create_task(generate_site_job(ctx, site["id"]))
    await asyncio.sleep(0.2)
    assert (await client.delete(f"/api/sites/{site['id']}", headers=person.headers)).status_code == 204
    gate.set()
    await asyncio.gather(first, second)

    assert len(built) == 1
    assert fetch_until(public_sites, f"/{site['output_path']}/", 404).status_code == 404
    assert not (folders / "output" / site["output_path"]).exists()


async def test_the_worker_removes_leftover_folders_at_start_and_nothing_else(
    client, db_url, session_factory, folders, public_sites, monkeypatch
):
    person = await new_person(client)
    ctx = {"session_factory": session_factory}
    portfolio = await new_site(client, person)
    targeted = await new_site(client, person, targeted=True)
    for site in (portfolio, targeted):
        await build_site(ctx, site, monkeypatch)

    output = folders / "output"
    leftover = output / person.username / LEFTOVER
    (leftover / "_next/static").mkdir(parents=True)
    (leftover / "index.html").write_text("<html>a deleted site</html>")
    (leftover / "_next/static/app.js").write_text("// its script")
    # A build that was killed while it copied: no page yet, but public all the same.
    half = output / person.username / "Hh8_-Bb2cDe"
    half.mkdir()
    (half / "404.html").write_text("<html></html>")
    # What looks a little like a leftover and is not one.
    kept = [
        output / person.username / "notes/index.html",  # a name that is not a slug's
        output / person.username / "Ab1_-Cd2eFg/other.html",  # a slug's shape, nothing of a build in it
        output / "resumes" / str(person.id) / "Ab1_-Cd2eFg/index.html",  # never looked into
        output / person.username / "_next/static/app.js",  # the portfolio's own
    ]
    for path in kept:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("kept")

    monkeypatch.setattr("app.worker.settings.database_url", db_url)
    worker_ctx = {}
    await startup(worker_ctx)
    await shutdown(worker_ctx)

    assert fetch_until(public_sites, f"/{person.username}/{LEFTOVER}/", 404).status_code == 404
    assert not leftover.exists()
    assert not half.exists()
    assert public_sites.get(f"/{portfolio['output_path']}/").status_code == 200
    assert public_sites.get(f"/{targeted['output_path']}/").status_code == 200
    assert public_sites.get(f"/{targeted['output_path']}/_next/static/app.js").status_code == 200
    assert all(path.exists() for path in kept)


async def test_a_targeted_site_is_made_only_for_your_own_posting(client):
    owner, other = await new_person(client), await new_person(client)
    posting = await new_posting(client, owner)
    for person, wanted in ((other, 404), (owner, 201)):
        response = await client.post(
            "/api/sites/targeted", headers=person.headers, json={"job_posting_id": posting, "theme": "minimal"}
        )
        assert response.status_code == wanted


# --- Resumes ----------------------------------------------------------------------


@pytest.fixture
def resume_stand_ins(monkeypatch):
    """The AI and the PDF renderer: each PDF is `%PDF-<n>` for the n-th one made."""
    numbers = itertools.count(1)
    model_called, gate = asyncio.Event(), asyncio.Event()
    gate.set()

    async def complete(*args, **kwargs):
        model_called.set()
        await gate.wait()
        return json.dumps({"summary": "A summary.", "experience": [], "skills": []})

    monkeypatch.setattr("app.worker.resolve_model", AsyncMock(return_value="stand-in-model"))
    monkeypatch.setattr("app.services.llm_service.complete", complete)
    monkeypatch.setattr("app.worker.render_resume_html", lambda *args: "<html></html>")
    monkeypatch.setattr("app.worker.render_pdf", lambda html: b"%%PDF-%d" % next(numbers))
    monkeypatch.setattr("app.worker.count_pdf_pages", lambda pdf: 1)
    return model_called, gate


async def new_resume(client, person, job_posting_id=None):
    await set_model(client, person)
    if job_posting_id:
        body = {"job_posting_id": job_posting_id, "theme": "plain", "page_target": 1}
        response = await client.post("/api/resumes/targeted", headers=person.headers, json=body)
    else:
        response = await client.post(
            "/api/resumes/general", headers=person.headers, json={"theme": "plain", "page_target": 1}
        )
    assert response.status_code == 201, response.text
    return response.json()


async def test_a_deleted_general_resume_is_no_longer_public(
    client, session_factory, folders, public_sites, resume_stand_ins, monkeypatch
):
    person = await new_person(client)
    ctx = {"session_factory": session_factory}
    await build_site(ctx, await new_site(client, person), monkeypatch)
    address = f"/{person.username}/resume.pdf"
    assert fetch_until(public_sites, address, 404).status_code == 404

    older = await new_resume(client, person)
    await generate_resume_job(ctx, older["id"])
    assert fetch_until(public_sites, address, 200, b"%PDF-1").content == b"%PDF-1"
    newer = await new_resume(client, person)
    await generate_resume_job(ctx, newer["id"])
    assert fetch_until(public_sites, address, 200, b"%PDF-2").content == b"%PDF-2"

    # The newest one goes: the visitor gets the one before it, not the deleted one.
    assert (await client.delete(f"/api/resumes/{newer['id']}", headers=person.headers)).status_code == 204
    assert fetch_until(public_sites, address, 200, b"%PDF-1").content == b"%PDF-1"
    assert (await client.delete(f"/api/resumes/{older['id']}", headers=person.headers)).status_code == 204
    assert fetch_until(public_sites, address, 404).status_code == 404
    assert not (folders / "output" / person.username / "resume.pdf").exists()


async def test_a_resume_deleted_while_it_is_made_is_not_published(
    client, session_factory, folders, public_sites, resume_stand_ins, monkeypatch
):
    model_called, gate = resume_stand_ins
    person = await new_person(client)
    ctx = {"session_factory": session_factory}
    await build_site(ctx, await new_site(client, person), monkeypatch)
    kept = await new_resume(client, person)
    await generate_resume_job(ctx, kept["id"])
    model_called.clear()

    gate.clear()
    doomed = await new_resume(client, person)
    job = asyncio.create_task(generate_resume_job(ctx, doomed["id"]))
    await asyncio.wait_for(model_called.wait(), 10)
    assert (await client.delete(f"/api/resumes/{doomed['id']}", headers=person.headers)).status_code == 204
    gate.set()
    await job

    assert fetch_until(public_sites, f"/{person.username}/resume.pdf", 200, b"%PDF-1").content == b"%PDF-1"
    # Nothing is left of it anywhere, public or not.
    pdfs = sorted(path.name for path in (folders / "output").rglob("*.pdf"))
    assert pdfs == sorted([f"{kept['id']}.pdf", "resume.pdf"])


async def test_the_resume_pdfs_are_not_served_from_their_folder(
    client, session_factory, folders, public_sites, resume_stand_ins, monkeypatch
):
    person = await new_person(client)
    ctx = {"session_factory": session_factory}
    await build_site(ctx, await new_site(client, person), monkeypatch)
    general = await new_resume(client, person)
    targeted = await new_resume(client, person, await new_posting(client, person))
    for resume in (general, targeted):
        await generate_resume_job(ctx, resume["id"])

    stored = sorted((folders / "output" / "resumes").rglob("*.pdf"))
    assert len(stored) == 2
    for path in stored:
        address = "/" + path.relative_to(folders / "output").as_posix()
        assert fetch_until(public_sites, address, 404).status_code == 404, address
    assert fetch_until(public_sites, "/resumes/", 404).status_code == 404
    assert fetch_until(public_sites, "/resumes", 404).status_code == 404
    # A targeted resume is never the portfolio's download.
    assert fetch_until(public_sites, f"/{person.username}/resume.pdf", 200, b"%PDF-1").content == b"%PDF-1"


async def test_a_targeted_resume_whose_posting_is_deleted_first_is_not_published_as_a_general_one(
    client, session_factory, folders, resume_stand_ins, monkeypatch
):
    person = await new_person(client)
    ctx = {"session_factory": session_factory}
    await build_site(ctx, await new_site(client, person), monkeypatch)
    posting = await new_posting(client, person)
    await new_resume(client, person, posting)
    queued = app.state.arq_pool.enqueue_job.await_args
    assert (await client.delete(f"/api/job-postings/{posting}", headers=person.headers)).status_code == 204

    # The job runs as it was queued.
    assert queued.args[0] == "generate_resume_job"
    await generate_resume_job(ctx, *queued.args[1:], **queued.kwargs)

    [row] = (await client.get("/api/resumes", headers=person.headers)).json()
    assert row["status"] == "failed" and "job posting" in row["error_message"]
    assert list((folders / "output").rglob("*.pdf")) == []


# --- Resumes made before general ones had a folder of their own (December 2026) -------


async def old_resume(session_factory, output, person, pdf: bytes, posting=None, copy_to=None) -> str:
    """A ready resume as the old worker left it: every PDF in one folder, a general one copied too."""
    async with session_factory() as db:
        profile = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()
        row = Resume(
            user_id=person.id, profile_id=profile.id, job_posting_id=posting, theme="plain", page_target=1,
            status="ready", generated_at=func.now(),
        )
        db.add(row)
        await db.flush()
        stored = output / "resumes" / str(person.id) / f"{row.id}.pdf"
        stored.parent.mkdir(parents=True, exist_ok=True)
        stored.write_bytes(pdf)
        row.file_path = str(stored)
        await db.commit()
        if copy_to:
            (output / copy_to).mkdir(exist_ok=True)
            (output / copy_to / "resume.pdf").write_bytes(pdf)
        return str(row.id)


async def start_worker(db_url, monkeypatch):
    monkeypatch.setattr("app.worker.settings.database_url", db_url)
    ctx = {}
    await startup(ctx)
    await shutdown(ctx)


async def test_a_public_resume_from_before_stays_public_until_it_is_deleted(
    client, db_url, session_factory, folders, monkeypatch
):
    output = folders / "output"
    person = await new_person(client)
    ctx = {"session_factory": session_factory}
    site = await new_site(client, person)
    await build_site(ctx, site, monkeypatch)
    public = output / person.username / "resume.pdf"
    general = await old_resume(session_factory, output, person, b"%PDF-general", copy_to=person.username)
    # Its posting has been deleted: the row looks general, and it must never be published.
    targeted = await old_resume(session_factory, output, person, b"%PDF-targeted")

    for _ in range(2):  # a second start changes nothing
        await start_worker(db_url, monkeypatch)
        assert public.read_bytes() == b"%PDF-general"

    download = await client.get(f"/api/resumes/{general}/download", headers=person.headers)
    assert (download.status_code, download.content) == (200, b"%PDF-general")
    assert (await client.delete(f"/api/resumes/{targeted}", headers=person.headers)).status_code == 204
    assert public.read_bytes() == b"%PDF-general"
    inputs = []
    monkeypatch.setattr(
        "app.worker.build_input_json", lambda **kw: inputs.append(kw) or build_input_json(**kw)
    )
    await new_site(client, person)
    await build_site(ctx, site, monkeypatch)
    assert inputs[0]["has_resume"] is True
    assert public.read_bytes() == b"%PDF-general"

    assert (await client.delete(f"/api/resumes/{general}", headers=person.headers)).status_code == 204
    assert list(output.rglob("*.pdf")) == []


async def test_old_copies_nobody_can_remove_in_the_app_are_removed_at_start(
    client, db_url, session_factory, folders, monkeypatch
):
    output = folders / "output"
    person = await new_person(client)
    # Made before there was a portfolio: public at once, though nothing linked to it.
    resume = await old_resume(session_factory, output, person, b"%PDF-early", copy_to=person.username)
    # Made after a change of username, and its resume deleted since.
    (output / "former-name").mkdir()
    (output / "former-name/resume.pdf").write_bytes(b"%PDF-deleted")

    await start_worker(db_url, monkeypatch)
    assert not (output / person.username / "resume.pdf").exists()
    assert not (output / "former-name/resume.pdf").exists()

    # It is not lost: the portfolio gets it when there is one.
    await build_site({"session_factory": session_factory}, await new_site(client, person), monkeypatch)
    assert (output / person.username / "resume.pdf").read_bytes() == b"%PDF-early"
    assert (await client.get(f"/api/resumes/{resume}/download", headers=person.headers)).status_code == 200


async def test_every_removal_at_the_start_is_in_the_log(
    client, db_url, session_factory, folders, monkeypatch, caplog
):
    """After a deploy, the log is the list of what was removed."""
    output = folders / "output"
    person = await new_person(client)
    await build_site({"session_factory": session_factory}, await new_site(client, person), monkeypatch)
    removed = [f"{person.username}/{LEFTOVER}", f"{person.username}/resume.pdf", "former-name/resume.pdf"]
    (output / removed[0]).mkdir()
    (output / removed[0] / "index.html").write_text("<html></html>")
    (output / "former-name").mkdir()
    for path in removed[1:]:
        (output / path).write_bytes(b"%PDF-deleted")

    caplog.set_level("INFO", logger="app")
    await start_worker(db_url, monkeypatch)
    for path in removed:
        assert not (output / path).exists()
        assert f"Removing {path}:" in caplog.text


async def test_one_old_resume_that_cannot_be_moved_does_not_keep_the_others_back(
    client, db_url, session_factory, folders, monkeypatch
):
    output = folders / "output"
    ctx = {"session_factory": session_factory}
    people = [await new_person(client) for _ in range(3)]
    for person in people:
        await build_site(ctx, await new_site(client, person), monkeypatch)
        pdf = b"%PDF-" + person.username.encode()
        await old_resume(session_factory, output, person, pdf, copy_to=person.username)

    real_copy, broken = shutil.copyfile, []

    def copy(source, target):
        if not broken:
            broken.append(source)
            raise OSError("disk trouble")
        return real_copy(source, target)

    monkeypatch.setattr("app.services.public_files.shutil.copyfile", copy)
    await start_worker(db_url, monkeypatch)
    assert len(broken) == 1
    assert len(list((output / "resumes").glob("*/general/*.pdf"))) == 2
    # The next start finds the one that is left by its public copy.
    await start_worker(db_url, monkeypatch)
    assert len(list((output / "resumes").glob("*/general/*.pdf"))) == 3
    for person in people:
        assert (output / person.username / "resume.pdf").read_bytes() == b"%PDF-" + person.username.encode()


async def test_a_resume_deleted_while_old_ones_are_moved_does_not_keep_the_others_back(
    client, db_url, session_factory, folders, monkeypatch
):
    output = folders / "output"
    people = [await new_person(client) for _ in range(3)]
    for person in people:
        await build_site({"session_factory": session_factory}, await new_site(client, person), monkeypatch)
        pdf = b"%PDF-" + person.username.encode()
        await old_resume(session_factory, output, person, pdf, copy_to=person.username)

    real_move, deleted = public_files._move_if_published, []

    async def move(session, copies, resume_id, user_id, stored):
        if not deleted:
            # The first one compared is gone, with its public copy, before the others are looked at.
            [person] = [p for p in people if p.id == user_id]
            deleted.append(person)
            answer = await client.delete(f"/api/resumes/{resume_id}", headers=person.headers)
            assert answer.status_code == 204
        await real_move(session, copies, resume_id, user_id, stored)

    monkeypatch.setattr(public_files, "_move_if_published", move)
    await start_worker(db_url, monkeypatch)
    for person in people:
        public = output / person.username / "resume.pdf"
        assert public.exists() == (person not in deleted)
    assert len(list((output / "resumes").glob("*/general/*.pdf"))) == 2


async def test_a_resume_that_ends_ready_has_no_old_reason_left(client, session_factory, resume_stand_ins):
    model_called, gate = resume_stand_ins
    person = await new_person(client)
    gate.clear()
    resume = await new_resume(client, person)
    job = asyncio.create_task(generate_resume_job({"session_factory": session_factory}, resume["id"]))
    await asyncio.wait_for(model_called.wait(), 10)
    async with session_factory() as db:
        await db.execute(update(Resume).values(status="failed", error_message="Nothing was working on it."))
        await db.commit()
    gate.set()
    await job
    [row] = (await client.get("/api/resumes", headers=person.headers)).json()
    assert (row["status"], row["error_message"]) == ("ready", None)
