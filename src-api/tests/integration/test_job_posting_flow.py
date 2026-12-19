import json
import logging
import socket
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import AsyncMock, patch

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from testcontainers.postgres import PostgresContainer

from app.database import get_db
from app.main import app
from app.models import Base
from app.services import job_posting_extractor
from app.services.job_posting_extractor import SENTENCES
from tests.fake_messages_api import FakeMessagesApi, error, message


@pytest.fixture(scope="module")
def postgres_container():
    with PostgresContainer("postgres:16-alpine") as postgres:
        yield postgres


@pytest.fixture(scope="module")
def db_url(postgres_container):
    return postgres_container.get_connection_url().replace("psycopg2", "asyncpg")


@pytest.fixture
async def client(db_url):
    engine = create_async_engine(db_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(engine, expire_on_commit=False)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    app.state.arq_pool = AsyncMock()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


async def _register_and_get_token(client: AsyncClient) -> str:
    email = f"test-{uuid.uuid4().hex[:8]}@example.com"
    resp = await client.post(
        "/api/auth/register",
        json={"email": email, "password": "SecurePass123!"},
    )
    return resp.json()["access_token"]


def _auth_headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


class TestJobPostingCRUD:
    @pytest.mark.asyncio
    async def test_create_and_list(self, client):
        token = await _register_and_get_token(client)
        headers = _auth_headers(token)

        resp = await client.post(
            "/api/job-postings",
            headers=headers,
            json={
                "title": "Senior Engineer",
                "company": "Acme Corp",
                "description": "Build distributed systems.",
            },
        )
        assert resp.status_code == 201
        posting_id = resp.json()["id"]

        # List
        resp = await client.get("/api/job-postings", headers=headers)
        assert resp.status_code == 200
        assert len(resp.json()) == 1
        assert resp.json()[0]["id"] == posting_id

    @pytest.mark.asyncio
    async def test_update_and_get(self, client):
        token = await _register_and_get_token(client)
        headers = _auth_headers(token)

        resp = await client.post(
            "/api/job-postings",
            headers=headers,
            json={
                "title": "Engineer",
                "company": "Acme",
                "description": "Description.",
            },
        )
        posting_id = resp.json()["id"]

        resp = await client.put(
            f"/api/job-postings/{posting_id}",
            headers=headers,
            json={"title": "Senior Engineer"},
        )
        assert resp.status_code == 200
        assert resp.json()["title"] == "Senior Engineer"

        resp = await client.get(f"/api/job-postings/{posting_id}", headers=headers)
        assert resp.json()["title"] == "Senior Engineer"

    @pytest.mark.asyncio
    async def test_delete(self, client):
        token = await _register_and_get_token(client)
        headers = _auth_headers(token)

        resp = await client.post(
            "/api/job-postings",
            headers=headers,
            json={
                "title": "Engineer",
                "company": "Acme",
                "description": "Desc.",
            },
        )
        posting_id = resp.json()["id"]

        resp = await client.delete(f"/api/job-postings/{posting_id}", headers=headers)
        assert resp.status_code == 204

        resp = await client.get(f"/api/job-postings/{posting_id}", headers=headers)
        assert resp.status_code == 404

    @pytest.mark.asyncio
    async def test_from_text_returns_draft(self, client):
        token = await _register_and_get_token(client)
        headers = _auth_headers(token)

        # Need an API key with selected model
        from sqlalchemy import text as sql_text
        async for db in app.dependency_overrides[get_db]():
            from app.middleware.auth import auth_service
            payload = auth_service.decode_access_token(token)
            user_id = payload["sub"]

            await db.execute(
                sql_text(
                    "INSERT INTO api_keys (id, user_id, provider, encrypted_key, nonce, selected_model) "
                    "VALUES (gen_random_uuid(), :uid, 'anthropic', :key, :nonce, 'anthropic/claude-sonnet-4-20250514')"
                ),
                {"uid": user_id, "key": b"fake", "nonce": b"fake12bytes!"},
            )
            await db.commit()

        extraction_json = json.dumps({
            "title": "Backend Dev",
            "company": "TestCo",
            "description": "Build APIs.",
            "requirements": {"required_skills": ["Python"]},
        })

        with patch("app.services.job_posting_extractor.llm_service") as mock_llm:
            mock_llm.complete = AsyncMock(return_value=extraction_json)

            resp = await client.post(
                "/api/job-postings/from-text",
                headers=headers,
                json={"raw_text": "Backend Dev at TestCo. Requirements: Python."},
            )
            assert resp.status_code == 200
            data = resp.json()
            assert data["title"] == "Backend Dev"
            assert data["company"] == "TestCo"


# --- Reading a posting: every way it can go wrong ends in a draft or in a sentence ----------

MARKER = "zq-posting-marker"
KEY = "sk-ant-invented-key-0000"
POSTING = f"Lantern Yard needs a Lead Planner. {MARKER} Plans the yearly cycle."
FULL = {"title": "Lead Planner", "company": "Lantern Yard", "description": "Plans the yearly cycle."}


class PageServer:
    """Pages for from-url, on 127.0.0.1: one path for each way a fetch can go."""

    def __init__(self):
        outer = self
        self.hits: list[str] = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                outer.hits.append(self.path)
                path = self.path.split("?")[0]
                status, headers, body = 200, {"content-type": "text/html"}, b""
                if path == "/ok":
                    body = f"<html><body><h1>Lead Planner</h1><p>{POSTING}</p></body></html>".encode()
                elif path in ("/403", "/404", "/410", "/500", "/503", "/401", "/429", "/999"):
                    status = int(path[1:])
                elif path == "/loop":
                    status, headers = 302, {"location": "/loop"}
                elif path == "/slow":
                    time.sleep(1.5)
                    body = b"<p>late</p>"
                elif path == "/pdf":
                    headers, body = {"content-type": "application/pdf"}, b"%PDF-1.4 invented"
                elif path == "/empty":
                    body = b"<html><body>   </body></html>"
                elif path == "/script":
                    body = b"<html><body><script>render('app')</script><noscript>Enable JavaScript</noscript></body></html>"
                else:
                    status = 404
                self.send_response(status)
                for name, value in {**headers, "content-length": str(len(body))}.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(body)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def url(self, path: str) -> str:
        return f"http://127.0.0.1:{self.server.server_port}{path}"

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def pages():
    server = PageServer()
    yield server
    server.stop()


@pytest.fixture
def api(monkeypatch):
    server = FakeMessagesApi().start()
    monkeypatch.setenv("ANTHROPIC_API_BASE", server.url)
    yield server
    server.stop()


async def _person_with_model(client: AsyncClient) -> dict:
    headers = _auth_headers(await _register_and_get_token(client))
    saved = await client.post("/api/settings/api-keys", headers=headers, json={"provider": "anthropic", "api_key": KEY})
    assert saved.status_code == 201, saved.text
    chosen = await client.put("/api/settings/api-keys/anthropic/model", headers=headers, json={"model": "claude-sonnet-5-5"})
    assert chosen.status_code == 204, chosen.text
    return headers


def _answer(api, text):
    api.answer(message(text))


def _logged(caplog) -> str:
    return " ".join(r.getMessage() for r in caplog.records)


def _assert_not_logged(caplog, *kinds, host=None):
    """The kind is named; neither the posting's text nor the key is anywhere; the log's own line has no path."""
    caplog.set_level(logging.DEBUG)
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("Job posting not read")]
    assert len(lines) == 1, lines
    for kind in kinds:
        assert kind in lines[0], lines[0]
    if host:
        assert f"host {host}" in lines[0]
    ours = [r.getMessage() for r in caplog.records if not r.name.startswith(("LiteLLM", "litellm"))]
    assert not [m for m in ours if MARKER in m or KEY in m or "/ok" in m]
    assert not [r for r in caplog.records if KEY in r.getMessage()]
    assert not [r for r in caplog.records if MARKER in r.getMessage() and not r.name.startswith(("LiteLLM", "litellm"))]
    assert not [r for r in caplog.records if r.exc_info and MARKER in repr(r.exc_info[1])]


