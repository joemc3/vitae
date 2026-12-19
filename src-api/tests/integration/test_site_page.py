"""A site has its own page: its stored text, the page drawn from it, and making it again.

The real API and the real worker job run on a real database; the generator's `next build` and
the AI are stand-ins. The page itself is drawn by a stand-in script, or, where a test says so,
by the real renderer (`npm run build:view` in src-generator; `make check` does it first).
Needs Docker. Invented people only.
"""

import asyncio
import json
import re
import uuid
from datetime import timedelta
from html import unescape
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import func, select, update

from app.config import settings
from app.main import app
from app.models.job_posting import JobPosting
from app.models.output_version import OutputVersion
from app.models.profile import Profile
from app.models.site import Site
from app.services import content_rules, site_printed, site_service
from app.services.resume_generator import VIEW_POLICY
from app.worker import generate_site_job
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    new_posting,
    new_site,
    session_factory,
    set_model,
    stand_in_build,
)

ROOT = Path(__file__).resolve().parents[3]
REAL_RENDERER = ROOT / "src-generator/edit-view/dist"
BEGINNING = '<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="'

PERRIN = {
    "basics": {
        "name": "Marigold Thistlewood",
        "title": "Beekeeper and Cartographer",
        "summary": "Mapped forty apiaries before breakfast.",
        "email": "marigold@example.com",
        "location": "Little Wick",
    },
    "experience": [
        {
            "company": "Hollow Oak Apiaries",
            "title": "Head Keeper",
            "start_date": "2018-04",
            "current": True,
            "highlights": ["Doubled the honey yield.", "Trained nine apprentices."],
        }
    ],
    "skills": [{"category": "Craft", "items": ["Smoking hives", "Mapmaking"]}],
}


@pytest.fixture
def stand_in_renderer(tmp_path, monkeypatch):
    """A renderer that answers with a page holding what it was sent."""
    folder = tmp_path / "view"
    folder.mkdir()
    (folder / "render.mjs").write_text(
        "import { readFileSync } from 'node:fs';\n"
        "const sent = JSON.parse(readFileSync(0, 'utf8'));\n"
        f"process.stdout.write({json.dumps(BEGINNING)} + sent.policy + '\"></head><body>' + "
        "JSON.stringify(sent.data.profile) + '</body></html>');\n"
    )
    monkeypatch.setattr(settings, "site_view_dir", str(folder))


@pytest.fixture
def real_renderer(monkeypatch):
    assert (REAL_RENDERER / "render.mjs").is_file(), "run `npm run build:view` in src-generator first"
    monkeypatch.setattr(settings, "site_view_dir", str(REAL_RENDERER))


async def built(client, session_factory, person, monkeypatch, targeted=False, build=None) -> str:
    """A site that was built by the worker (the build itself a stand-in); its id."""
    monkeypatch.setattr("app.worker.run_generator", build or stand_in_build())
    site = await new_site(client, person, targeted=targeted)
    await generate_site_job({"session_factory": session_factory}, site["id"])
    return site["id"]


async def row(session_factory, site_id: str) -> Site:
    async with session_factory() as db:
        return await db.get(Site, uuid.UUID(site_id))


async def versions(session_factory, site_id: str) -> list[OutputVersion]:
    async with session_factory() as db:
        found = await db.execute(
            select(OutputVersion).where(OutputVersion.site_id == uuid.UUID(site_id)).order_by(OutputVersion.created_at)
        )
        return list(found.scalars())


async def change(session_factory, site_id: str, **values) -> None:
    async with session_factory() as db:
        await db.execute(update(Site).where(Site.id == uuid.UUID(site_id)).values(**values))
        await db.commit()


def snapshot(site: Site) -> tuple:
    return (site.status, site.content, site.revision, site.content_saved_at, site.tailored, site.updated_at, site.build_from)


# --- What the page can ask ----------------------------------------------------------


