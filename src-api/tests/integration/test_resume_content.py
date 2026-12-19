"""A resume and a site keep their own content, and the app can open a resume.

The real API and the real worker jobs run on a real database; the AI and the site
generator are stand-ins, the resume's HTML and PDF are real (WeasyPrint, no network).
Needs Docker. Invented people only.
"""

import copy
import json
import uuid
from pathlib import Path
from unittest.mock import AsyncMock

import fitz  # pymupdf
import pytest
from sqlalchemy import func, select, update

from app.models.output_version import OutputVersion
from app.models.profile import Profile
from app.models.resume import Resume
from app.models.site import Site
from app.services import content_rules
from app.services.site_generator import run_generator  # noqa: F401
from app.services.profile_transform import transform_profile_for_generator
from app.worker import SITE_ANSWER_UNUSABLE, generate_resume_job, generate_site_job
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

PROFILE = {
    "basics": {
        "name": "Wren Halloway",
        "title": "Platform Engineer",
        "email": "wren.halloway@example.com",
        "photo": "https://example.com/me.png",
    },
    "experience": [
        {"company": "Northwind Works", "title": "Lead", "start_date": "2020", "location": "Springfield", "highlights": ["Led."], "employer_group": "mine"},
        {"company": "Harbor Light", "title": "Engineer", "start_date": "2015", "end_date": "2020", "employer_group": "mine"},
    ],
    "projects": [{"name": "Tidepool", "description": "A queue.", "technologies": ["Go"], "url": "https://example.com/tidepool"}],
    "skills": [{"category": "Languages", "items": ["Python"]}],
}

ANSWER = {
    "basics": {"name": "A Name The Model Made Up", "email": "made-up@example.com"},
    "summary": "Builds dependable platforms.",
    "experience": [
        {"company": "Northwind Works", "title": "Lead", "start_date": "2020", "bullets": ["Led the move."], "employer_group": "made-up"},
        {"company": "Harbor Light", "title": "Engineer", "start_date": "2015", "end_date": "2020", "bullets": ["Built billing."]},
    ],
    "skills": [{"category": "Languages", "items": ["Python", "Go"]}],
}


@pytest.fixture
def ai(monkeypatch):
    """The model: answers are taken from `answers` in turn, and every prompt is kept in `prompts`."""
    answers: list = []
    prompts: list = []

    async def complete(model, messages, *args, **kwargs):
        prompts.append(copy.deepcopy(messages))
        answer = answers.pop(0)
        return answer if isinstance(answer, str) else json.dumps(answer)

    monkeypatch.setattr("app.worker.resolve_model", AsyncMock(return_value="stand-in-model"))
    monkeypatch.setattr("app.services.llm_service.complete", complete)
    return answers, prompts


async def make_resume(client, session_factory, person, answers, page_target=2, queued_only=False) -> str:
    await set_model(client, person)
    response = await client.post(
        "/api/resumes/general", headers=person.headers, json={"theme": "plain", "page_target": page_target}
    )
    assert response.status_code == 201, response.text
    resume_id = response.json()["id"]
    if not queued_only:
        await generate_resume_job({"session_factory": session_factory}, resume_id, True)
    return resume_id


async def row(session_factory, resume_id: str) -> dict:
    async with session_factory() as db:
        found = (await db.execute(select(Resume).where(Resume.id == uuid.UUID(resume_id)))).scalar_one()
        return {c.name: getattr(found, c.name) for c in Resume.__table__.columns}


async def add_row(session_factory, person, content, revision=0, status="ready") -> str:
    """A resume row as an earlier version of the app left it."""
    async with session_factory() as db:
        profile = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()
        found = Resume(
            user_id=person.id, profile_id=profile.id, theme="plain", page_target=2, status=status,
            tailored_content=content, revision=revision, pdf_revision=revision, actual_pages=1,
        )
        db.add(found)
        await db.commit()
        return str(found.id)