async def _from_text(client, headers, text=POSTING):
    return await client.post("/api/job-postings/from-text", headers=headers, json={"raw_text": text})


async def _from_url(client, headers, url):
    return await client.post("/api/job-postings/from-url", headers=headers, json={"url": url})


class TestTheModelsAnswerBecomesADraft:
    @pytest.mark.asyncio
    @pytest.mark.parametrize("missing", ["title", "company", "description"])
    async def test_answer_without_one_field(self, client, api, missing):
        headers = await _person_with_model(client)
        _answer(api, json.dumps({k: v for k, v in FULL.items() if k != missing}))
        resp = await _from_text(client, headers)
        assert resp.status_code == 200, resp.text
        draft = resp.json()
        assert draft[missing] == ("" if missing != "description" else POSTING)
        for name in set(FULL) - {missing}:
            assert draft[name] == FULL[name]
        assert draft["raw_text"] == POSTING

    @pytest.mark.asyncio
    @pytest.mark.parametrize("answer", ["{}", json.dumps({"requirements": {"required_skills": ["Maps"]}})])
    async def test_answer_with_none_of_them(self, client, api, answer):
        headers = await _person_with_model(client)
        _answer(api, answer)
        resp = await _from_text(client, headers)
        assert resp.status_code == 200, resp.text
        assert (resp.json()["title"], resp.json()["company"], resp.json()["description"]) == ("", "", POSTING)

    @pytest.mark.asyncio
    @pytest.mark.parametrize("wrong", [7, None, ["a"], {"a": "b"}, True])
    @pytest.mark.parametrize("field", ["title", "company", "description", "requirements"])
    async def test_wrong_types(self, client, api, field, wrong):
        headers = await _person_with_model(client)
        _answer(api, json.dumps({**FULL, field: wrong}))
        resp = await _from_text(client, headers)
        assert resp.status_code == 200, resp.text
        draft = resp.json()
        if field in ("title", "company"):
            assert draft[field] == ""
        if field == "description":
            assert draft["description"] == ("a" if wrong == ["a"] else POSTING)
        if field == "requirements":
            kept = {"7": {"qualifications": ["7"]}, "['a']": {"qualifications": ["a"]}, "{'a': 'b'}": {"a": "b"}}
            assert draft["requirements"] == kept.get(str(wrong))

    @pytest.mark.asyncio
    async def test_placeholder_words_are_empty(self, client, api):
        headers = await _person_with_model(client)
        _answer(api, json.dumps({"title": "Unknown", "company": "N/A", "description": "Not specified"}))
        draft = (await _from_text(client, headers)).json()
        assert (draft["title"], draft["company"], draft["description"]) == ("", "", POSTING)

    @pytest.mark.asyncio
    async def test_overlong_title_is_cut(self, client, api):
        headers = await _person_with_model(client)
        _answer(api, json.dumps({**FULL, "title": "Planner " * 100}))
        draft = (await _from_text(client, headers)).json()
        assert 0 < len(draft["title"]) <= 255

    @pytest.mark.asyncio
    async def test_nul_and_lone_surrogate_escapes(self, client, api):
        headers = await _person_with_model(client)
        _answer(api, '{"title": "Lead\\u0000 Planner\\ud83d", "company": "Lantern\\u0000", "description": "Plans\\ud83d it."}')
        resp = await _from_text(client, headers)
        assert resp.status_code == 200, resp.text
        draft = resp.json()
        assert (draft["title"], draft["company"], draft["description"]) == ("Lead Planner", "Lantern", "Plans it.")

    @pytest.mark.asyncio
    async def test_raw_newline_in_a_string(self, client, api):
        headers = await _person_with_model(client)
        _answer(api, '{"title": "Lead Planner", "company": "Lantern Yard", "description": "Line one\nline two"}')
        assert (await _from_text(client, headers)).json()["description"] == "Line one\nline two"

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "wrapped",
        [
            "Here is the posting:\n{json}\nLet me know if you need more.",
            "```json\n{json}\n```",
            "Sure.\n```\n{json}\n```\nDone.",
            "[{json}]",
        ],
    )
    async def test_prose_fence_or_list_around_the_object(self, client, api, wrapped):
        headers = await _person_with_model(client)
        _answer(api, wrapped.replace("{json}", json.dumps(FULL)))
        resp = await _from_text(client, headers)
        assert resp.status_code == 200, resp.text
        assert resp.json()["company"] == "Lantern Yard"

    @pytest.mark.asyncio
    @pytest.mark.parametrize("answer", ["I cannot do that.", "[1, 2]", "42", '{"title": "Lead Plan', "```json\n{\n```", "\"just a string\""])
    async def test_unreadable_answers(self, client, api, caplog, answer):
        headers = await _person_with_model(client)
        _answer(api, answer)
        resp = await _from_text(client, headers)
        assert resp.status_code == 422
        assert resp.json()["detail"] == SENTENCES["unreadable"]
        _assert_not_logged(caplog, "unreadable")

    @pytest.mark.asyncio
    async def test_cut_off_answer(self, client, api, caplog):
        headers = await _person_with_model(client)
        api.answer(message('{"title": "Lead', stop_reason="max_tokens"))
        resp = await _from_text(client, headers)
        assert resp.status_code == 422
        assert "cut off" in resp.json()["detail"]
        _assert_not_logged(caplog, "cut_off")

    @pytest.mark.asyncio
    async def test_refused_key(self, client, api, caplog):
        headers = await _person_with_model(client)
        api.answer(error(401, "authentication_error", f"invalid x-api-key {KEY} {MARKER}"))
        resp = await _from_text(client, headers)
        assert resp.status_code == 422
        assert "did not accept the API key" in resp.json()["detail"]
        assert KEY not in resp.text and MARKER not in resp.text
        _assert_not_logged(caplog, "key_refused")

    @pytest.mark.asyncio
    async def test_ai_timeout(self, client, api, caplog, monkeypatch):
        headers = await _person_with_model(client)
        monkeypatch.setattr(job_posting_extractor, "AI_SECONDS", 1)
        api.responder = lambda _request: (time.sleep(2.5), message(json.dumps(FULL)))[1]
        resp = await _from_text(client, headers)
        assert resp.status_code == 422
        assert resp.json()["detail"] == SENTENCES["ai_timeout"]
        _assert_not_logged(caplog, "ai_timeout")

    @pytest.mark.asyncio
    @pytest.mark.parametrize("blank", ["", "   \\n\\t ", "\\u0000"])
    async def test_blank_pasted_text_asks_no_model(self, client, api, caplog, blank):
        headers = await _person_with_model(client)
        api.answer(message(json.dumps(FULL)))
        resp = await client.post(
            "/api/job-postings/from-text", headers={**headers, "content-type": "application/json"},
            content='{"raw_text": "%s"}' % blank,
        )
        assert resp.status_code == 422
        assert resp.json()["detail"] == SENTENCES["blank"]
        assert api.requests == []
        _assert_not_logged(caplog, "blank")

    @pytest.mark.asyncio
    async def test_an_unforeseen_error_is_a_500_with_a_sentence(self, client, api, caplog):
        headers = await _person_with_model(client)
        _answer(api, json.dumps(FULL))
        with patch.object(job_posting_extractor, "to_draft", side_effect=RuntimeError(f"{MARKER} {KEY}")):
            resp = await _from_text(client, headers)
        assert resp.status_code == 500
        assert resp.json()["detail"] == SENTENCES["other"]
        assert MARKER not in resp.text and KEY not in resp.text
        _assert_not_logged(caplog, "other", "RuntimeError")