@pytest.mark.parametrize("targeted", [False, True])
async def test_content_and_view_of_a_built_site(
    client, session_factory, folders, stand_in_renderer, monkeypatch, targeted
):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=targeted)
    before = snapshot(await row(session_factory, site_id))

    answer = await client.get(f"/api/sites/{site_id}/content", headers=person.headers)
    assert answer.status_code == 200
    body = answer.json()
    assert body["revision"] == 1 and body["edited"] is False
    shown = await row(session_factory, site_id)
    assert body["printed"] == {k: list(v) for k, v in site_printed.printed(shown.theme, shown.type).items()}
    one = (await client.get(f"/api/sites/{site_id}", headers=person.headers)).json()
    assert (one["revision"], one["edited"], one["build_from"]) == (1, False, "profile")
    assert body["content"]["basics"]["name"] == "Marigold Thistlewood"
    assert body["content"] == content_rules.normalise("site", (await row(session_factory, site_id)).content)

    drawn = await client.post(f"/api/sites/{site_id}/view", headers=person.headers, json={"content": body["content"]})
    assert drawn.status_code == 200
    html = drawn.json()["html"]
    assert html.startswith(BEGINNING + VIEW_POLICY)
    assert "Marigold Thistlewood" in html

    # Asking stores nothing: not the row, not its date.
    assert snapshot(await row(session_factory, site_id)) == before


async def test_the_view_gets_the_posting_the_resume_link_and_the_photo(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    seen = {}

    async def draw(content, site, job_posting, has_resume, has_photo):
        seen.update(posting=job_posting, resume=has_resume, photo=has_photo, theme=site.theme)
        return "<html></html>"

    monkeypatch.setattr("app.routers.sites.site_view.draw", draw)
    content = {"basics": {"name": "Marigold Thistlewood"}}
    url = f"/api/sites/{site_id}/view"
    assert (await client.post(url, headers=person.headers, json={"content": content})).status_code == 200
    assert seen == {"posting": {"title": "Staff Engineer", "company": "Acme"}, "resume": False, "photo": False, "theme": "minimal"}

    # The posting is gone: no posting line. A photo is there when the profile has one.
    async with session_factory() as db:
        await db.execute(JobPosting.__table__.delete())
        await db.commit()
    await client.post("/api/profile/photo", headers=person.headers, files={"file": ("a.png", _png(), "image/png")})
    assert (await client.post(url, headers=person.headers, json={"content": content})).status_code == 200
    assert seen["posting"] is None and seen["photo"] is True


def _png() -> bytes:
    import io

    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", (8, 8), "teal").save(out, "PNG")
    return out.getvalue()


async def test_a_page_that_cannot_be_drawn_is_a_503_with_a_sentence(client, session_factory, folders, monkeypatch):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch)
    monkeypatch.setattr(settings, "site_view_dir", str(folders / "nothing-here"))
    answer = await client.post(
        f"/api/sites/{site_id}/view", headers=person.headers, json={"content": {"basics": {"name": "Marigold"}}}
    )
    assert (answer.status_code, answer.json()["detail"]) == (503, "The page could not be drawn. Try again.")


async def test_a_draft_of_the_wrong_shape_is_a_422_with_the_places(client, session_factory, folders, stand_in_renderer, monkeypatch):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch)
    drawn = await client.post(
        f"/api/sites/{site_id}/view", headers=person.headers, json={"content": {"experience": [{"company": 5}]}}
    )
    assert drawn.status_code == 422
    assert all({"loc", "msg"} <= set(problem) for problem in drawn.json()["detail"])


async def test_another_persons_site_is_not_found_on_every_new_route_and_nothing_changes(
    client, session_factory, folders, stand_in_renderer, monkeypatch
):
    owner = await new_person(client, PERRIN)
    other = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, owner, monkeypatch, targeted=True)
    before = snapshot(await row(session_factory, site_id))
    app.state.arq_pool.enqueue_job.reset_mock()

    for method, path, body in (
        ("get", "content", None),
        ("post", "view", {"content": {}}),
        ("post", "again", None),
    ):
        answer = await getattr(client, method)(f"/api/sites/{site_id}/{path}", headers=other.headers, **({"json": body} if body else {}))
        assert answer.status_code == 404, path
    assert snapshot(await row(session_factory, site_id)) == before
    app.state.arq_pool.enqueue_job.assert_not_awaited()


