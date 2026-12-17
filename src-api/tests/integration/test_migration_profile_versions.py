"""Migration 012 (profile_versions) up and down on a database that has people and profiles
in it: every existing table's rows and columns are the same before, between and after, and
the new table exists only between. Needs Docker. Invented data only.
"""

import asyncio
import json
import uuid
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from testcontainers.postgres import PostgresContainer

from app.config import settings

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def database(monkeypatch):
    with PostgresContainer("postgres:16-alpine") as postgres:
        url = postgres.get_connection_url().replace("psycopg2", "asyncpg")
        monkeypatch.setattr(settings, "database_url", url)
        yield url


def alembic(action: str, revision: str) -> None:
    # No ini file: it would reconfigure the logging of every test that runs after this one.
    config = Config()
    config.set_main_option("script_location", str(ROOT / "migrations"))
    getattr(command, action)(config, revision)


def query(url: str, work):
    async def run():
        engine = create_async_engine(url)
        try:
            async with engine.begin() as connection:
                return await work(connection)
        finally:
            await engine.dispose()

    return asyncio.run(run())


async def everything(connection) -> dict:
    """Every table but the new one and alembic's own: its columns and all its rows."""
    tables = (
        await connection.execute(
            text(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' "
                "AND table_name NOT IN ('alembic_version', 'profile_versions') ORDER BY 1"
            )
        )
    ).scalars().all()
    found = {}
    for table in tables:
        columns = (
            await connection.execute(
                text(
                    "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns "
                    "WHERE table_schema = 'public' AND table_name = :t ORDER BY column_name"
                ),
                {"t": table},
            )
        ).all()
        rows = (await connection.execute(text(f'SELECT t::text FROM "{table}" t ORDER BY 1'))).scalars().all()  # noqa: S608
        found[table] = ([tuple(c) for c in columns], list(rows))
    return found


async def exists(connection) -> tuple[bool, bool]:
    table = (await connection.execute(text("SELECT to_regclass('public.profile_versions')"))).scalar()
    index = (
        await connection.execute(text("SELECT to_regclass('public.ix_profile_versions_user_id_created_at')"))
    ).scalar()
    return table is not None, index is not None


async def add_people(connection) -> None:
    for number in range(2):
        user = uuid.uuid4()
        await connection.execute(
            text("INSERT INTO users (id, email, password_hash) VALUES (:id, :e, 'x')"),
            {"id": user, "e": f"mig{number}@example.com"},
        )
        await connection.execute(
            text("INSERT INTO profiles (id, user_id, data) VALUES (:id, :u, CAST(:d AS jsonb))"),
            {"id": uuid.uuid4(), "u": user, "d": json.dumps({"basics": {"name": f"Jane {number}"}})},
        )


async def add_sites(connection) -> None:
    """A portfolio and a targeted site for the first person (invented)."""
    user, profile = (
        await connection.execute(text("SELECT user_id, id FROM profiles ORDER BY created_at LIMIT 1"))
    ).one()
    for kind, slug in (("portfolio", "jane-example"), ("targeted", "jane-example/abc123")):
        await connection.execute(
            text(
                "INSERT INTO sites (id, user_id, profile_id, slug, type, theme, status, output_path) "
                "VALUES (:id, :u, :p, :slug, :type, 'plain', 'ready', :out)"
            ),
            {"id": uuid.uuid4(), "u": user, "p": profile, "slug": slug, "type": kind, "out": f"sites/{slug}"},
        )


def test_up_and_down_with_people_and_profiles_in_the_database(database):
    alembic("upgrade", "011")
    query(database, add_people)
    before = query(database, everything)
    assert before["profiles"][1] and before["users"][1]
    assert query(database, exists) == (False, False)

    alembic("upgrade", "012")
    assert query(database, exists) == (True, True)
    assert query(database, everything) == before
    columns = query(
        database,
        lambda c: _scalars(c, "SELECT column_name FROM information_schema.columns WHERE table_name = 'profile_versions' ORDER BY 1"),
    )
    assert columns == ["created_at", "data", "id", "reason", "user_id"]
    assert query(database, lambda c: _scalars(c, "SELECT version_num FROM alembic_version")) == ["012"]

    alembic("downgrade", "011")
    assert query(database, exists) == (False, False)
    assert query(database, everything) == before
    assert query(database, lambda c: _scalars(c, "SELECT version_num FROM alembic_version")) == ["011"]

    alembic("upgrade", "012")  # and up again (013 adds a column to sites: its own test)
    assert query(database, exists) == (True, True)
    assert query(database, everything) == before


def test_013_adds_and_drops_sites_tailored_and_keeps_every_site(database):
    alembic("upgrade", "012")
    query(database, add_people)
    query(database, add_sites)
    before = query(database, everything)
    assert before["sites"][1] and len(before["sites"][1]) == 2
    assert not query(database, lambda c: _scalars(c, TAILORED))

    alembic("upgrade", "013")
    assert query(database, lambda c: _scalars(c, TAILORED)) == ["tailored"]
    nullable = query(
        database,
        lambda c: _scalars(c, "SELECT is_nullable || ':' || coalesce(column_default, 'none') FROM information_schema.columns WHERE table_name = 'sites' AND column_name = 'tailored'"),
    )
    assert nullable == ["YES:none"]
    assert query(database, lambda c: _scalars(c, "SELECT tailored IS NULL FROM sites")) == [True, True]

    alembic("downgrade", "012")
    assert not query(database, lambda c: _scalars(c, TAILORED))
    assert query(database, everything) == before


TAILORED = "SELECT column_name FROM information_schema.columns WHERE table_name = 'sites' AND column_name = 'tailored'"


async def _scalars(connection, sql: str) -> list:
    return list((await connection.execute(text(sql))).scalars().all())
