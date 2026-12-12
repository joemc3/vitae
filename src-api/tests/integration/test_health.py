"""The health address against a real PostgreSQL."""

import asyncio

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from testcontainers.postgres import PostgresContainer

from app.database import make_engine
from app.main import app
from app.services import database_health


@pytest.fixture(scope="module")
def postgres_container():
    with PostgresContainer("postgres:16-alpine") as postgres:
        yield postgres


@pytest.fixture
def url(postgres_container):
    return postgres_container.get_connection_url().replace("psycopg2", "asyncpg")


@pytest.fixture
async def client(url, monkeypatch):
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


async def test_200_with_a_url_option_only_sqlalchemy_knows(client, url, monkeypatch):
    with_option = create_async_engine(f"{url}?prepared_statement_cache_size=0")
    monkeypatch.setattr(database_health, "engine", with_option)

    assert (await client.get("/api/health")).status_code == 200


async def test_the_apps_pool_survives_the_database_dropping_its_connections(url):
    # What a database restart does to idle connections. The health address does not
    # use the pool, so it cannot be what clears them.
    app_engine, other = make_engine(url), create_async_engine(url)
    try:
        async with app_engine.connect() as connection:
            backend = await connection.scalar(text("SELECT pg_backend_pid()"))
        async with other.connect() as connection:
            await connection.execute(text(f"SELECT pg_terminate_backend({backend})"))
        # Let the client hear of it, as it does in the seconds a real restart takes.
        await asyncio.sleep(0.5)

        async with app_engine.connect() as connection:
            assert await connection.scalar(text("SELECT 1")) == 1
    finally:
        await app_engine.dispose()
        await other.dispose()