async def test_a_site_being_made_says_so(client, session_factory, folders, stand_in_renderer):
    person = await new_person(client, PERRIN)
    site = await new_site(client, person, targeted=True)  # queued
    for method, path in (("get", "content"), ("post", "view")):
        kwargs = {"json": {"content": {}}} if method == "post" else {}
        answer = await getattr(client, method)(f"/api/sites/{site['id']}/{path}", headers=person.headers, **kwargs)
        assert (answer.status_code, answer.json()["detail"]) == (409, site_service.BEING_MADE)
    await change(session_factory, site["id"], status="generating")
    assert (await client.get(f"/api/sites/{site['id']}/content", headers=person.headers)).status_code == 409


async def test_a_site_without_text_says_why(client, session_factory, folders, stand_in_renderer, monkeypatch):
    person = await new_person(client, PERRIN)
    portfolio = await built(client, session_factory, person, monkeypatch)
    targeted = await built(client, session_factory, person, monkeypatch, targeted=True)
    never = await new_site(client, person, targeted=True)

    await change(session_factory, portfolio, content=None)
    await change(session_factory, targeted, content=None)
    await change(session_factory, never["id"], status="failed")
    expected = {
        portfolio: site_service.MADE_BEFORE_PORTFOLIO,
        targeted: site_service.MADE_BEFORE_TARGETED,
        never["id"]: site_service.NEVER_MADE,
    }
    for site_id, sentence in expected.items():
        for method, path in (("get", "content"), ("post", "view")):
            kwargs = {"json": {"content": {}}} if method == "post" else {}
            answer = await getattr(client, method)(f"/api/sites/{site_id}/{path}", headers=person.headers, **kwargs)
            assert (answer.status_code, answer.json()["detail"]) == (404, sentence)
    listed = {s["id"]: s for s in (await client.get("/api/sites", headers=person.headers)).json()}
    assert [listed[i]["has_content"] for i in (portfolio, targeted, never["id"])] == [False, False, False]


async def test_a_site_whose_new_build_failed_opens_with_the_old_text(
    client, session_factory, folders, stand_in_renderer, monkeypatch
):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    await change(session_factory, site_id, status="failed", error_message="The build failed.")
    opened = await client.get(f"/api/sites/{site_id}/content", headers=person.headers)
    assert opened.status_code == 200 and opened.json()["content"]["basics"]["name"] == "Marigold Thistlewood"
    drawn = await client.post(f"/api/sites/{site_id}/view", headers=person.headers, json={"content": opened.json()["content"]})
    assert drawn.status_code == 200


async def test_the_list_and_the_site_carry_the_posting_and_whether_there_is_text(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, PERRIN)
    portfolio = await built(client, session_factory, person, monkeypatch)
    targeted = await built(client, session_factory, person, monkeypatch, targeted=True)
    listed = {s["id"]: s for s in (await client.get("/api/sites", headers=person.headers)).json()}
    assert (listed[targeted]["job_posting_title"], listed[targeted]["job_posting_company"]) == ("Staff Engineer", "Acme")
    assert listed[targeted]["has_content"] is True
    assert (listed[portfolio]["job_posting_title"], listed[portfolio]["job_posting_company"]) == (None, None)
    one = (await client.get(f"/api/sites/{targeted}", headers=person.headers)).json()
    assert one["job_posting_title"] == "Staff Engineer"

    # Another person's posting is never shown.
    async with session_factory() as db:
        await db.execute(JobPosting.__table__.delete())
        await db.commit()
    gone = (await client.get(f"/api/sites/{targeted}", headers=person.headers)).json()
    assert (gone["job_posting_title"], gone["job_posting_company"]) == (None, None)


async def test_the_list_does_not_ask_the_database_once_per_site(client, session_factory, folders, monkeypatch):
    from sqlalchemy import event

    person = await new_person(client, PERRIN)
    for _ in range(4):
        await built(client, session_factory, person, monkeypatch, targeted=True)
    statements = []

    def count(conn, cursor, statement, *rest):
        if "FROM job_postings" in statement:
            statements.append(statement)

    engine = session_factory.kw["bind"].sync_engine
    event.listen(engine, "before_cursor_execute", count)
    try:
        assert len((await client.get("/api/sites", headers=person.headers)).json()) == 4
    finally:
        event.remove(engine, "before_cursor_execute", count)
    assert len(statements) == 1


