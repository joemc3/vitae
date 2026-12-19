"""The model a user picks in Settings reaches every LLM consumer in the form LiteLLM needs.

Settings stores the provider's own model id (``claude-sonnet-5-5``, ``gpt-4o``,
``anthropic/claude-3.5-sonnet`` for OpenRouter). Every consumer must turn that into
``provider/model`` the same way. These tests take the stored value through the real
HTTP endpoints (and the worker job functions), with ``litellm.acompletion`` replaced
by a stand-in that runs LiteLLM's own provider routing and returns a canned answer,
so nothing leaves the machine.
"""

import json
import uuid
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text as sql_text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from testcontainers.postgres import PostgresContainer

from app.database import get_db
from app.main import app
from app.models import Base
from app.services.llm_service import litellm  # imported via the app: a bare `import litellm` first loads ../.env

PROFILE_JSON = json.dumps({
    "basics": {"name": "Jane Doe", "title": "Engineer", "summary": "Ten years of work."},
    "skills": [{"category": "Languages", "items": ["Python"]}],
    "experience": [{"company": "Acme", "title": "Staff Engineer", "current": True}],
})

JOB_JSON = json.dumps({
    "title": "Staff Engineer",
    "company": "Acme",
    "description": "Build things.",
    "requirements": {"required": ["Python"], "preferred": [], "keywords": ["python"]},
})

# (provider, value as Settings stores it, model id the provider must receive)
STORED_FORMS = [
    ("anthropic", "claude-sonnet-5-5", "claude-sonnet-5-5"),
    ("anthropic", "anthropic/claude-sonnet-5-5", "claude-sonnet-5-5"),
    ("openai", "gpt-4o", "gpt-4o"),
    ("openai", "openai/gpt-4o", "gpt-4o"),
    ("gemini", "gemini-2.0-flash", "gemini-2.0-flash"),
    ("gemini", "gemini/gemini-2.0-flash", "gemini-2.0-flash"),
    ("openrouter", "anthropic/claude-3.5-sonnet", "anthropic/claude-3.5-sonnet"),
    ("openrouter", "meta-llama/llama-3.1-70b-instruct", "meta-llama/llama-3.1-70b-instruct"),
    # OpenRouter's own router model carries the provider name in its id.
    ("openrouter", "openrouter/auto", "openrouter/auto"),
]
STORED_IDS = [f"{p}:{m}" for p, m, _ in STORED_FORMS]


class ProviderStandIn:
    """Replaces litellm.acompletion: routes the model with LiteLLM's own logic, records it."""

    def __init__(self, content: str):
        self.content = content
        self.calls: list[dict] = []

    async def __call__(self, **kwargs):
        model_id, provider, _, _ = litellm.get_llm_provider(model=kwargs["model"])
        self.calls.append({"provider": provider, "model_id": model_id, **kwargs})
        message = SimpleNamespace(content=self.content)
        return SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason="stop")])


@pytest.fixture(scope="module")
def postgres_container():
    with PostgresContainer("postgres:16-alpine") as postgres:
        yield postgres


@pytest.fixture(scope="module")
def db_url(postgres_container):
    return postgres_container.get_connection_url().replace("psycopg2", "asyncpg")