async def set_status(session_factory, resume_id: str, status: str) -> None:
    async with session_factory() as db:
        await db.execute(update(Resume).where(Resume.id == uuid.UUID(resume_id)).values(status=status))
        await db.commit()


def content_url(resume_id) -> str:
    return f"/api/resumes/{resume_id}/content"


def view_url(resume_id) -> str:
    return f"/api/resumes/{resume_id}/view"


# --- a resume the worker made --------------------------------------------------------------------


async def test_a_resume_made_by_the_worker_has_a_real_pdf_and_content_the_app_can_open(
    client, session_factory, folders, ai
):
    ai[0].append(ANSWER)
    person = await new_person(client, PROFILE)
    resume_id = await make_resume(client, session_factory, person, ai[0])

    download = await client.get(f"/api/resumes/{resume_id}/download", headers=person.headers)
    assert download.status_code == 200 and download.content.startswith(b"%PDF")
    pdf = fitz.open(stream=download.content, filetype="pdf")
    assert len(pdf) == 1
    assert "Wren Halloway" in pdf[0].get_text() and "A Name The Model Made Up" not in pdf[0].get_text()

    opened = await client.get(content_url(resume_id), headers=person.headers)
    assert opened.status_code == 200, opened.text
    body = opened.json()
    assert body["revision"] == body["pdf_revision"] == 1
    assert body["render_error"] is None and body["pages"] == 1 and body["page_target"] == 2
    content = body["content"]
    assert content["basics"] == {"name": "Wren Halloway", "title": "Platform Engineer", "email": "wren.halloway@example.com"}
    lead, engineer = content["experience"]
    # the profile's grouping, not the model's
    assert lead["employer_group"] == engineer["employer_group"] != "made-up"
    assert "Made Up" not in json.dumps(content) and "made-up" not in json.dumps(content)
    assert content["skills"] == [{"category": "Languages", "items": ["Python", "Go"]}]

    stored = await row(session_factory, resume_id)
    assert stored["tailored_content"] == content
    assert stored["revision"] == stored["pdf_revision"] == 1 and stored["content_saved_at"] is None

    # What the page is shown is made from the content as it was sent.
    shown = await client.post(view_url(resume_id), headers=person.headers, json={"content": content})
    assert shown.status_code == 200, shown.text
    html = shown.json()["html"]
    assert '<span data-edit="basics.name">Wren Halloway</span>' in html
    assert '<span data-edit="experience.0.bullets.0">Led the move.</span>' in html
    assert html.split("<head>")[1].startswith('<meta http-equiv="Content-Security-Policy"')


async def test_a_resume_that_runs_over_is_trimmed_without_the_persons_details_and_stores_what_the_pdf_shows(
    client, session_factory, folders, ai
):
    answers, prompts = ai
    long = {
        "summary": "Long.",
        "experience": [
            {"company": "Northwind Works", "title": "Lead", "start_date": "2020", "bullets": [f"Did thing number {n} with care and detail." * 2 for n in range(70)]},
            {"company": "Harbor Light", "title": "Engineer", "start_date": "2015", "end_date": "2020", "bullets": ["x"]},
        ],
    }
    short = {**ANSWER, "summary": "Short.", "experience": [{**ANSWER["experience"][0], "bullets": ["Kept."]}]}
    answers += [long, short]
    person = await new_person(client, PROFILE)
    resume_id = await make_resume(client, session_factory, person, answers, page_target=1)

    assert len(prompts) == 2
    trim = json.dumps(prompts[1])
    for secret in ("Wren", "Halloway", "wren.halloway@example.com", "employer_group", "original-", '"basics"'):
        assert secret not in trim, secret
    assert "Did thing number" in trim  # it is the first answer that it asks to shorten

    found = await row(session_factory, resume_id)
    assert found["status"] == "ready", found["error_message"]
    assert found["actual_pages"] == 1
    assert found["revision"] == found["pdf_revision"] == 1  # one stored text, however many tries
    content = found["tailored_content"]
    assert content["summary"] == "Short." and content["basics"]["name"] == "Wren Halloway"
    assert content["experience"][0]["employer_group"] == "original-0"  # put back after the trim answer
    assert "made-up" not in json.dumps(content)