# --- With the real renderer ----------------------------------------------------------


def full_content(text) -> dict:
    """Every field the site's content knows, each text made by `text(section, field, n)`."""
    content: dict = {}
    for name, section in content_rules.SITE.items():
        def entry(n: int) -> dict:
            made: dict = {}
            for field, kind in section.fields.items():
                if kind == "text":
                    made[field] = text(name, field, n)
                elif kind == "list":
                    made[field] = [text(name, field, n * 10 + k) for k in range(2)]
                elif kind == "bool":
                    made[field] = False
            return made

        content[name] = entry(0) if section.kind == "dict" else [entry(0), entry(1)]
    return content


@pytest.fixture
def real_build(folders, monkeypatch):
    """The worker runs the real generator (`next build`, offline fonts), as test_generated_site_files does."""
    assert (ROOT / "src-generator/node_modules/next").is_dir(), "run `npm ci` in src-generator first"
    monkeypatch.setattr(settings, "generator_script", str(ROOT / "src-generator/generate.js"))
    monkeypatch.setenv("NEXT_FONT_GOOGLE_MOCKED_RESPONSES", str(ROOT / "src-api/tests/fixtures/offline-google-fonts.js"))
    monkeypatch.setenv("NEXT_TELEMETRY_DISABLED", "1")


def words_of(html: str) -> set[str]:
    """The invented texts (`section-field-n Quillon`) a page prints: scripts (Next.js's copy of the data), tags and entities taken away."""
    text = re.sub(r"<script.*?</script>", " ", html, flags=re.S)
    return set(re.findall(r"[a-z]+-[a-z_]+-\d+ Quillon", re.sub(r"<[^>]+>", " ", unescape(text))))


def public_fonts(page: Path, root: Path) -> dict[str, str]:
    """The family each of the two font variables has on a built page: the last rule for one of its classes wins."""
    html = page.read_text()
    classes = set(re.search(r'<body><div class="([^"]*)"', html).group(1).split())
    css = "".join((root / link.lstrip("/")).read_text() for link in re.findall(r'<link rel="stylesheet" href="([^"]+)"', html))
    found = {}
    for name, variable, family in re.findall(r'\.(__variable_\w+)\{--font-(heading|body):"?([^",}]+)', css):
        if name in classes:
            found[variable] = re.sub(r"^__|_[0-9a-f]{6}$", "", family).replace("_", " ")
    return found


@pytest.mark.parametrize("targeted", [False, True])
async def test_the_view_of_an_untouched_site_shows_every_text_its_public_page_shows(
    client, session_factory, folders, real_build, real_renderer, monkeypatch, targeted
):
    person = await new_person(client, PERRIN)
    # Every field the content knows is in the profile itself (set underneath its own rules), so
    # that the public page has every text it could print.
    async with session_factory() as db:
        await db.execute(
            update(Profile)
            .where(Profile.user_id == person.id)
            .values(data=full_content(lambda section, field, n: f"{section}-{field}-{n} Quillon"))
        )
        await db.commit()
    site = await new_site(client, person, targeted=targeted)
    await generate_site_job({"session_factory": session_factory}, site["id"])
    stored = await row(session_factory, site["id"])
    assert stored.status == "ready", stored.error_message
    public = words_of((folders / "output" / stored.output_path / "index.html").read_text())
    assert len(public) > 15  # the comparison is worth something only if the page printed much

    content = (await client.get(f"/api/sites/{site['id']}/content", headers=person.headers)).json()["content"]
    drawn = await client.post(f"/api/sites/{site['id']}/view", headers=person.headers, json={"content": content})
    assert drawn.status_code == 200
    assert sorted(public - words_of(drawn.json()["html"])) == []

    fonts = public_fonts(folders / "output" / stored.output_path / "index.html", folders / "output")
    assert set(fonts) == {"heading", "body"}
    assert dict(re.findall(r"--font-(heading|body):'([^']+)'", drawn.json()["html"])) == fonts


