"""The health address against a real PostgreSQL."""

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import create_async_engine
from testcontainers.postgres import PostgresContainer

from app.main import app
from app.services import database_health


@pytest.fixture(scope="module")
def postgres_container():
    with PostgresContainer("postgres:16-alpine") as postgres:
        yield postgres


@pytest.fixture
async def client(postgres_container, monkeypatch):
    url = postgres_container.get_connection_url().replace("psycopg2", "asyncpg")
    monkeypatch.setattr(database_health, "engine", create_async_engine(url))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


@pytest.mark.parametrize("path", ["/health", "/api/health"])
async def test_200_when_the_database_answers(client, path):
    resp = await client.get(path)

    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "database": "connected"}


async def test_503_while_the_database_is_frozen_and_200_after(client, postgres_container):
    container = postgres_container.get_wrapped_container()
    assert (await client.get("/api/health")).status_code == 200

    container.pause()
    try:
        frozen = await client.get("/api/health")
    finally:
        container.unpause()

    assert frozen.status_code == 503
    assert frozen.json() == {"status": "degraded", "database": "disconnected"}
    assert (await client.get("/api/health")).status_code == 200
