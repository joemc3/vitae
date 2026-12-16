"""A portfolio is out of date only once it exists and the profile has changed since.

A first site still being made was shown with the caution sign. The real API and worker
job run on a real database; the generator is a stand-in. Needs Docker.
"""

import pytest

from app.worker import generate_site_job
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    new_site,
    session_factory,
    stand_in_build,
)


async def stale_flags(client, person, site_id):
    listed = (await client.get("/api/sites", headers=person.headers)).json()
    one = (await client.get(f"/api/sites/{site_id}", headers=person.headers)).json()
    return [s["stale"] for s in listed if s["id"] == site_id], one["stale"]


async def test_a_portfolio_is_stale_only_after_it_was_made_and_the_profile_changed(
    client, session_factory, folders, monkeypatch
):
    monkeypatch.setattr("app.worker.run_generator", stand_in_build())
    person = await new_person(client)
    site = await new_site(client, person)

    assert await stale_flags(client, person, site["id"]) == ([False], False)

    await generate_site_job({"session_factory": session_factory}, site["id"])
    assert await stale_flags(client, person, site["id"]) == ([False], False)

    changed = await client.patch(
        "/api/profile", headers=person.headers, json={"basics": {"title": "Staff Engineer"}}
    )
    assert changed.status_code == 200
    assert await stale_flags(client, person, site["id"]) == ([True], True)