async def test_a_script_in_every_text_comes_out_escaped(client, session_factory, folders, real_renderer, monkeypatch):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    hostile = "<script>alert('{}')</script><img src=x onerror=alert(1)>"
    content = full_content(lambda section, field, n: hostile.format(f"{section}-{field}-{n}"))
    drawn = await client.post(f"/api/sites/{site_id}/view", headers=person.headers, json={"content": content})
    assert drawn.status_code == 200
    html = drawn.json()["html"]
    assert "<script" not in html.lower() and "<img src=x" not in html
    assert "&lt;script&gt;" in html


async def test_the_real_renderer_marks_the_text_and_keeps_the_policy_first(
    client, session_factory, folders, real_renderer, monkeypatch
):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch)
    content = (await client.get(f"/api/sites/{site_id}/content", headers=person.headers)).json()["content"]
    html = (await client.post(f"/api/sites/{site_id}/view", headers=person.headers, json={"content": content})).json()["html"]
    assert html.startswith(BEGINNING + VIEW_POLICY + '">')
    assert 'data-edit="basics.name"' in html and 'data-edit="experience.0.highlights.1"' in html


# --- Making a targeted site again ----------------------------------------------------


async def tailored_site(client, session_factory, person, monkeypatch, answers: list[dict]) -> str:
    """A targeted site tailored by a model that gives `answers` in turn (the last one again)."""
    await set_model(client, person)
    given = list(answers)

    async def tailor(**kwargs):
        return given.pop(0) if len(given) > 1 else given[0]

    monkeypatch.setattr("app.worker.tailor_profile", tailor)
    return await built(client, session_factory, person, monkeypatch, targeted=True)


async def test_making_a_site_again_keeps_the_address_and_the_old_text_as_a_version(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, PERRIN)
    first = {"basics": {"name": "Marigold Thistlewood", "title": "Keeper"}}
    second = {"basics": {"name": "Marigold Thistlewood", "title": "Cartographer"}}
    site_id = await tailored_site(client, session_factory, person, monkeypatch, [first, second])
    await change(session_factory, site_id, build_from="content")  # as a saved change will leave it
    before = await row(session_factory, site_id)
    assert before.tailored is True and before.content["basics"]["title"] == "Keeper"
    app.state.arq_pool.enqueue_job.reset_mock()

    answer = await client.post(f"/api/sites/{site_id}/again", headers=person.headers)
    assert answer.status_code == 200
    assert answer.json()["status"] == "queued" and answer.json()["public_url"].endswith(before.output_path)
    app.state.arq_pool.enqueue_job.assert_awaited_once_with("generate_site_job", site_id)
    queued = await row(session_factory, site_id)
    assert (queued.build_from, queued.theme, queued.slug) == ("profile", before.theme, before.slug)

    await generate_site_job({"session_factory": session_factory}, site_id)
    after = await row(session_factory, site_id)
    assert (after.status, after.tailored, after.revision) == ("ready", True, 2)
    assert after.output_path == before.output_path and after.slug == before.slug
    assert after.content["basics"]["title"] == "Cartographer"
    [kept] = await versions(session_factory, site_id)
    assert (kept.reason, kept.revision, kept.content["basics"]["title"]) == ("again", 1, "Keeper")


async def test_pressing_make_again_twice_queues_one_job(client, session_factory, folders, monkeypatch):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    app.state.arq_pool.enqueue_job.reset_mock()

    answers = await asyncio.gather(
        client.post(f"/api/sites/{site_id}/again", headers=person.headers),
        client.post(f"/api/sites/{site_id}/again", headers=person.headers),
    )
    assert sorted(a.status_code for a in answers) == [200, 409]
    refused = next(a for a in answers if a.status_code == 409)
    assert refused.json()["detail"] == "This site is being made already."
    app.state.arq_pool.enqueue_job.assert_awaited_once()


