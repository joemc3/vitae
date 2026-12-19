"""Migration 015 (the documents a resume or site was made from) up, down and up again on a
database that has people, profiles, sites and resumes in it. The rows are the same before,
between and after apart from the new columns, the older image's inserts (which name none of
them) still work, and an explicit None in the model is SQL NULL. Needs Docker. Invented data only.
"""

import uuid

from sqlalchemy import select, text

from app.models.resume import Resume
from tests.integration.test_migration_output_contents import add_resumes
from tests.integration.test_migration_profile_versions import (  # noqa: F401  (database is a fixture)
    _scalars,
    add_people,
    add_sites,
    alembic,
    database,
    query,
)

COLUMNS = ["documents", "source", "source_read_at", "left_out"]
NEW_COLUMNS = {"resumes": COLUMNS, "sites": COLUMNS}


async def rows(connection) -> dict:
    tables = await _scalars(
        connection,
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' "
        "AND table_name <> 'alembic_version' ORDER BY 1",
    )
    found = {}
    for table in tables:
        found[table] = (
            await connection.execute(
                text(f'SELECT (to_jsonb(t) - CAST(:cols AS text[]))::text FROM "{table}" t ORDER BY 1'),  # noqa: S608
                {"cols": NEW_COLUMNS.get(table, [])},
            )
        ).scalars().all()
    return found


async def columns_of(connection, table: str) -> list:
    return list(
        (
            await connection.execute(
                text(
                    "SELECT column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') "
                    "FROM information_schema.columns WHERE table_schema = 'public' AND table_name = :t ORDER BY 1"
                ),
                {"t": table},
            )
        ).scalars()
    )


def new_columns(table: str):
    return lambda c: _scalars(
        c,
        "SELECT column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') "
        f"FROM information_schema.columns WHERE table_name = '{table}' AND column_name IN ('documents', 'source', 'source_read_at', 'left_out') ORDER BY 1",  # noqa: S608
    )


def test_up_down_and_up_again_with_rows_present(database):
    alembic("upgrade", "014")
    query(database, add_people)
    query(database, add_sites)
    query(database, add_resumes)
    before = query(database, rows)
    assert len(before["sites"]) == 2 and len(before["resumes"]) == 2
    resume_columns, site_columns = query(database, lambda c: columns_of(c, "resumes")), query(database, lambda c: columns_of(c, "sites"))

    alembic("upgrade", "015")
    assert query(database, rows) == before  # no row was rewritten
    assert query(database, lambda c: _scalars(c, "SELECT version_num FROM alembic_version")) == ["015"]
    expected = [
        "documents:jsonb:YES:", "left_out:jsonb:YES:", "source:jsonb:YES:",
        "source_read_at:timestamp with time zone:YES:",
    ]
    for table in ("resumes", "sites"):  # nullable, no default
        assert query(database, new_columns(table)) == expected
    for table in ("resumes", "sites"):
        assert query(database, lambda c: _scalars(c, f"SELECT count(*) FROM {table} WHERE documents IS NOT NULL OR source IS NOT NULL OR source_read_at IS NOT NULL OR left_out IS NOT NULL")) == [0]  # noqa: S608

    alembic("downgrade", "014")
    assert query(database, rows) == before
    assert query(database, lambda c: columns_of(c, "resumes")) == resume_columns
    assert query(database, lambda c: columns_of(c, "sites")) == site_columns
    assert query(database, lambda c: _scalars(c, "SELECT version_num FROM alembic_version")) == ["014"]

    alembic("upgrade", "015")
    assert query(database, rows) == before


def test_the_older_inserts_still_work_and_a_downgrade_keeps_the_rows(database):
    alembic("upgrade", "015")
    query(database, add_people)

    async def inserts(connection):
        user, profile = (await connection.execute(text("SELECT user_id, id FROM profiles LIMIT 1"))).one()
        await connection.execute(
            text("INSERT INTO resumes (id, user_id, profile_id, theme, status) VALUES (:id, :u, :p, 'plain', 'queued')"),
            {"id": uuid.uuid4(), "u": user, "p": profile},
        )
        await connection.execute(
            text(
                "INSERT INTO sites (id, user_id, profile_id, slug, type, theme, status, output_path) "
                "VALUES (:id, :u, :p, 'old-image', 'portfolio', 'plain', 'queued', 'sites/old-image')"
            ),
            {"id": uuid.uuid4(), "u": user, "p": profile},
        )
        await connection.execute(text("UPDATE resumes SET documents = CAST('[{\"id\": \"x\", \"name\": \"cv.pdf\"}]' AS jsonb)"))
        return await _scalars(connection, "SELECT (documents IS NULL)::text || (source IS NULL)::text FROM resumes"), await _scalars(
            connection, "SELECT (documents IS NULL)::text || (left_out IS NULL)::text FROM sites"
        )

    assert query(database, inserts) == (["falsetrue"], ["truetrue"])
    alembic("downgrade", "014")
    assert query(database, lambda c: _scalars(c, "SELECT count(*) FROM resumes")) == [1]


def test_an_explicit_none_is_sql_null_and_not_json_null(database):
    alembic("upgrade", "015")
    query(database, add_people)

    async def write(connection):
        from sqlalchemy.ext.asyncio import AsyncSession

        user, profile = (await connection.execute(text("SELECT user_id, id FROM profiles LIMIT 1"))).one()
        async with AsyncSession(bind=connection) as session:
            session.add(
                Resume(
                    user_id=user, profile_id=profile, theme="plain", status="queued",
                    documents=None, source=None, left_out=None,
                )
            )
            await session.flush()
            row = (await session.execute(select(Resume))).scalar_one()
            row.source = {"skills": []}
            await session.flush()
            row.source = None
            await session.flush()
        return await _scalars(
            connection,
            "SELECT (documents IS NULL)::text || (source IS NULL)::text || (left_out IS NULL)::text || "
            "coalesce(jsonb_typeof(source), 'sql-null') FROM resumes",
        )

    assert query(database, write) == ["truetruetruesql-null"]