async def test_changing_the_profile_afterwards_does_not_change_what_a_resume_opens(client, session_factory, folders, ai):
    ai[0].append(ANSWER)
    person = await new_person(client, PROFILE)
    resume_id = await make_resume(client, session_factory, person, ai[0])
    before = (await client.get(content_url(resume_id), headers=person.headers)).json()

    changed = {**PROFILE, "basics": {**PROFILE["basics"], "name": "Wren Renamed", "title": "Somebody Else"}}
    assert (await client.put("/api/profile", headers=person.headers, json=changed)).status_code == 200
    assert (await client.get("/api/resumes", headers=person.headers)).json()[0]["stale"] is True
    assert (await client.get(content_url(resume_id), headers=person.headers)).json() == before
    assert before["content"]["basics"]["name"] == "Wren Halloway"


# --- older rows ----------------------------------------------------------------------------------


async def test_a_row_made_before_contents_were_kept_opens_with_the_profiles_basics_and_is_not_written(
    client, session_factory, folders
):
    person = await new_person(client, PROFILE)
    old = {"summary": "S", "experience": [{"company": "Northwind Works", "title": "Lead", "bullets": ["Did."]}]}
    resume_id = await add_row(session_factory, person, old, revision=0)
    before = await row(session_factory, resume_id)

    body = (await client.get(content_url(resume_id), headers=person.headers)).json()
    assert body["revision"] == 0 and body["pdf_revision"] == 0
    assert body["content"]["basics"]["name"] == "Wren Halloway"
    assert body["content"]["experience"][0]["employer_group"]  # the profile's grouping
    assert (await client.post(view_url(resume_id), headers=person.headers, json={"content": body["content"]})).status_code == 200
    assert await row(session_factory, resume_id) == before


async def test_a_basics_a_model_wrote_in_an_old_row_is_not_shown_and_odd_values_open_as_text(client, session_factory, folders):
    person = await new_person(client, PROFILE)
    odd = {
        "basics": {"name": "The Model's Own Person", "email": "model@example.com"},
        "experience": [{"company": "A", "title": "T", "start_date": 2019, "end_date": 2020.0, "bullets": "One bullet"}],
        "certifications": [{"name": "C", "date": 2019}],
        "skills": ["Python"],
    }
    for revision in (0, 1):
        resume_id = await add_row(session_factory, person, copy.deepcopy(odd), revision=revision)
        before = await row(session_factory, resume_id)
        content = (await client.get(content_url(resume_id), headers=person.headers)).json()["content"]
        entry = content["experience"][0]
        assert (entry["start_date"], entry["end_date"], entry["bullets"]) == ("2019", "2020", ["One bullet"])
        assert content["certifications"] == [{"name": "C", "date": "2019"}]
        assert content["skills"] == [{"items": ["Python"]}]
        if revision == 0:
            assert content["basics"]["name"] == "Wren Halloway"  # the model's is thrown away
        else:
            # From revision 1 the row's own basics are the person's: nothing is looked up
            assert content["basics"]["name"] == "The Model's Own Person"
        assert await row(session_factory, resume_id) == before


# --- who may, and when -----------------------------------------------------------------------------


