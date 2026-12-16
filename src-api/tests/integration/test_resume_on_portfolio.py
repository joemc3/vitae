"""Which resume the portfolio offers, and that a resume older than the profile is still offered.

Real API and worker jobs on a real database; the generator, the AI and the PDF renderer are
stand-ins. Needs Docker.
"""

from app.services.resume_service import has_public_resume
from app.services.site_generator import build_input_json
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    new_posting,
    new_site,
    session_factory,
)
from app.worker import generate_resume_job
from tests.integration.test_public_files import build_site, new_resume, resume_stand_ins  # noqa: F401


async def offered(client, person) -> dict:
    return {r["id"]: r["on_portfolio"] for r in (await client.get("/api/resumes", headers=person.headers)).json()}


async def test_on_portfolio_is_the_newest_general_resume_once_a_portfolio_is_generated(
    client, session_factory, folders, resume_stand_ins, monkeypatch  # noqa: F811
):
    person = await new_person(client)
    ctx = {"session_factory": session_factory}
    older = await new_resume(client, person)
    await generate_resume_job(ctx, older["id"], True)
    newer = await new_resume(client, person)
    await generate_resume_job(ctx, newer["id"], True)
    targeted = await new_resume(client, person, await new_posting(client, person))
    await generate_resume_job(ctx, targeted["id"], False)

    # No portfolio yet: nothing is offered.
    assert set((await offered(client, person)).values()) == {False}
    site = await new_site(client, person)
    assert set((await offered(client, person)).values()) == {False}  # made, not generated

    await build_site(ctx, site, monkeypatch)
    # Generated, but before the page had a link (the stand-in page has none): not offered yet.
    assert set((await offered(client, person)).values()) == {False}

    folder = folders / "output" / person.username
    (folder / "index.html").write_text('<a href="resume.pdf">Resume</a>')
    assert await offered(client, person) == {older["id"]: False, newer["id"]: True, targeted["id"]: False}
    (folder / "resume.pdf").unlink()
    assert set((await offered(client, person)).values()) == {False}
    (folder / "resume.pdf").write_bytes(b"%PDF-1")
    (folder / "index.html").unlink()
    assert set((await offered(client, person)).values()) == {False}  # unreadable page
    (folder / "index.html").write_text('<a href="resume.pdf">Resume</a>')
    one = await client.get(f"/api/resumes/{newer['id']}", headers=person.headers)
    assert one.json()["on_portfolio"] is True
    one = await client.get(f"/api/resumes/{older['id']}", headers=person.headers)
    assert one.json()["on_portfolio"] is False


async def test_a_resume_older_than_the_profile_is_still_the_portfolios_download(
    client, session_factory, folders, resume_stand_ins, monkeypatch  # noqa: F811
):
    person = await new_person(client)
    ctx = {"session_factory": session_factory}
    site = await new_site(client, person)
    await build_site(ctx, site, monkeypatch)
    resume = await new_resume(client, person)
    await generate_resume_job(ctx, resume["id"], True)

    await client.patch("/api/profile", headers=person.headers, json={"basics": {"title": "Staff Engineer"}})
    [row] = (await client.get("/api/resumes", headers=person.headers)).json()
    assert (row["stale"], row["on_portfolio"]) == (True, False)  # the page has no link yet

    (folders / "output" / person.username / "index.html").write_text('<a href="resume.pdf">Resume</a>')
    [row] = (await client.get("/api/resumes", headers=person.headers)).json()
    assert (row["stale"], row["on_portfolio"]) == (True, True)

    async with session_factory() as db:
        assert await has_public_resume(db, person.id) is True
    inputs = []
    monkeypatch.setattr("app.worker.build_input_json", lambda **kw: inputs.append(kw) or build_input_json(**kw))
    site = await new_site(client, person)  # regenerate
    await build_site(ctx, site, monkeypatch)
    assert inputs[0]["has_resume"] is True
    assert (folders / "output" / person.username / "resume.pdf").is_file()


async def test_no_resume_no_link(client, session_factory, folders):
    person = await new_person(client)
    async with session_factory() as db:
        assert await has_public_resume(db, person.id) is False
