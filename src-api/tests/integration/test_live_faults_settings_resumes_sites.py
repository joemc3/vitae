"""What the live walk found in Settings, resumes and targeted sites. Real API and worker job
on a real database; the generator, the provider and the model are stand-ins. Needs Docker.
Invented data only."""

import httpx
import pytest

from app.worker import generate_site_job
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

KEY = "AIzaInventedKeyForTests0000"


def provider_answers(monkeypatch, status=None, error=None, body=None):
    """httpx.AsyncClient.get answers with `status`, or raises `error`; records the addresses asked."""
    asked = []
    real_get = httpx.AsyncClient.get

    async def get(self, url, **kwargs):
        if not str(url).startswith("https://"):
            return await real_get(self, url, **kwargs)  # the test's own calls to the API
        asked.append(url)
        if error is not None:
            raise error
        request = httpx.Request("GET", url)
        return httpx.Response(status, request=request, json={"data": []} if body is None else body)

    monkeypatch.setattr(httpx.AsyncClient, "get", get)
    return asked


@pytest.mark.parametrize(
    "status,words",
    [
        (401, "did not accept the API key"),
        (403, "did not accept the API key"),
        (402, "no credit left"),
        (429, "too many requests"),
        (500, "could not give its list of models right now"),
        (418, "could not give its list of models right now"),
    ],
)
async def test_a_model_list_the_provider_refuses_is_a_plain_sentence(client, monkeypatch, status, words):
    person = await new_person(client, profile=None)
    await client.post("/api/settings/api-keys", headers=person.headers, json={"provider": "anthropic", "api_key": KEY})
    provider_answers(monkeypatch, status)
    response = await client.get("/api/settings/models/anthropic", headers=person.headers)
    assert response.status_code == 502
    sentence = response.json()["detail"]
    assert words in sentence and sentence.startswith("Anthropic")
    assert "HTTP" not in sentence and KEY not in sentence


async def test_no_answer_from_the_provider_says_so_and_the_key_stays_out_of_answer_and_log(client, monkeypatch, caplog):
    person = await new_person(client, profile=None)
    await client.post("/api/settings/api-keys", headers=person.headers, json={"provider": "gemini", "api_key": KEY})
    asked = provider_answers(monkeypatch, error=httpx.ConnectError(f"cannot reach {KEY}"))
    with caplog.at_level("DEBUG"):
        response = await client.get("/api/settings/models/gemini", headers=person.headers)
    assert KEY in asked[0]  # the Gemini address does carry it
    assert response.status_code == 502
    assert response.json()["detail"] == "Google Gemini could not be reached. Check the connection and try again."
    assert KEY not in response.text and KEY not in caplog.text


async def test_the_status_refusal_does_not_log_the_address(client, monkeypatch, caplog):
    person = await new_person(client, profile=None)
    await client.post("/api/settings/api-keys", headers=person.headers, json={"provider": "gemini", "api_key": KEY})
    provider_answers(monkeypatch, 400)
    with caplog.at_level("DEBUG"):
        response = await client.get("/api/settings/models/gemini", headers=person.headers)
    assert response.status_code == 502
    assert KEY not in response.text and KEY not in caplog.text
    assert "Gemini" in caplog.text or "gemini" in caplog.text


async def test_gemini_refusing_the_key_with_a_400_says_the_key_was_not_accepted(client, monkeypatch, caplog):
    person = await new_person(client, profile=None)
    await client.post("/api/settings/api-keys", headers=person.headers, json={"provider": "gemini", "api_key": KEY})
    body = {"error": {"code": 400, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT",
                      "details": [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID"}]}}
    provider_answers(monkeypatch, 400, body=body)
    with caplog.at_level("DEBUG"):
        response = await client.get("/api/settings/models/gemini", headers=person.headers)
    assert response.status_code == 502
    assert "did not accept the API key" in response.json()["detail"]
    assert "API key not valid" not in response.text and "API key not valid" not in caplog.text
    assert KEY not in response.text and KEY not in caplog.text


async def test_ollama_answering_with_an_error_is_not_called_unreachable(client, monkeypatch):
    person = await new_person(client, profile=None)
    real_get = httpx.AsyncClient.get

    async def get(self, url, **kwargs):
        if "/api/tags" in str(url):
            return httpx.Response(500, request=httpx.Request("GET", url))
        return await real_get(self, url, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "get", get)
    response = await client.get("/api/settings/models/ollama", headers=person.headers)
    assert response.status_code == 502
    assert response.json()["detail"] == "Ollama could not give its list of models right now. Try again later."


@pytest.mark.parametrize("path", ["general", "targeted"])
async def test_a_resume_with_no_model_is_refused_and_no_row_is_made(client, path):
    person = await new_person(client)
    body = {"theme": "plain", "page_target": 1}
    if path == "targeted":
        from tests.integration.site_stack import new_posting

        body["job_posting_id"] = await new_posting(client, person)
    response = await client.post(f"/api/resumes/{path}", headers=person.headers, json=body)
    assert response.status_code == 400
    assert response.json()["detail"] == "No AI model is set up. Add a key and choose a model in Settings."
    assert (await client.get("/api/resumes", headers=person.headers)).json() == []

    await set_model(client, person)
    # A model is set: the request goes on to be queued (the queue is down here, so the row
    # ends failed in the same answer, but it is made).
    again = await client.post(f"/api/resumes/{path}", headers=person.headers, json=body)
    assert again.status_code == 201, again.text


async def test_the_worker_says_whether_a_targeted_site_was_tailored(client, session_factory, folders, monkeypatch):
    monkeypatch.setattr("app.worker.run_generator", stand_in_build())
    person = await new_person(client)

    # No model: built from the whole profile.
    site = await new_site(client, person, targeted=True)
    assert site["tailored"] is None
    await generate_site_job({"session_factory": session_factory}, site["id"])
    one = (await client.get(f"/api/sites/{site['id']}", headers=person.headers)).json()
    assert one["status"] == "ready" and one["tailored"] is False

    # A model: the profile was tailored.
    await set_model(client, person)
    calls = []

    async def tailor(**kwargs):
        calls.append(kwargs["model"])
        return kwargs["profile_data"]

    monkeypatch.setattr("app.worker.tailor_profile", tailor)
    second = await new_site(client, person, targeted=True)
    await generate_site_job({"session_factory": session_factory}, second["id"])
    listed = {s["id"]: s for s in (await client.get("/api/sites", headers=person.headers)).json()}
    assert calls == ["anthropic/claude-sonnet-5-5"]
    assert listed[second["id"]]["tailored"] is True
    assert listed[site["id"]]["tailored"] is False


async def test_a_portfolio_has_no_tailored_value(client, session_factory, folders, monkeypatch):
    monkeypatch.setattr("app.worker.run_generator", stand_in_build())
    person = await new_person(client)
    site = await new_site(client, person)
    await generate_site_job({"session_factory": session_factory}, site["id"])
    one = (await client.get(f"/api/sites/{site['id']}", headers=person.headers)).json()
    assert one["status"] == "ready" and one["tailored"] is None