@pytest.fixture
async def session_factory(db_url):
    engine = create_async_engine(db_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


@pytest.fixture
async def client(session_factory):
    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    app.state.arq_pool = AsyncMock()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    app.dependency_overrides.clear()


async def _user_with_model(client: AsyncClient, provider: str, stored_model: str) -> dict:
    """Register, save a key and pick a model exactly as the Settings page does."""
    email = f"route-{uuid.uuid4().hex[:8]}@example.com"
    resp = await client.post("/api/auth/register", json={"email": email, "password": "SecurePass123!"})
    headers = {"Authorization": f"Bearer {resp.json()['access_token']}"}
    resp = await client.post(
        "/api/settings/api-keys", headers=headers, json={"provider": provider, "api_key": "sk-stand-in"}
    )
    assert resp.status_code == 201
    resp = await client.put(
        f"/api/settings/api-keys/{provider}/model", headers=headers, json={"model": stored_model}
    )
    assert resp.status_code == 204
    return headers


async def _completed_document(client: AsyncClient, headers: dict, session_factory) -> None:
    resp = await client.post(
        "/api/documents",
        headers=headers,
        files={"files": ("resume.md", BytesIO(b"# Jane Doe\nEngineer."), "text/markdown")},
    )
    assert resp.status_code == 201
    async with session_factory() as db:
        await db.execute(
            sql_text("UPDATE documents SET status = 'completed', parsed_text = 'Jane Doe, Engineer' WHERE id = :id"),
            {"id": resp.json()[0]["id"]},
        )
        await db.commit()


def _sse_events(body: str) -> list[tuple[str, dict]]:
    events = []
    for block in body.split("\n\n"):
        name, data = None, None
        for line in block.split("\n"):
            if line.startswith("event: "):
                name = line[7:]
            elif line.startswith("data: "):
                data = json.loads(line[6:])
        if name:
            events.append((name, data))
    return events


def _assert_routed(stand_in: ProviderStandIn, provider: str, model_id: str) -> None:
    assert stand_in.calls, "the provider was never called"
    for call in stand_in.calls:
        assert call["provider"] == provider
        assert call["model_id"] == model_id
        assert call["api_key"] == "sk-stand-in"


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,stored,model_id", STORED_FORMS, ids=STORED_IDS)
async def test_profile_synthesis_as_the_profile_page_sends_it(client, session_factory, provider, stored, model_id):
    headers = await _user_with_model(client, provider, stored)
    await _completed_document(client, headers, session_factory)

    # The Profile page as deployed on 2026-12-12 sends the stored value as `model`.
    stand_in = ProviderStandIn(PROFILE_JSON)
    with patch("app.services.llm_service.litellm.acompletion", stand_in):
        resp = await client.post("/api/profile/synthesize", headers=headers, json={"model": stored})

    events = _sse_events(resp.text)
    assert ("error" not in [e for e, _ in events]), events
    assert "complete" in [e for e, _ in events]
    _assert_routed(stand_in, provider, model_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,stored,model_id", STORED_FORMS, ids=STORED_IDS)
async def test_profile_synthesis_by_provider(client, session_factory, provider, stored, model_id):
    """What the Profile page sends since this fix: the provider whose model to use."""
    headers = await _user_with_model(client, provider, stored)
    await _completed_document(client, headers, session_factory)

    stand_in = ProviderStandIn(PROFILE_JSON)
    with patch("app.services.llm_service.litellm.acompletion", stand_in):
        resp = await client.post("/api/profile/synthesize", headers=headers, json={"provider": provider})

    assert [e for e, _ in _sse_events(resp.text)][-1] == "complete", resp.text
    _assert_routed(stand_in, provider, model_id)
    assert stand_in.calls[0]["timeout"] >= 300


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,stored,model_id", STORED_FORMS, ids=STORED_IDS)
async def test_test_connection(client, provider, stored, model_id):
    headers = await _user_with_model(client, provider, stored)
    stand_in = ProviderStandIn("ok")
    with patch("app.services.llm_service.litellm.acompletion", stand_in):
        resp = await client.post("/api/settings/test-connection", headers=headers, json={"provider": provider})
    assert resp.json()["status"] == "ok", resp.json()
    _assert_routed(stand_in, provider, model_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,stored,model_id", STORED_FORMS, ids=STORED_IDS)
async def test_job_posting_extraction(client, provider, stored, model_id):
    headers = await _user_with_model(client, provider, stored)

    stand_in = ProviderStandIn(JOB_JSON)
    with patch("app.services.llm_service.litellm.acompletion", stand_in):
        resp = await client.post(
            "/api/job-postings/from-text", headers=headers, json={"raw_text": "Staff Engineer at Acme. Python."}
        )
    assert resp.status_code == 200, resp.text
    _assert_routed(stand_in, provider, model_id)

    class FakePage:
        status_code = 200
        headers = {"content-type": "text/html"}
        text = "<html><body><h1>Staff Engineer</h1><p>Acme wants Python.</p></body></html>"

        def raise_for_status(self):
            return None

    class FakeHttp:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def get(self, url):
            return FakePage()

    stand_in = ProviderStandIn(JOB_JSON)
    with (
        patch("app.services.llm_service.litellm.acompletion", stand_in),
        patch("app.services.job_posting_extractor.httpx.AsyncClient", FakeHttp),
    ):
        resp = await client.post(
            "/api/job-postings/from-url", headers=headers, json={"url": "https://jobs.example.com/1"}
        )
    assert resp.status_code == 200, resp.text
    _assert_routed(stand_in, provider, model_id)


async def _profile_username_and_posting(client: AsyncClient, headers: dict) -> str:
    resp = await client.put("/api/auth/username", headers=headers, json={"username": f"u{uuid.uuid4().hex[:10]}"})
    assert resp.status_code == 200, resp.text
    resp = await client.put("/api/profile", headers=headers, json=json.loads(PROFILE_JSON))
    assert resp.status_code == 200, resp.text
    resp = await client.post(
        "/api/job-postings", headers=headers, json={"title": "Staff Engineer", "company": "Acme", "description": "Build."}
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,stored,model_id", STORED_FORMS, ids=STORED_IDS)
async def test_worker_targeted_site_tailoring(client, session_factory, tmp_path, monkeypatch, provider, stored, model_id):
    from app.config import settings
    from app.models.site import Site
    from app.worker import generate_site_job

    # The build is a stand-in, but its pages are copied into the public folder: a folder of this test.
    monkeypatch.setattr(settings, "output_dir", str(tmp_path / "output"))
    monkeypatch.setattr(settings, "generation_dir", str(tmp_path / "generation"))

    headers = await _user_with_model(client, provider, stored)
    posting_id = await _profile_username_and_posting(client, headers)
    resp = await client.post(
        "/api/sites/targeted", headers=headers, json={"job_posting_id": posting_id, "theme": "minimal"}
    )
    assert resp.status_code in (200, 201, 202), resp.text
    site_id = resp.json()["id"]

    stand_in = ProviderStandIn(PROFILE_JSON)
    with (
        patch("app.services.llm_service.litellm.acompletion", stand_in),
        patch("app.worker.write_input_file", return_value="input.json"),
        patch("app.worker.run_generator", AsyncMock()),
        patch("app.worker.cleanup_generation_dir"),
    ):
        await generate_site_job({"session_factory": session_factory}, site_id)

    async with session_factory() as db:
        site = (await db.execute(select(Site).where(Site.id == uuid.UUID(site_id)))).scalar_one()
    assert site.status == "ready", site.error_message
    _assert_routed(stand_in, provider, model_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,stored,model_id", STORED_FORMS, ids=STORED_IDS)
async def test_worker_targeted_resume(client, session_factory, tmp_path, provider, stored, model_id):
    from app.models.resume import Resume
    from app.worker import generate_resume_job

    headers = await _user_with_model(client, provider, stored)
    posting_id = await _profile_username_and_posting(client, headers)
    resp = await client.post(
        "/api/resumes/targeted", headers=headers, json={"job_posting_id": posting_id, "theme": "plain"}
    )
    assert resp.status_code in (200, 201, 202), resp.text
    resume_id = resp.json()["id"]

    stand_in = ProviderStandIn(json.dumps({"summary": "Engineer.", "experience": [], "skills": []}))
    with (
        patch("app.services.llm_service.litellm.acompletion", stand_in),
        patch("app.worker.render_resume_html", return_value="<html></html>"),
        patch("app.worker.render_pdf", return_value=b"%PDF-stand-in"),
        patch("app.worker.count_pdf_pages", return_value=1),
        patch("app.worker.settings.output_dir", str(tmp_path)),
    ):
        await generate_resume_job({"session_factory": session_factory}, resume_id)

    async with session_factory() as db:
        resume = (await db.execute(select(Resume).where(Resume.id == uuid.UUID(resume_id)))).scalar_one()
    assert resume.status == "ready", resume.error_message
    _assert_routed(stand_in, provider, model_id)


# --- Failures: seen by the page, recorded in the log -----------------------------


class FailingProvider:
    def __init__(self, message: str):
        self.message = message

    async def __call__(self, **kwargs):
        raise RuntimeError(self.message)


@pytest.mark.asyncio
async def test_synthesis_failure_is_sent_and_logged_without_key_or_document_text(client, session_factory, caplog):
    headers = await _user_with_model(client, "openai", "gpt-4o")
    await _completed_document(client, headers, session_factory)

    # A provider error that echoes the key and carries markup.
    message = 'AuthenticationError: Incorrect API key provided: sk-stand-in <img src=x onerror="alert(1)">'
    with (
        caplog.at_level("INFO", logger="app"),
        patch("app.services.llm_service.litellm.acompletion", FailingProvider(message)),
    ):
        resp = await client.post("/api/profile/synthesize", headers=headers, json={"provider": "openai"})

    name, data = _sse_events(resp.text)[-1]
    assert name == "error"
    assert data["message"].startswith("Synthesis failed: ")
    assert "sk-stand-in" not in data["message"]

    lines = [r.getMessage() for r in caplog.records if r.name == "app.routers.profile"]
    assert len(lines) == 1, lines
    assert "Profile synthesis failed" in lines[0]
    assert "OpenAI gave an error that Vitae does not know" in lines[0]  # none of the provider's words
    assert "Incorrect API key provided" not in lines[0]
    assert "sk-stand-in" not in lines[0]
    assert "Jane Doe" not in lines[0]


@pytest.mark.asyncio
async def test_invalid_profile_shape_is_logged_without_document_text(client, session_factory, caplog):
    headers = await _user_with_model(client, "anthropic", "claude-sonnet-5-5")
    await _completed_document(client, headers, session_factory)

    # Valid JSON whose values (document-derived) do not fit the schema, twice.
    bad = json.dumps({"basics": {"name": ["Jane Doe secret-detail"]}})
    with (
        caplog.at_level("INFO", logger="app"),
        patch("app.services.llm_service.litellm.acompletion", ProviderStandIn(bad)),
    ):
        resp = await client.post("/api/profile/synthesize", headers=headers, json={"provider": "anthropic"})

    name, data = _sse_events(resp.text)[-1]
    assert name == "error"
    assert "basics.name" in data["message"]
    lines = [r.getMessage() for r in caplog.records if r.name == "app.routers.profile"]
    assert len(lines) == 1 and "basics.name" in lines[0]
    assert "secret-detail" not in lines[0]


@pytest.mark.asyncio
async def test_provider_without_a_model_is_a_400(client, session_factory):
    headers = await _user_with_model(client, "anthropic", "claude-sonnet-5-5")
    await _completed_document(client, headers, session_factory)
    stand_in = ProviderStandIn(PROFILE_JSON)
    with patch("app.services.llm_service.litellm.acompletion", stand_in):
        resp = await client.post("/api/profile/synthesize", headers=headers, json={"provider": "openai"})
    # A plain 400 before any stream, so even a page without error-event handling shows it.
    assert resp.status_code == 400
    assert "No model selected for openai" in resp.json()["detail"]
    assert stand_in.calls == []


@pytest.mark.asyncio
async def test_unknown_model_from_an_old_page_is_a_400(client, session_factory):
    headers = await _user_with_model(client, "anthropic", "claude-sonnet-5-5")
    await _completed_document(client, headers, session_factory)
    stand_in = ProviderStandIn(PROFILE_JSON)
    with patch("app.services.llm_service.litellm.acompletion", stand_in):
        resp = await client.post("/api/profile/synthesize", headers=headers, json={"model": "gpt-4o"})
    assert resp.status_code == 400
    assert "not chosen in Settings" in resp.json()["detail"]
    assert stand_in.calls == []


@pytest.mark.asyncio
async def test_old_page_model_prefers_the_exact_stored_id(client, session_factory):
    """OpenAI stores gpt-4o, OpenRouter stores openai/gpt-4o: an old page sending
    "openai/gpt-4o" picked the OpenRouter entry, so it must go to OpenRouter."""
    headers = await _user_with_model(client, "openrouter", "openai/gpt-4o")
    await client.post("/api/settings/api-keys", headers=headers, json={"provider": "openai", "api_key": "sk-stand-in"})
    await client.put("/api/settings/api-keys/openai/model", headers=headers, json={"model": "gpt-4o"})
    await _completed_document(client, headers, session_factory)

    stand_in = ProviderStandIn(PROFILE_JSON)
    with patch("app.services.llm_service.litellm.acompletion", stand_in):
        resp = await client.post("/api/profile/synthesize", headers=headers, json={"model": "openai/gpt-4o"})
    assert _sse_events(resp.text)[-1][0] == "complete"
    _assert_routed(stand_in, "openrouter", "openai/gpt-4o")


@pytest.mark.asyncio
async def test_answer_cut_at_output_limit_is_named(client, session_factory):
    headers = await _user_with_model(client, "anthropic", "claude-sonnet-5-5")
    await _completed_document(client, headers, session_factory)

    async def truncated(**kwargs):
        message = SimpleNamespace(content='{"basics": {"name": "Ja')
        return SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason="length")])

    with patch("app.services.llm_service.litellm.acompletion", truncated):
        resp = await client.post("/api/profile/synthesize", headers=headers, json={"provider": "anthropic"})
    name, data = _sse_events(resp.text)[-1]
    assert name == "error" and "output limit" in data["message"]


@pytest.mark.asyncio
async def test_long_synthesis_keeps_the_stream_alive(client, session_factory):
    import asyncio

    headers = await _user_with_model(client, "anthropic", "claude-sonnet-5-5")
    await _completed_document(client, headers, session_factory)

    async def slow(**kwargs):
        await asyncio.sleep(0.3)
        message = SimpleNamespace(content=PROFILE_JSON)
        return SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason="stop")])

    with (
        patch("app.routers.profile.SSE_KEEPALIVE_SECONDS", 0.05),
        patch("app.services.llm_service.litellm.acompletion", slow),
    ):
        resp = await client.post("/api/profile/synthesize", headers=headers, json={"provider": "anthropic"})
    assert ": keepalive\n\n" in resp.text
    assert resp.headers["x-accel-buffering"] == "no"
    assert _sse_events(resp.text)[-1][0] == "complete"


@pytest.mark.asyncio
async def test_job_posting_with_no_model_is_400(client):
    resp = await client.post("/api/auth/register", json={"email": f"n-{uuid.uuid4().hex[:8]}@example.com", "password": "SecurePass123!"})
    headers = {"Authorization": f"Bearer {resp.json()['access_token']}"}
    resp = await client.post("/api/job-postings/from-text", headers=headers, json={"raw_text": "x"})
    assert resp.status_code == 400
    assert "Settings" in resp.json()["detail"]


@pytest.mark.asyncio
@pytest.mark.parametrize("bad", ["", "   ", "x" * 201])
async def test_model_select_rejects_blank_or_too_long(client, bad):
    resp = await client.post("/api/auth/register", json={"email": f"b-{uuid.uuid4().hex[:8]}@example.com", "password": "SecurePass123!"})
    headers = {"Authorization": f"Bearer {resp.json()['access_token']}"}
    await client.post("/api/settings/api-keys", headers=headers, json={"provider": "anthropic", "api_key": "sk-stand-in"})
    resp = await client.put("/api/settings/api-keys/anthropic/model", headers=headers, json={"model": bad})
    assert resp.status_code == 422