async def test_a_site_made_again_long_after_it_was_built_is_not_ended_at_once(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    await change(session_factory, site_id, updated_at=func.now() - timedelta(days=40))
    assert (await client.post(f"/api/sites/{site_id}/again", headers=person.headers)).status_code == 200
    now = await client.get(f"/api/sites/{site_id}", headers=person.headers)
    assert now.json()["status"] == "queued"


async def test_a_deleted_posting_stops_make_again_and_changes_nothing(client, session_factory, folders, monkeypatch):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    async with session_factory() as db:
        await db.execute(JobPosting.__table__.delete())
        await db.commit()
    before = snapshot(await row(session_factory, site_id))
    app.state.arq_pool.enqueue_job.reset_mock()

    answer = await client.post(f"/api/sites/{site_id}/again", headers=person.headers)
    assert answer.status_code == 409 and "has been deleted" in answer.json()["detail"]
    assert snapshot(await row(session_factory, site_id)) == before
    app.state.arq_pool.enqueue_job.assert_not_awaited()


async def test_a_portfolio_cannot_be_made_again(client, session_factory, folders, monkeypatch):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch)
    before = snapshot(await row(session_factory, site_id))
    answer = await client.post(f"/api/sites/{site_id}/again", headers=person.headers)
    assert (answer.status_code, answer.json()["detail"]) == (
        400,
        "Only a site made for a job posting can be made again. Regenerate the portfolio instead.",
    )
    assert snapshot(await row(session_factory, site_id)) == before


