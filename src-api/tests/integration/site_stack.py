"""What the tests of public files and job endings share: a database, the API, the worker's
folders and, where a test fetches an address, the public-sites nginx with the repository's
configuration. Invented data only.
"""

import json
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from testcontainers.core.container import DockerContainer
from testcontainers.core.wait_strategies import HttpWaitStrategy
from testcontainers.postgres import PostgresContainer

from app.config import settings
from app.database import get_db
from app.main import app
from app.models import Base

ROOT = Path(__file__).resolve().parents[3]

PROFILE = {
    "basics": {"name": "Jane Doe", "title": "Engineer", "summary": "Ten years of work."},
    "skills": [{"category": "Languages", "items": ["Python"]}],
}


@pytest.fixture(scope="module")
def db_url():
    with PostgresContainer("postgres:16-alpine") as postgres:
        yield postgres.get_connection_url().replace("psycopg2", "asyncpg")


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
def folders(tmp_path, monkeypatch):
    for name in ("uploads", "generation", "output"):
        (tmp_path / name).mkdir()
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path / "uploads"))
    monkeypatch.setattr(settings, "generation_dir", str(tmp_path / "generation"))
    monkeypatch.setattr(settings, "output_dir", str(tmp_path / "output"))
    return tmp_path


@pytest.fixture
async def client(session_factory, folders):
    """The real API on the test database; its queue is a stand-in."""

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    app.state.arq_pool = AsyncMock()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    app.dependency_overrides.clear()


@pytest.fixture
def public_sites(folders):
    """The public-sites service: stock nginx with the repository's configuration."""
    container = (
        DockerContainer("nginx:alpine")
        .with_volume_mapping(str(folders / "output"), "/data/output", "ro")
        .with_volume_mapping(str(ROOT / "nginx/sites.conf"), "/etc/nginx/conf.d/default.conf", "ro")
        .with_exposed_ports(80)
        .waiting_for(HttpWaitStrategy(80, "/favicon.ico").for_status_code(204))
    )
    with container as nginx:
        base = f"http://{nginx.get_container_host_ip()}:{nginx.get_exposed_port(80)}"
        with httpx.Client(base_url=base, timeout=10) as visitor:
            yield visitor


def fetch_until(visitor: httpx.Client, address: str, status: int, content: bytes | None = None) -> httpx.Response:
    """The answer for `address`, after waiting up to 3 s for it to be `status` (and `content`).

    Docker Desktop shows a change in a shared folder to the container a moment late: a
    folder removed a millisecond ago can still answer 403 once. Waiting is for that, and
    an answer that never changes still fails the test.
    """
    deadline = time.monotonic() + 3
    while True:
        response = visitor.get(address)
        if (response.status_code == status and content in (None, response.content)) or time.monotonic() > deadline:
            return response
        time.sleep(0.1)


@dataclass
class Person:
    id: uuid.UUID
    username: str
    headers: dict


async def new_person(client: AsyncClient, profile: dict | None = PROFILE) -> Person:
    """Register, choose a username and, unless `profile` is None, save a profile: as the app does."""
    email = f"person-{uuid.uuid4().hex[:8]}@example.com"
    registered = await client.post("/api/auth/register", json={"email": email, "password": "SecurePass123!"})
    headers = {"Authorization": f"Bearer {registered.json()['access_token']}"}
    username = f"user{uuid.uuid4().hex[:8]}"
    assert (await client.put("/api/auth/username", headers=headers, json={"username": username})).status_code == 200
    if profile is not None:
        assert (await client.put("/api/profile", headers=headers, json=profile)).status_code == 200
    me = await client.get("/api/auth/me", headers=headers)
    return Person(uuid.UUID(me.json()["id"]), username, headers)


async def set_model(client: AsyncClient, person: Person) -> None:
    """Save an invented key and choose a model, as Settings does: resumes are refused without one."""
    saved = await client.post(
        "/api/settings/api-keys", headers=person.headers, json={"provider": "anthropic", "api_key": "sk-ant-invented-key-0000"}
    )
    assert saved.status_code == 201, saved.text
    chosen = await client.put(
        "/api/settings/api-keys/anthropic/model", headers=person.headers, json={"model": "claude-sonnet-5-5"}
    )
    assert chosen.status_code == 204, chosen.text


async def new_posting(client: AsyncClient, person: Person) -> str:
    response = await client.post(
        "/api/job-postings",
        headers=person.headers,
        json={"title": "Staff Engineer", "company": "Acme", "description": "Build things."},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def new_site(client: AsyncClient, person: Person, targeted: bool = False) -> dict:
    if targeted:
        body = {"job_posting_id": await new_posting(client, person), "theme": "minimal"}
        response = await client.post("/api/sites/targeted", headers=person.headers, json=body)
    else:
        response = await client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"})
    assert response.status_code == 201, response.text
    return response.json()


def stand_in_build(started=None, gate=None, built=None):
    """A generator that writes a page and one script where the real one would.

    It says when it has started (`started`), waits for `gate`, and only then writes, as a
    slow build does; `built` collects the output folders it wrote.
    """

    async def build(input_path):
        output = Path(json.loads(Path(input_path).read_text())["output_dir"])
        if started is not None:
            started.set()
        if gate is not None:
            await gate.wait()
        (output / "_next/static").mkdir(parents=True, exist_ok=True)
        (output / "index.html").write_text("<html><body>a page</body></html>")
        (output / "_next/static/app.js").write_text("// a script")
        if built is not None:
            built.append(output)

    return build