async def test_another_persons_resume_and_a_missing_token_are_refused(client, session_factory, folders, ai):
    ai[0].append(ANSWER)
    owner = await new_person(client, PROFILE)
    other = await new_person(client, {"basics": {"name": "Rowan Fennimore"}})
    resume_id = await make_resume(client, session_factory, owner, ai[0])

    for call in (
        client.get(content_url(resume_id), headers=other.headers),
        client.post(view_url(resume_id), headers=other.headers, json={"content": {"summary": "x"}}),
        client.get(content_url(uuid.uuid4()), headers=owner.headers),
        client.post(view_url(uuid.uuid4()), headers=owner.headers, json={"content": {}}),
    ):
        response = await call
        assert response.status_code == 404 and response.json()["detail"] == "Resume not found"

    no_token = (await client.get(f"/api/resumes/{resume_id}")).status_code
    assert no_token in (401, 403)
    assert (await client.get(content_url(resume_id))).status_code == no_token
    assert (await client.post(view_url(resume_id), json={"content": {}})).status_code == no_token


async def test_a_resume_still_being_made_is_a_conflict_and_a_failed_one_has_no_text(client, session_factory, folders, ai):
    person = await new_person(client, PROFILE)
    resume_id = await make_resume(client, session_factory, person, ai[0], queued_only=True)
    for state in ("queued", "tailoring", "rendering"):
        await set_status(session_factory, resume_id, state)
        for response in (
            await client.get(content_url(resume_id), headers=person.headers),
            await client.post(view_url(resume_id), headers=person.headers, json={"content": {}}),
        ):
            assert response.status_code == 409, state
            assert response.json()["detail"] == "This resume is still being made."

    sentence = "This resume has no text to show. Delete it and make it again."
    await set_status(session_factory, resume_id, "failed")
    for response in (
        await client.get(content_url(resume_id), headers=person.headers),
        await client.post(view_url(resume_id), headers=person.headers, json={"content": {}}),
    ):
        assert (response.status_code, response.json()["detail"]) == (404, sentence)

    # Ready, but with nothing stored.
    empty = await add_row(session_factory, person, None, revision=0)
    assert (await client.get(content_url(empty), headers=person.headers)).json()["detail"] == sentence


# --- the draft -------------------------------------------------------------------------------------


async def test_a_draft_of_the_wrong_shape_is_refused_with_its_places_and_over_300_kb_too(client, session_factory, folders, ai):
    ai[0].append(ANSWER)
    person = await new_person(client, PROFILE)
    resume_id = await make_resume(client, session_factory, person, ai[0])

    refused = await client.post(
        view_url(resume_id),
        headers=person.headers,
        json={"content": {"summary": 5, "experience": [{"company": "A", "bullets": ["ok", 7]}, "text"], "skills": {"items": []}}},
    )
    assert refused.status_code == 422
    assert {tuple(p["loc"]) for p in refused.json()["detail"]} == {
        ("summary",), ("experience", 0, "bullets", 1), ("experience", 1), ("skills",),
    }
    assert all(set(p) == {"loc", "msg"} for p in refused.json()["detail"])
    for bad in ({}, {"content": None}, {"content": "text"}, {"content": ["x"]}):
        response = await client.post(view_url(resume_id), headers=person.headers, json=bad)
        assert response.status_code == 422 and response.json()["detail"][0]["loc"] == [], bad

    nul = await client.post(view_url(resume_id), headers=person.headers, json={"content": {"summary": "a\u0000b"}})
    assert nul.status_code == 422 and nul.json()["detail"][0]["loc"] == ["summary"]
    assert "a\u0000b" not in json.dumps(nul.json())

    big = await client.post(view_url(resume_id), headers=person.headers, json={"content": {"summary": "x" * 300_001}})
    assert big.status_code == 422 and big.json()["detail"][0]["loc"] == []
    assert (await client.post(view_url(resume_id), headers=person.headers, json={"content": {"summary": "x" * 1000}})).status_code == 200


