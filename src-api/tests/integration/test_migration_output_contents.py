"""Migration 014 (resume and site contents, output_versions) up, down and up again on a
database that has people, profiles, sites and resumes in it. The rows of the tables it
alters are the same before, between and after apart from the new columns, and the
older image's inserts (which name none of them) still work. Needs Docker. Invented data only.
"""

import json
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.integration.test_migration_profile_versions import (  # noqa: F401  (database is a fixture)
    _scalars,
    add_people,
    add_sites,
    alembic,
    database,
    query,
)

NEW_COLUMNS = {
    "resumes": ["revision", "pdf_revision", "content_saved_at", "render_asked_at", "render_error"],
    "sites": ["content", "revision", "content_saved_at", "build_from"],
}


async def rows(connection) -> dict:
    """Every table's rows but the new one's, the new columns taken out."""
    tables = await _scalars(
        connection,
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' "
        "AND table_name NOT IN ('alembic_version', 'output_versions') ORDER BY 1",
    )
    found = {}
    for table in tables:
        dropped = NEW_COLUMNS.get(table, [])
        found[table] = (
            await connection.execute(
                text(f'SELECT (to_jsonb(t) - CAST(:cols AS text[]))::text FROM "{table}" t ORDER BY 1'),  # noqa: S608
                {"cols": dropped},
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


async def add_resumes(connection) -> None:
    user, profile = (
        await connection.execute(text("SELECT user_id, id FROM profiles ORDER BY created_at LIMIT 1"))
    ).one()
    for status, content in (("ready", {"summary": "A summary."}), ("failed", None)):
        await connection.execute(
            text(
                "INSERT INTO resumes (id, user_id, profile_id, theme, status, tailored_content) "
                "VALUES (:id, :u, :p, 'plain', :s, CAST(:c AS json))"
            ),
            {"id": uuid.uuid4(), "u": user, "p": profile, "s": status, "c": json.dumps(content) if content else None},
        )


def present(url: str) -> bool:
    return query(url, lambda c: _scalars(c, "SELECT to_regclass('public.output_versions')"))[0] is not None


def test_up_down_and_up_again_with_rows_present(database):
    alembic("upgrade", "013")
    query(database, add_people)
    query(database, add_sites)
    query(database, add_resumes)
    before = query(database, rows)
    assert len(before["sites"]) == 2 and len(before["resumes"]) == 2
    resume_columns, site_columns = query(database, lambda c: columns_of(c, "resumes")), query(database, lambda c: columns_of(c, "sites"))
    assert not present(database)

    alembic("upgrade", "014")
    assert present(database)
    assert query(database, rows) == before  # no row was rewritten
    assert query(database, lambda c: _scalars(c, "SELECT version_num FROM alembic_version")) == ["014"]
    # what the rows that were there say now: nothing saved, revision 0, built from the profile
    assert query(database, lambda c: _scalars(c, "SELECT revision::text || pdf_revision::text || coalesce(render_error, 'n') FROM resumes")) == ["00n", "00n"]
    assert query(
        database, lambda c: _scalars(c, "SELECT revision::text || build_from || (content IS NULL)::text || (content_saved_at IS NULL)::text FROM sites")
    ) == ["0profiletruetrue"] * 2
    assert query(
        database,
        lambda c: _scalars(
            c,
            "SELECT indexname FROM pg_indexes WHERE tablename = 'output_versions' AND indexname LIKE 'ix_%' ORDER BY 1",
        ),
    ) == ["ix_output_versions_resume_id_created_at", "ix_output_versions_site_id_created_at"]

    alembic("downgrade", "013")
    assert not present(database)
    assert query(database, rows) == before
    assert query(database, lambda c: columns_of(c, "resumes")) == resume_columns
    assert query(database, lambda c: columns_of(c, "sites")) == site_columns
    assert query(database, lambda c: _scalars(c, "SELECT version_num FROM alembic_version")) == ["013"]

    alembic("upgrade", "014")
    assert present(database)
    assert query(database, rows) == before


def test_an_insert_that_names_none_of_the_new_columns_works_as_the_older_image_makes_it(database):
    alembic("upgrade", "014")
    query(database, add_people)

    async def old_inserts(connection):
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
        return (
            await _scalars(connection, "SELECT revision::text || pdf_revision::text FROM resumes"),
            await _scalars(connection, "SELECT revision::text || build_from FROM sites"),
        )

    assert query(database, old_inserts) == (["00"], ["0profile"])


async def owner_ids(connection) -> tuple:
    user = (await connection.execute(text("SELECT id FROM users LIMIT 1"))).scalar_one()
    resume = (await connection.execute(text("SELECT id FROM resumes LIMIT 1"))).scalar_one()
    site = (await connection.execute(text("SELECT id FROM sites WHERE type = 'portfolio'"))).scalar_one()
    return user, resume, site


def add_version(user, resume, site):
    async def insert(connection):
        await connection.execute(
            text(
                "INSERT INTO output_versions (id, user_id, resume_id, site_id, content, revision, reason) "
                "VALUES (:id, :u, :r, :s, CAST('{}' AS jsonb), 1, 'edit')"
            ),
            {"id": uuid.uuid4(), "u": user, "r": resume, "s": site},
        )

    return insert


def test_a_version_has_exactly_one_owner(database):
    alembic("upgrade", "014")
    query(database, add_people)
    query(database, add_sites)
    query(database, add_resumes)
    user, resume, site = query(database, owner_ids)

    query(database, add_version(user, resume, None))
    query(database, add_version(user, None, site))
    for both_or_none in ((resume, site), (None, None)):
        with pytest.raises(IntegrityError, match="ck_output_versions_one_owner"):
            query(database, add_version(user, *both_or_none))
    assert query(database, lambda c: _scalars(c, "SELECT count(*) FROM output_versions")) == [2]


def test_deleting_a_resume_or_a_site_or_a_person_deletes_its_versions(database):
    alembic("upgrade", "014")
    query(database, add_people)
    query(database, add_sites)
    query(database, add_resumes)
    user, resume, site = query(database, owner_ids)
    count = lambda c: _scalars(c, "SELECT count(*) FROM output_versions")  # noqa: E731

    for _ in range(2):
        query(database, add_version(user, resume, None))
        query(database, add_version(user, None, site))
    assert query(database, count) == [4]

    async def delete(connection, table, row):
        await connection.execute(text(f"DELETE FROM {table} WHERE id = :id"), {"id": row})  # noqa: S608

    query(database, lambda c: delete(c, "resumes", resume))
    assert query(database, count) == [2]
    query(database, lambda c: delete(c, "sites", site))
    assert query(database, count) == [0]

    other = query(database, lambda c: _scalars(c, "SELECT id FROM resumes LIMIT 1"))[0]
    query(database, add_version(user, other, None))
    query(database, lambda c: delete(c, "users", user))
    assert query(database, count) == [0]