class TestFetchingAPage:
    @pytest.mark.asyncio
    async def test_a_page_becomes_a_draft(self, client, api, pages):
        headers = await _person_with_model(client)
        _answer(api, json.dumps(FULL))
        resp = await _from_url(client, headers, pages.url("/ok?ref=zz"))
        assert resp.status_code == 200, resp.text
        draft = resp.json()
        assert draft["title"] == "Lead Planner"
        assert draft["source_url"] == pages.url("/ok?ref=zz")
        assert MARKER in draft["raw_text"]

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "path,kind",
        [
            ("/403", "refused"), ("/401", "refused"), ("/429", "refused"), ("/999", "refused"),
            ("/404", "not_found"), ("/410", "not_found"),
            ("/500", "site_fault"), ("/503", "site_fault"),
            ("/loop", "redirects"),
            ("/pdf", "not_page"),
            ("/empty", "empty_page"), ("/script", "empty_page"),
        ],
    )
    async def test_fetch_failures(self, client, api, pages, caplog, path, kind):
        headers = await _person_with_model(client)
        _answer(api, json.dumps(FULL))
        resp = await _from_url(client, headers, pages.url(path + "?q=" + MARKER))
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"] == SENTENCES[kind]
        assert api.requests == []  # nothing was sent to the model
        _assert_not_logged(caplog, kind, host="127.0.0.1")

    @pytest.mark.asyncio
    async def test_a_slow_page(self, client, api, pages, caplog, monkeypatch):
        headers = await _person_with_model(client)
        monkeypatch.setattr(job_posting_extractor, "FETCH_SECONDS", 0.3)
        resp = await _from_url(client, headers, pages.url("/slow"))
        assert resp.status_code == 422
        assert resp.json()["detail"] == SENTENCES["timeout"]
        _assert_not_logged(caplog, "timeout")

    @pytest.mark.asyncio
    async def test_a_refused_connection(self, client, api, caplog):
        headers = await _person_with_model(client)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        resp = await _from_url(client, headers, f"http://127.0.0.1:{port}/{MARKER}")
        assert resp.status_code == 422
        assert resp.json()["detail"] == SENTENCES["unreachable"]
        _assert_not_logged(caplog, "unreachable")

    @pytest.mark.asyncio
    @pytest.mark.parametrize("given", ["", "   ", "not an address", "ftp://example.com/job", "http://", "jane@example.com", "https://exa mple.com/x"])
    async def test_not_an_address(self, client, api, caplog, given):
        headers = await _person_with_model(client)
        resp = await _from_url(client, headers, given)
        assert resp.status_code == 422
        assert resp.json()["detail"] == SENTENCES["not_address"]
        assert api.requests == []
        _assert_not_logged(caplog, "not_address")

    @pytest.mark.asyncio
    async def test_a_host_without_a_dot_is_allowed(self, client, api, caplog):
        headers = await _person_with_model(client)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        resp = await _from_url(client, headers, f"http://localhost:{port}/x")
        assert resp.json()["detail"] == SENTENCES["unreachable"]  # an address, though nobody is there

    @pytest.mark.asyncio
    async def test_an_unforeseen_error_while_fetching(self, client, api, pages, caplog):
        headers = await _person_with_model(client)
        with patch.object(job_posting_extractor, "extract_from_html", side_effect=KeyError(f"{MARKER} {KEY}")):
            resp = await _from_url(client, headers, pages.url("/ok"))
        assert resp.status_code == 500
        assert resp.json()["detail"] == SENTENCES["other"]
        _assert_not_logged(caplog, "other", "KeyError")


