"""Starting a profile by hand (POST /api/profile) and the photo's endpoints: a name only,
never over an existing profile, the same sentences as the basics form, a picture that
cannot be read, the photo answer kept out of shared caches. Needs Docker. Invented data only.
"""

import asyncio
import io

import pytest
from PIL import Image
from sqlalchemy import select

from app.models.profile import Profile
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    session_factory,
)


def png(size=(40, 30)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, "navy").save(buf, "PNG")
    return buf.getvalue()


async def test_a_name_starts_a_profile(client):
    person = await new_person(client, None)
    created = await client.post("/api/profile", headers=person.headers, json={"name": "  Jane Example "})
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["data"]["basics"]["name"] == "Jane Example"
    assert body["experience_groups"] == []
    assert body["photo_path"] is None
    assert (await client.get("/api/profile", headers=person.headers)).json()["data"] == body["data"]


async def test_a_profile_is_never_replaced(client, session_factory):
    person = await new_person(client, None)
    other = await new_person(client, None)
    assert (await client.post("/api/profile", headers=person.headers, json={"name": "Jane Example"})).status_code == 201
    await client.put(
        "/api/profile/sections/skills", headers=person.headers,
        json={"base": [], "value": [{"category": "Languages", "items": ["Python"]}]},
    )
    before = (await client.get("/api/profile", headers=person.headers)).json()
    again = await client.post("/api/profile", headers=person.headers, json={"name": "Someone Else"})
    assert again.status_code == 409
    assert again.json()["detail"] == "A profile already exists. Nothing was changed."
    assert (await client.get("/api/profile", headers=person.headers)).json() == before
    # Another person had none and is unaffected.
    assert (await client.get("/api/profile", headers=other.headers)).status_code == 404


async def test_two_starts_at_once_make_one_profile(client, session_factory):
    person = await new_person(client, None)
    answers = await asyncio.gather(
        *[client.post("/api/profile", headers=person.headers, json={"name": f"Jane Example {n}"}) for n in range(3)]
    )
    assert sorted(a.status_code for a in answers) == [201, 409, 409]
    async with session_factory() as db:
        rows = (await db.execute(select(Profile).where(Profile.user_id == person.id))).scalars().all()
    assert len(rows) == 1


@pytest.mark.parametrize("body", [{}, {"name": ""}, {"name": "   "}, {"name": None}, {"name": 5}])
async def test_a_name_that_is_not_one_is_refused_like_the_form_does(client, body):
    person = await new_person(client, None)
    refused = await client.post("/api/profile", headers=person.headers, json=body)
    assert refused.status_code == 422
    # Same shape as the section form: [{loc, msg}].
    assert all(set(p) == {"loc", "msg"} for p in refused.json()["detail"])
    assert (await client.get("/api/profile", headers=person.headers)).status_code == 404


async def test_the_sentence_for_a_blank_name_is_the_basics_rules_own(client):
    person = await new_person(client, None)
    start = await client.post("/api/profile", headers=person.headers, json={"name": " "})
    made = await new_person(client, {"basics": {"name": "Jane Example"}})
    saved = await client.put(
        "/api/profile/sections/basics", headers=made.headers,
        json={"base": {"name": "Jane Example"}, "value": {"name": " "}},
    )
    assert start.status_code == saved.status_code == 422
    assert start.json()["detail"] == saved.json()["detail"]


async def test_it_needs_a_person(client):
    assert (await client.post("/api/profile", json={"name": "Jane Example"})).status_code == 401


async def test_a_truncated_picture_is_422_and_nothing_is_stored(client, folders):
    person = await new_person(client, None)
    await client.post("/api/profile", headers=person.headers, json={"name": "Jane Example"})
    cut = png((400, 400))[:150]
    answer = await client.post(
        "/api/profile/photo", headers=person.headers, files={"file": ("me.png", cut, "image/png")}
    )
    assert answer.status_code == 422, answer.text
    assert "could not be read" in answer.json()["detail"]
    assert (await client.get("/api/profile", headers=person.headers)).json()["photo_path"] is None
    assert list((folders / "uploads").rglob("*.png")) == []


@pytest.mark.parametrize("mode,made_as,sent_as", [("CMYK", "JPEG", "image/png"), ("LA", "PNG", "image/jpeg")])
async def test_a_readable_picture_in_a_mode_its_type_cannot_hold_is_stored(client, mode, made_as, sent_as):
    person = await new_person(client, None)
    await client.post("/api/profile", headers=person.headers, json={"name": "Jane Example"})
    buf = io.BytesIO()
    Image.new(mode, (60, 40)).save(buf, format=made_as)
    answer = await client.post(
        "/api/profile/photo", headers=person.headers, files={"file": ("me.img", buf.getvalue(), sent_as)}
    )
    assert answer.status_code == 200, answer.text
    assert (await client.get("/api/profile", headers=person.headers)).json()["photo_path"]


async def test_the_photo_is_served_no_store_and_only_to_its_person(client):
    person = await new_person(client, None)
    other = await new_person(client, None)
    await client.post("/api/profile", headers=person.headers, json={"name": "Jane Example"})
    await client.post("/api/profile", headers=other.headers, json={"name": "John Example"})
    up = await client.post(
        "/api/profile/photo", headers=person.headers, files={"file": ("me.png", png(), "image/png")}
    )
    assert up.status_code == 200
    mine = await client.get("/api/profile/photo/file", headers=person.headers)
    assert mine.status_code == 200
    assert mine.headers["cache-control"] == "no-store"
    assert (await client.get("/api/profile/photo/file")).status_code == 401
    theirs = await client.get("/api/profile/photo/file", headers=other.headers)
    assert theirs.status_code == 404