async def test_no_queue_ends_make_again_failed_with_the_old_text_and_the_old_page(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    before = await row(session_factory, site_id)
    page = folders / "output" / before.output_path / "index.html"
    assert page.is_file()
    app.state.arq_pool.enqueue_job.side_effect = ConnectionError("connection lost")

    answer = await client.post(f"/api/sites/{site_id}/again", headers=person.headers)
    assert (answer.status_code, answer.json()["status"]) == (200, "failed")
    after = await row(session_factory, site_id)
    assert after.content == before.content and after.revision == before.revision
    assert page.is_file()
    assert (await client.get(f"/api/sites/{site_id}/content", headers=person.headers)).status_code == 200
    assert await versions(session_factory, site_id) == []


async def test_a_build_that_fails_keeps_the_text_and_makes_no_version(client, session_factory, folders, monkeypatch):
    person = await new_person(client, PERRIN)
    site_id = await tailored_site(
        client, session_factory, person, monkeypatch, [{"basics": {"name": "Marigold Thistlewood", "title": "Keeper"}}]
    )
    await change(session_factory, site_id, content_saved_at=func.now())
    before = await row(session_factory, site_id)

    async def broken(input_path):
        raise RuntimeError("the build broke")

    monkeypatch.setattr("app.worker.run_generator", broken)
    assert (await client.post(f"/api/sites/{site_id}/again", headers=person.headers)).status_code == 200
    await generate_site_job({"session_factory": session_factory}, site_id)
    after = await row(session_factory, site_id)
    assert after.status == "failed"
    assert (after.content, after.content_saved_at, after.tailored, after.revision) == (
        before.content, before.content_saved_at, True, before.revision,
    )
    assert await versions(session_factory, site_id) == []


async def test_the_same_text_again_keeps_no_version(client, session_factory, folders, monkeypatch):
    person = await new_person(client, PERRIN)
    same = {"basics": {"name": "Marigold Thistlewood", "title": "Keeper"}}
    site_id = await tailored_site(client, session_factory, person, monkeypatch, [same])
    assert (await client.post(f"/api/sites/{site_id}/again", headers=person.headers)).status_code == 200
    await generate_site_job({"session_factory": session_factory}, site_id)
    after = await row(session_factory, site_id)
    assert (after.status, after.revision) == ("ready", 2)
    assert await versions(session_factory, site_id) == []


async def test_a_portfolio_keeps_a_version_only_when_its_text_was_saved_by_the_person(
    client, session_factory, folders, monkeypatch
):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch)
    ctx = {"session_factory": session_factory}

    async def regenerate(title: str):
        changed = {**PERRIN, "basics": {**PERRIN["basics"], "title": title}}
        assert (await client.put("/api/profile", headers=person.headers, json=changed)).status_code == 200
        assert (await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"})).status_code == 201
        await generate_site_job(ctx, site_id)

    # Nobody saved changes: the text is only the profile, which has its own versions.
    await regenerate("Hive Surveyor")
    assert (await row(session_factory, site_id)).content["basics"]["title"] == "Hive Surveyor"
    assert await versions(session_factory, site_id) == []

    await change(session_factory, site_id, content_saved_at=func.now())
    await regenerate("Apiary Planner")
    after = await row(session_factory, site_id)
    assert after.content["basics"]["title"] == "Apiary Planner" and after.content_saved_at is None
    [kept] = await versions(session_factory, site_id)
    assert (kept.reason, kept.content["basics"]["title"]) == ("again", "Hive Surveyor")


async def test_a_build_overtaken_by_a_new_request_keeps_what_it_made_public(client, session_factory, folders, monkeypatch):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch)
    await change(session_factory, site_id, content_saved_at=func.now())
    before = await row(session_factory, site_id)

    started, gate = asyncio.Event(), asyncio.Event()
    monkeypatch.setattr("app.worker.run_generator", stand_in_build(started, gate))
    changed = {**PERRIN, "basics": {**PERRIN["basics"], "title": "Wax Chandler"}}
    assert (await client.put("/api/profile", headers=person.headers, json=changed)).status_code == 200
    assert (await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"})).status_code == 201
    job = asyncio.create_task(generate_site_job({"session_factory": session_factory}, site_id))
    try:
        await asyncio.wait_for(started.wait(), 10)
        # Asked for again while it is built: the row says queued for the job that waits.
        assert (await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"})).status_code == 201
        gate.set()
        await asyncio.wait_for(job, 10)
    finally:
        gate.set()
        job.cancel()
        await asyncio.gather(job, return_exceptions=True)

    # Its pages are public, so its text is what the app has to show; the job that waits is not touched.
    after = await row(session_factory, site_id)
    assert after.status == "queued"
    assert (after.content["basics"]["title"], after.revision, after.content_saved_at) == ("Wax Chandler", before.revision + 1, None)
    [kept] = await versions(session_factory, site_id)
    assert kept.content == before.content

    # And when the job that waited fails, the stored text still is the public one.
    async def broken(input_path):
        raise RuntimeError("the build broke")

    monkeypatch.setattr("app.worker.run_generator", broken)
    await generate_site_job({"session_factory": session_factory}, site_id)
    failed = await row(session_factory, site_id)
    assert (failed.status, failed.content["basics"]["title"]) == ("failed", "Wax Chandler")


async def test_what_fails_after_the_pages_are_public_leaves_their_text(client, session_factory, folders, monkeypatch):
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch)
    changed = {**PERRIN, "basics": {**PERRIN["basics"], "title": "Wax Chandler"}}
    assert (await client.put("/api/profile", headers=person.headers, json=changed)).status_code == 200

    def broken(*args):
        raise OSError("no room left")

    monkeypatch.setattr("app.worker.publish_photo", broken)
    assert (await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"})).status_code == 201
    await generate_site_job({"session_factory": session_factory}, site_id)
    after = await row(session_factory, site_id)
    assert (after.status, after.content["basics"]["title"], after.revision) == ("failed", "Wax Chandler", 2)


async def test_another_persons_posting_is_never_shown(client, session_factory, folders, monkeypatch):
    other = await new_person(client, PERRIN)
    theirs = await new_posting(client, other)
    person = await new_person(client, PERRIN)
    site_id = await built(client, session_factory, person, monkeypatch, targeted=True)
    await change(session_factory, site_id, job_posting_id=uuid.UUID(theirs))
    seen = {}

    async def draw(content, site, job_posting, has_resume, has_photo):
        seen["posting"] = job_posting
        return "<html></html>"

    monkeypatch.setattr("app.services.site_view.draw", draw)
    one = (await client.get(f"/api/sites/{site_id}", headers=person.headers)).json()
    [listed] = (await client.get("/api/sites", headers=person.headers)).json()
    for answer in (one, listed):
        assert (answer["job_posting_title"], answer["job_posting_company"]) == (None, None)
    assert (await client.post(f"/api/sites/{site_id}/view", headers=person.headers, json={"content": {}})).status_code == 200
    assert seen == {"posting": None}