class TestSavingADraft:
    @pytest.fixture
    async def headers(self, client):
        return _auth_headers(await _register_and_get_token(client))

    GOOD = {"title": "Lead Planner", "company": "Lantern Yard", "description": "Plans the cycle."}

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "change,word",
        [
            ({"title": ""}, "job title"), ({"title": "   "}, "job title"), ({"company": " \n"}, "company name"),
            ({"description": ""}, "description"), ({"description": "\u0000"}, "description"),
            ({"title": "T" * 256}, "job title"), ({"company": "C" * 256}, "company name"),
            ({"source_url": "https://example.com/" + "a" * 2050}, "web address"),
        ],
    )
    async def test_refused_with_a_sentence(self, client, headers, change, word):
        resp = await client.post("/api/job-postings", headers=headers, json={**self.GOOD, **change})
        assert resp.status_code == 422
        assert isinstance(resp.json()["detail"], str) and word in resp.json()["detail"]
        assert (await client.get("/api/job-postings", headers=headers)).json() == []

    @pytest.mark.asyncio
    async def test_nul_and_surrogates_are_taken_out(self, client, headers):
        body = json.dumps({
            "title": "Lead\u0000 Planner ", "company": "Lantern\ud83d Yard", "description": "Plans\u0000.",
            "raw_text": "raw\u0000", "requirements": {"skills\u0000": ["Maps\u0000", "x\ud83d"]},
        })
        resp = await client.post("/api/job-postings", headers={**headers, "content-type": "application/json"}, content=body)
        assert resp.status_code == 201, resp.text
        saved = resp.json()
        assert (saved["title"], saved["company"], saved["description"], saved["raw_text"]) == (
            "Lead Planner", "Lantern Yard", "Plans.", "raw",
        )
        assert saved["requirements"] == {"skills": ["Maps", "x"]}

    @pytest.mark.asyncio
    async def test_update_checks_only_what_is_sent(self, client, headers):
        saved = (await client.post("/api/job-postings", headers=headers, json=self.GOOD)).json()
        resp = await client.put(f"/api/job-postings/{saved['id']}", headers=headers, json={"company": "Brightwater"})
        assert resp.status_code == 200 and resp.json()["company"] == "Brightwater"
        for change, word in (({"title": "  "}, "job title"), ({"title": "T" * 300}, "job title"), ({"description": "\u0000"}, "description")):
            resp = await client.put(f"/api/job-postings/{saved['id']}", headers=headers, json=change)
            assert resp.status_code == 422 and word in resp.json()["detail"]
        again = (await client.get(f"/api/job-postings/{saved['id']}", headers=headers)).json()
        assert (again["title"], again["company"]) == ("Lead Planner", "Brightwater")

    @pytest.mark.asyncio
    async def test_a_draft_with_a_gap_is_saved_once_completed(self, client, api):
        headers = await _person_with_model(client)
        _answer(api, json.dumps({"title": "Lead Planner", "description": "Plans the cycle."}))
        draft = (await _from_text(client, headers)).json()
        assert draft["company"] == ""
        refused = await client.post("/api/job-postings", headers=headers, json=draft)
        assert refused.status_code == 422 and "company name" in refused.json()["detail"]
        saved = await client.post("/api/job-postings", headers=headers, json={**draft, "company": "Lantern Yard"})
        assert saved.status_code == 201, saved.text
        assert saved.json()["company"] == "Lantern Yard" and saved.json()["raw_text"] == POSTING