async def test_the_view_stores_nothing(client, session_factory, folders, ai):
    ai[0].append(ANSWER)
    person = await new_person(client, PROFILE)
    resume_id = await make_resume(client, session_factory, person, ai[0])
    before = await row(session_factory, resume_id)
    content = (await client.get(content_url(resume_id), headers=person.headers)).json()["content"]

    for draft in ({**content, "summary": "A different text, typed but not saved."}, {"summary": "x"}, {}):
        assert (await client.post(view_url(resume_id), headers=person.headers, json={"content": draft})).status_code == 200
    await client.post(view_url(resume_id), headers=person.headers, json={"content": {"summary": 1}})  # refused
    assert await row(session_factory, resume_id) == before
    async with session_factory() as db:
        assert (await db.execute(select(func.count()).select_from(OutputVersion))).scalar_one() == 0


# --- sites ---------------------------------------------------------------------------------------


@pytest.fixture
def generator(monkeypatch):
    """A site generator that keeps the input it was given and writes a page where the real one would."""
    inputs: list = []
    write = stand_in_build()

    async def build(input_path):
        inputs.append(json.loads(Path(input_path).read_text()))
        await write(input_path)

    monkeypatch.setattr("app.worker.run_generator", build)
    return inputs


async def site_row(session_factory, site_id: str) -> Site:
    async with session_factory() as db:
        return (await db.execute(select(Site).where(Site.id == uuid.UUID(site_id)))).scalar_one()


async def expected_content(session_factory, person) -> dict:
    """What the site is built from when nothing tailored it: the profile as stored, without its photo."""
    async with session_factory() as db:
        profile = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()
    return content_rules.normalise("site", profile.data)


