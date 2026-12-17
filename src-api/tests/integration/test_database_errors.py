"""A database error does not put the person's data in the log or the error's text.
Real API and database; the engine is the one the app makes (`make_engine`). Needs Docker.
Invented data only.
"""

import copy
import logging

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text as sql_text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.database import get_db, make_engine
from app.main import app
from app.models.profile import Profile
from app.services import profile_service
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    session_factory,
)

MARKER = "zq-marker-text"


async def test_a_failing_database_leaves_the_profile_out_of_the_error_and_the_log(
    client, db_url, folders, session_factory, caplog
):
    person = await new_person(client, {"basics": {"name": "Jane Doe", "summary": f"{MARKER}-stored"}})
    base = (await client.get("/api/profile", headers=person.headers)).json()["data"]
    sections = {"basics": {**base["basics"], "summary": f"{MARKER}-proposed"}}
    async with session_factory() as db:  # a database where the migration could not run
        await db.execute(sql_text("DROP TABLE profile_versions"))
        await db.commit()

    engine = make_engine(db_url)
    try:
        # The error's own text, as uvicorn would log it.
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as db:
            try:
                await profile_service.accept_proposal(db, person.id, base, sections)
            except DBAPIError as e:
                assert MARKER not in str(e) and MARKER not in repr(e)
            else:
                raise AssertionError("the missing table should have failed")

        async def get_db_with_the_apps_engine():
            async with factory() as session:
                yield session

        app.dependency_overrides[get_db] = get_db_with_the_apps_engine
        caplog.set_level(logging.DEBUG)
        async with AsyncClient(
            transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test"
        ) as through_the_app:
            answer = await through_the_app.post(
                "/api/profile/refine/accept", headers=person.headers, json={"base": base, "sections": sections}
            )
        assert answer.status_code == 500
        assert MARKER not in answer.text
        assert MARKER not in caplog.text
    finally:
        await engine.dispose()
    async with session_factory() as db:
        row = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalar_one()
        assert copy.deepcopy(row.data)["basics"]["summary"] == f"{MARKER}-stored"
