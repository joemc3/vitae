"""A username that was freed while its old owner's portfolio stays at that address.

The new owner of the name must not get a site inside that portfolio's folder, and the old
owner must still be able to regenerate theirs. Two requests at the same moment end as the
existing site or as the 409, never as a 500. Real API and database. Needs Docker.
"""

import asyncio
import uuid

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.profile import Profile
from app.models.site import Site
from app.models.user import User
from app.services import site_service
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    new_posting,
    new_site,
    session_factory,
)

MESSAGE = "The address /{} already belongs to another portfolio. Choose another username in Settings."


async def set_username(session_factory, person, username):
    """As the database can come to say it: without the checks of the Settings page."""
    async with session_factory() as db:
        await db.execute(update(User).where(User.id == person.id).values(username=username))
        await db.commit()
    person.username = username


async def freed_name(client, session_factory):
    """`first` owns a portfolio at its old name; `second` now has that name."""
    first, second = await new_person(client), await new_person(client)
    old = first.username
    site = await new_site(client, first)
    await set_username(session_factory, first, f"{old}-new")
    await set_username(session_factory, second, old)
    return first, second, old, site


async def test_a_portfolio_is_refused_at_an_address_that_is_another_portfolio(client, folders, session_factory):
    first, second, old, _ = await freed_name(client, session_factory)

    answer = await client.post("/api/sites/portfolio", headers=second.headers, json={"theme": "minimal"})
    assert (answer.status_code, answer.json()["detail"]) == (409, MESSAGE.format(old))
    async with session_factory() as db:
        assert (await db.execute(select(func.count()).select_from(Site).where(Site.user_id == second.id))).scalar() == 0


async def test_a_targeted_site_is_refused_inside_another_portfolios_folder(client, folders, session_factory):
    first, second, old, _ = await freed_name(client, session_factory)
    posting = await new_posting(client, second)

    answer = await client.post(
        "/api/sites/targeted", headers=second.headers, json={"job_posting_id": posting, "theme": "minimal"}
    )
    assert (answer.status_code, answer.json()["detail"]) == (409, MESSAGE.format(old))
    async with session_factory() as db:
        assert (await db.execute(select(func.count()).select_from(Site).where(Site.user_id == second.id))).scalar() == 0


async def test_the_old_owner_still_regenerates_their_portfolio_at_the_old_address(client, folders, session_factory):
    first, second, old, site = await freed_name(client, session_factory)

    again = await client.post("/api/sites/portfolio", headers=first.headers, json={"theme": "jade"})
    assert again.status_code == 201, again.text
    assert (again.json()["id"], again.json()["output_path"]) == (site["id"], old)
    # and their targeted sites go under the name they have now
    targeted = await new_site(client, first, targeted=True)
    assert targeted["output_path"].startswith(f"{first.username}/")


async def test_a_free_name_works_as_before(client, folders):
    person = await new_person(client)
    portfolio = await new_site(client, person)
    targeted = await new_site(client, person, targeted=True)
    assert portfolio["output_path"] == person.username
    assert targeted["output_path"].startswith(f"{person.username}/")
    assert (await new_site(client, person))["id"] == portfolio["id"]  # regenerating is the same site


async def test_no_username_is_still_a_400(client, folders):
    registered = await client.post(
        "/api/auth/register", json={"email": f"n{uuid.uuid4().hex[:6]}@example.com", "password": "SecurePass123!"}
    )
    headers = {"Authorization": f"Bearer {registered.json()['access_token']}"}
    answer = await client.post("/api/sites/portfolio", headers=headers, json={"theme": "minimal"})
    assert (answer.status_code, answer.json()["detail"]) == (400, "Set a username before generating sites.")


# --- At the same moment ------------------------------------------------------------------


async def profile_id(session_factory, person):
    async with session_factory() as db:
        return (await db.execute(select(Profile.id).where(Profile.user_id == person.id))).scalar_one()


def hold_first_commit(monkeypatch, parties: int):
    """Hold each session at its first commit until all `parties` have reached it.

    That is the moment a race happens in: every request has read "no site, no owner" and
    every one goes on to write. Independent of how the service is written.
    """
    barrier = asyncio.Barrier(parties)
    real = AsyncSession.commit

    async def commit(self):
        if not self.info.get("held"):
            self.info["held"] = True
            await barrier.wait()
        return await real(self)

    monkeypatch.setattr(AsyncSession, "commit", commit)


async def outcome(call):
    try:
        return await call()
    except Exception as error:  # what the caller would turn into an answer
        return error


async def test_two_requests_of_one_person_at_once_make_one_portfolio(client, folders, session_factory, monkeypatch):
    person = await new_person(client)
    pid = await profile_id(session_factory, person)
    hold_first_commit(monkeypatch, 2)

    async def request():
        async with session_factory() as db:
            return await site_service.create_portfolio_site(db, person.id, pid, person.username, "minimal")

    results = await asyncio.gather(outcome(request), outcome(request))
    assert [type(r).__name__ for r in results] == ["Site", "Site"], results
    assert results[0].id == results[1].id
    async with session_factory() as db:
        assert len((await db.execute(select(Site).where(Site.user_id == person.id))).scalars().all()) == 1


async def test_two_requests_for_one_address_at_once_end_as_a_site_and_a_409(client, folders, session_factory, monkeypatch):
    first, second = await new_person(client), await new_person(client)
    pids = {p.id: await profile_id(session_factory, p) for p in (first, second)}
    hold_first_commit(monkeypatch, 2)

    def request(person):
        async def call():
            async with session_factory() as db:
                return await site_service.create_portfolio_site(db, person.id, pids[person.id], "shared-name", "minimal")

        return outcome(call)

    results = await asyncio.gather(request(first), request(second))
    assert sorted(type(r).__name__ for r in results) == ["AddressTaken", "Site"], results
    [loser] = [r for r in results if not isinstance(r, Site)]
    assert str(loser) == MESSAGE.format("shared-name")


async def test_the_api_answers_two_requests_at_once_without_a_500(client, folders, session_factory):
    person = await new_person(client)
    answers = await asyncio.gather(
        *(client.post("/api/sites/portfolio", headers=person.headers, json={"theme": "minimal"}) for _ in range(4))
    )
    assert {a.status_code for a in answers} == {201}
    assert len({a.json()["id"] for a in answers}) == 1