async def test_a_portfolio_keeps_the_content_it_was_built_from_and_the_generator_got_the_same(
    client, session_factory, folders, generator
):
    person = await new_person(client, PROFILE)
    site = await new_site(client, person)
    ctx = {"session_factory": session_factory}
    await generate_site_job(ctx, site["id"])

    stored = await site_row(session_factory, site["id"])
    assert stored.status == "ready", stored.error_message
    assert stored.revision == 1 and stored.content_saved_at is None and stored.build_from == "profile"
    assert stored.content == await expected_content(session_factory, person)
    assert "photo" not in stored.content["basics"]  # an address anybody typed is never published
    assert stored.content["experience"][0]["employer_group"] == "mine"

    sent = generator[-1]["portfolio_data"]
    assert sent == transform_profile_for_generator(stored.content, "minimal", "portfolio", has_resume=False, photo=None)
    assert sent["profile"]["photo"] is None

    # Regenerate: made again from the profile as it is now, revision 2.
    assert (await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"})).status_code == 201
    await generate_site_job(ctx, site["id"])
    again = await site_row(session_factory, site["id"])
    assert again.revision == 2 and again.content == stored.content


async def test_a_failed_build_stores_nothing_and_leaves_the_earlier_content(client, session_factory, folders, generator, monkeypatch):
    person = await new_person(client, PROFILE)
    site = await new_site(client, person)
    ctx = {"session_factory": session_factory}
    await generate_site_job(ctx, site["id"])
    before = await site_row(session_factory, site["id"])

    changed = {**PROFILE, "skills": [{"category": "Other", "items": ["Rust"]}]}
    assert (await client.put("/api/profile", headers=person.headers, json=changed)).status_code == 200

    async def broken(input_path):
        raise RuntimeError("the build broke")

    monkeypatch.setattr("app.worker.run_generator", broken)
    assert (await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"})).status_code == 201
    await generate_site_job(ctx, site["id"])
    failed = await site_row(session_factory, site["id"])
    assert failed.status == "failed"
    assert (failed.content, failed.revision) == (before.content, before.revision)


async def test_a_targeted_site_keeps_the_tailored_content_with_the_profiles_grouping(
    client, session_factory, folders, generator, ai
):
    tailored = {
        "basics": {"name": "Wren Halloway", "title": "Tailored title", "photo": "https://example.com/evil.png", "summary": "Tailored."},
        "experience": [
            {"company": "Northwind Works", "title": "Lead", "start_date": "2020", "location": "Springfield", "highlights": "Led teams.", "employer_group": "made-up"},
            {"company": "Harbor Light", "title": "Engineer", "start_date": 2015, "end_date": "2020"},
        ],
        "projects": [{"name": "Tidepool", "technologies": "Go", "url": "https://example.com/tidepool"}],
        "extra": "not a field",
    }
    ai[0].append(tailored)
    person = await new_person(client, PROFILE)
    await set_model(client, person)
    site = await new_site(client, person, targeted=True)
    await generate_site_job({"session_factory": session_factory}, site["id"])

    stored = await site_row(session_factory, site["id"])
    assert stored.status == "ready", stored.error_message
    assert stored.tailored is True and stored.revision == 1
    content = stored.content
    assert "photo" not in content["basics"] and content["basics"]["summary"] == "Tailored."
    assert content["experience"][0]["highlights"] == ["Led teams."]
    assert content["experience"][1]["start_date"] == "2015"
    assert [e["employer_group"] for e in content["experience"]] == ["original-0", "original-0"]
    assert content["projects"] == [{"name": "Tidepool", "technologies": ["Go"], "url": "https://example.com/tidepool"}]
    assert "extra" not in content
    sent = generator[-1]
    assert sent["portfolio_data"]["siteType"] == "targeted"
    assert sent["portfolio_data"]["workExperience"][0]["location"] == "Springfield"
    assert sent["portfolio_data"]["workExperienceGroups"] == transform_profile_for_generator(
        content, "minimal", "targeted", job_posting=sent["portfolio_data"]["jobPosting"]
    )["workExperienceGroups"]


async def test_a_group_the_model_made_up_goes_when_the_profile_has_no_positions(client, session_factory, folders, generator, ai):
    ai[0].append({"basics": {"name": "Wren Halloway"}, "experience": [{"company": "Acme", "title": "Lead", "employer_group": "made-up"}]})
    person = await new_person(client, {"basics": {"name": "Wren Halloway"}})
    await set_model(client, person)
    site = await new_site(client, person, targeted=True)
    await generate_site_job({"session_factory": session_factory}, site["id"])
    stored = await site_row(session_factory, site["id"])
    assert stored.content["experience"] == [{"company": "Acme", "title": "Lead"}]


@pytest.mark.parametrize("answer", ["[]", "{}", '"nothing"', '{"basics": {}, "experience": []}', '{"junk": 1}',
    # A whole section nobody can read would be missing on the public page without a word.
    '{"basics": {"name": "Jordan Example"}, "experience": ["worked at Acme for years"]}'])
async def test_a_tailored_answer_with_nothing_usable_fails_the_site_and_publishes_nothing(
    client, session_factory, folders, generator, ai, answer
):
    ai[0].append(answer)
    person = await new_person(client, PROFILE)
    await set_model(client, person)
    site = await new_site(client, person, targeted=True)
    await generate_site_job({"session_factory": session_factory}, site["id"])

    stored = await site_row(session_factory, site["id"])
    assert stored.status == "failed" and stored.error_message == SITE_ANSWER_UNUSABLE
    assert stored.content is None and stored.revision == 0
    assert generator == []  # not even built
    assert not (folders / "output" / site["output_path"]).exists()


async def test_a_nearly_empty_profile_is_still_built_as_before(client, session_factory, folders, generator):
    person = await new_person(client, {"skills": []})
    site = await new_site(client, person)
    await generate_site_job({"session_factory": session_factory}, site["id"])
    stored = await site_row(session_factory, site["id"])
    assert stored.status == "ready" and stored.content == {} and stored.revision == 1
    assert len(generator) == 1


async def test_a_targeted_site_without_a_model_is_built_from_the_whole_profile_and_keeps_that(
    client, session_factory, folders, generator
):
    person = await new_person(client, PROFILE)
    site = await new_site(client, person, targeted=True)
    await generate_site_job({"session_factory": session_factory}, site["id"])
    stored = await site_row(session_factory, site["id"])
    assert stored.status == "ready" and stored.tailored is False
    assert stored.content == await expected_content(session_factory, person)
