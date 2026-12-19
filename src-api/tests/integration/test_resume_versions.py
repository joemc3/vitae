"""A resume's earlier texts: the list, looking at one, putting one back, and the new PDF after it.

The real API and the real worker job run on a real database; the AI is a stand-in, the
resume's HTML and PDF are real (WeasyPrint). Needs Docker. Invented people only.
"""

import asyncio
import copy
import uuid
from datetime import datetime

import pytest
from sqlalchemy import func, select

from app.main import app
from app.models.output_version import OutputVersion
from app.routers.resumes import NOT_PUT_BACK_ELSEWHERE
from app.services import content_rules
from app.services.job_queue import RENDER_NOT_QUEUED
from app.worker import render_resume_job
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    client,
    db_url,
    folders,
    new_person,
    session_factory,
)
from tests.integration.test_resume_content import (  # noqa: F401  (ai is a fixture)
    PROFILE,
    add_row,
    ai,
    content_url,
    row,
    set_status,
)
from tests.integration.test_resume_save import (
    SECOND_PERSON,
    a_resume,
    make_portfolio_folder,
    opened,
    pdf_text,
    put,
    queued_renders,
    versions,
    with_summary,
)


def versions_url(resume_id, version_id=None, put_back=False) -> str:
    url = f"/api/resumes/{resume_id}/versions"
    if version_id is not None:
        url += f"/{version_id}"
    return url + ("/put-back" if put_back else "")


async def listed(client, person, resume_id) -> list[dict]:
    response = await client.get(versions_url(resume_id), headers=person.headers)
    assert response.status_code == 200, response.text
    return response.json()


async def put_back(client, person, resume_id, version_id, revision):
    return await client.post(
        versions_url(resume_id, version_id, put_back=True), headers=person.headers, json={"revision": revision}
    )


async def three_texts(client, person, resume_id) -> dict:
    """Two saves: the resume now holds 'Second.', versions hold the made one and 'First.'."""
    content = (await opened(client, person, resume_id))["content"]
    assert (await put(client, person, resume_id, 1, with_summary(content, "First."))).status_code == 200
    assert (await put(client, person, resume_id, 2, with_summary(content, "Second."))).status_code == 200
    return content


async def insert_version(session_factory, person, resume_id, content, revision=1, reason="edit") -> str:
    async with session_factory() as db:
        found = OutputVersion(
            user_id=person.id, resume_id=uuid.UUID(resume_id), content=content, revision=revision, reason=reason
        )
        db.add(found)
        await db.commit()
        return str(found.id)


# --- the list and looking ---------------------------------------------------------------------------


async def test_the_list_is_newest_first_with_the_reason_and_a_date_and_empty_before_the_first_save(
    client, session_factory, folders, ai
):
    person, resume_id = await a_resume(client, session_factory, ai)
    assert await listed(client, person, resume_id) == []
    content = await three_texts(client, person, resume_id)
    assert (await put(client, person, resume_id, 3, with_summary(content, "Third."), reason="chat")).status_code == 200

    found = await listed(client, person, resume_id)
    assert [v["reason"] for v in found] == ["chat", "edit", "edit"]
    assert all(set(v) == {"id", "reason", "created_at"} for v in found)
    dates = [datetime.fromisoformat(v["created_at"]) for v in found]
    assert dates == sorted(dates, reverse=True)
    stored = await versions(session_factory, resume_id)
    assert [v["id"] for v in found] == [str(v.id) for v in reversed(stored)]


async def test_looking_at_a_version_gives_its_text_in_shape_and_stores_nothing(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    content = await three_texts(client, person, resume_id)
    before = await row(session_factory, resume_id)
    newest, middle = (await listed(client, person, resume_id))[:2]

    look = await client.get(versions_url(resume_id, middle["id"]), headers=person.headers)
    assert look.status_code == 200, look.text
    assert look.json() == {**middle, "content": content}  # the made text, as the first save replaced it
    second = await client.get(versions_url(resume_id, newest["id"]), headers=person.headers)
    assert second.json()["content"]["summary"] == "First."

    # What an old or odd row holds is brought into shape, not handed out as it is.
    raw = {"summary": 5, "bogus": 1, "experience": "x", "skills": [{"items": [None, "Go"]}]}
    odd = await insert_version(session_factory, person, resume_id, raw)
    look = await client.get(versions_url(resume_id, odd), headers=person.headers)
    assert look.json()["content"] == content_rules.normalise("resume", raw)
    assert "bogus" not in look.json()["content"]
    assert await row(session_factory, resume_id) == before


# --- putting one back -------------------------------------------------------------------------------


async def test_a_put_back_makes_the_old_text_current_keeps_the_present_one_and_the_worker_prints_it(
    client, session_factory, folders, ai
):
    person, resume_id = await a_resume(client, session_factory, ai)
    content = await three_texts(client, person, resume_id)
    before = await row(session_factory, resume_id)
    *_, made = await listed(client, person, resume_id)
    assert made["reason"] == "edit"
    app.state.arq_pool.enqueue_job.reset_mock()

    done = await put_back(client, person, resume_id, made["id"], 3)
    assert done.status_code == 200, done.text
    body = done.json()
    assert body["revision"] == 4 and body["pdf_revision"] == before["pdf_revision"]
    assert body["content"] == content
    assert [c.args[1] for c in queued_renders()] == [resume_id]

    after = await row(session_factory, resume_id)
    assert after["tailored_content"] == content and after["revision"] == 4
    assert after["content_saved_at"] > before["content_saved_at"] and after["render_error"] is None
    for untouched in ("generated_at", "stale", "status", "documents", "source", "left_out", "error_message", "created_at"):
        assert after[untouched] == before[untouched], untouched
    kept = await versions(session_factory, resume_id)
    assert [v.reason for v in kept] == ["edit", "edit", "put_back"]
    assert kept[-1].content == before["tailored_content"] and kept[-1].revision == 3
    assert (await listed(client, person, resume_id))[0]["reason"] == "put_back"

    await render_resume_job({"session_factory": session_factory}, resume_id)
    found = await row(session_factory, resume_id)
    assert found["pdf_revision"] == found["revision"] == 4
    text = pdf_text((await client.get(f"/api/resumes/{resume_id}/download", headers=person.headers)).content)
    assert "Builds dependable platforms." in text and "Second." not in text


async def test_a_generals_public_copy_is_replaced_by_the_text_put_back(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    folder = await make_portfolio_folder(client, person, folders)
    await three_texts(client, person, resume_id)
    await render_resume_job({"session_factory": session_factory}, resume_id)
    assert "Second." in pdf_text((folder / "resume.pdf").read_bytes())
    first = (await listed(client, person, resume_id))[0]  # 'First.'
    assert (await client.get(versions_url(resume_id, first["id"]), headers=person.headers)).json()["content"]["summary"] == "First."

    assert (await put_back(client, person, resume_id, first["id"], 3)).status_code == 200
    assert "Second." in pdf_text((folder / "resume.pdf").read_bytes())  # the old PDF stays until the new one is there
    await render_resume_job({"session_factory": session_factory}, resume_id)
    text = pdf_text((folder / "resume.pdf").read_bytes())
    assert "First." in text and "Second." not in text
    assert (await opened(client, person, resume_id))["public"] is True


async def test_the_same_put_back_twice_is_one_version_and_one_revision(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    await three_texts(client, person, resume_id)
    first = (await listed(client, person, resume_id))[0]
    assert (await put_back(client, person, resume_id, first["id"], 3)).status_code == 200
    app.state.arq_pool.enqueue_job.reset_mock()
    stored = await row(session_factory, resume_id)

    for revision in (3, 4, 0, 9):  # whatever the page says: the text already is the version
        again = await put_back(client, person, resume_id, first["id"], revision)
        assert again.status_code == 200 and again.json()["revision"] == 4
    assert len(await versions(session_factory, resume_id)) == 3
    assert (await row(session_factory, resume_id))["content_saved_at"] == stored["content_saved_at"]
    assert len(queued_renders()) == 4  # only because the new PDF is still behind: it is asked for again each time
    await render_resume_job({"session_factory": session_factory}, resume_id)
    app.state.arq_pool.enqueue_job.reset_mock()
    assert (await put_back(client, person, resume_id, first["id"], 4)).status_code == 200
    assert queued_renders() == []  # nothing is behind any more


async def test_a_put_back_at_another_revision_is_a_409_and_writes_nothing(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    await three_texts(client, person, resume_id)
    first = (await listed(client, person, resume_id))[0]
    before = await row(session_factory, resume_id)
    kept = [v.id for v in await versions(session_factory, resume_id)]
    for revision in (2, 0, 4, 99):
        lost = await put_back(client, person, resume_id, first["id"], revision)
        assert (lost.status_code, lost.json()["detail"]) == (409, NOT_PUT_BACK_ELSEWHERE)
    assert await row(session_factory, resume_id) == before
    assert [v.id for v in await versions(session_factory, resume_id)] == kept
    for bad in ({}, {"revision": -1}, {"revision": "x"}):
        response = await client.post(versions_url(resume_id, first["id"], put_back=True), headers=person.headers, json=bad)
        assert response.status_code == 422


async def test_with_no_queue_a_put_back_still_stores_and_says_so_and_the_old_pdf_stays(
    client, session_factory, folders, ai
):
    person, resume_id = await a_resume(client, session_factory, ai)
    await three_texts(client, person, resume_id)
    first = (await listed(client, person, resume_id))[0]
    found = await row(session_factory, resume_id)
    old_pdf = pdf_text(open(found["file_path"], "rb").read())

    app.state.arq_pool.enqueue_job.side_effect = ConnectionError("down")
    done = await put_back(client, person, resume_id, first["id"], 3)
    assert done.status_code == 200, done.text
    assert done.json()["render_error"] == RENDER_NOT_QUEUED and done.json()["content"]["summary"] == "First."
    stored = await row(session_factory, resume_id)
    assert stored["tailored_content"]["summary"] == "First." and stored["revision"] == 4
    assert stored["status"] == "ready" and stored["pdf_revision"] == 1
    assert pdf_text(open(stored["file_path"], "rb").read()) == old_pdf  # the old PDF is there

    app.state.arq_pool.enqueue_job.side_effect = None
    again = await client.post(f"/api/resumes/{resume_id}/render", headers=person.headers)
    assert again.json()["render_error"] is None
    await render_resume_job({"session_factory": session_factory}, resume_id)
    assert (await row(session_factory, resume_id))["pdf_revision"] == 4


async def test_a_version_without_a_name_in_its_basics_can_be_put_back_all_the_same(
    client, session_factory, folders, ai
):
    person, resume_id = await a_resume(client, session_factory, ai)
    nameless = await insert_version(
        session_factory, person, resume_id, {"basics": {"title": "Engineer"}, "summary": "Kept without a name."}
    )
    done = await put_back(client, person, resume_id, nameless, 1)
    assert done.status_code == 200, done.text
    assert done.json()["content"] == {"basics": {"title": "Engineer"}, "summary": "Kept without a name."}
    assert done.json()["revision"] == 2


async def test_a_text_that_is_not_in_shape_is_put_back_brought_into_shape_and_trimmed(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    odd = await insert_version(
        session_factory, person, resume_id,
        {"basics": {"name": "Wren Halloway"}, "summary": "  Padded.  ", "bogus": 1, "skills": [{"items": ["Go", " ", None]}]},
    )
    done = await put_back(client, person, resume_id, odd, 1)
    assert done.status_code == 200
    assert (await row(session_factory, resume_id))["tailored_content"] == {
        "basics": {"name": "Wren Halloway"}, "summary": "Padded.", "skills": [{"items": ["Go"]}],
    }


# --- who may, and what is not there -------------------------------------------------------------------


async def test_another_person_and_another_resume_get_a_404_on_all_three_routes(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    other = await new_person(client, SECOND_PERSON)
    await three_texts(client, person, resume_id)
    mine = (await listed(client, person, resume_id))[0]
    before = await row(session_factory, resume_id)

    # Another resume of the same person: its version under this resume's address.
    content = (await opened(client, person, resume_id))["content"]
    second_id = await add_row(session_factory, person, content, revision=1)
    assert (await put(client, person, second_id, 1, with_summary(content, "Elsewhere."))).status_code == 200
    theirs = (await listed(client, person, second_id))[0]
    assert theirs["id"] != mine["id"]

    wrong = [
        await client.get(versions_url(resume_id), headers=other.headers),
        await client.get(versions_url(resume_id, mine["id"]), headers=other.headers),
        await put_back(client, other, resume_id, mine["id"], 3),
        await client.get(versions_url(resume_id, theirs["id"]), headers=person.headers),
        await put_back(client, person, resume_id, theirs["id"], 3),
        await client.get(versions_url(resume_id, uuid.uuid4()), headers=person.headers),
        await put_back(client, person, resume_id, uuid.uuid4(), 3),
        await client.get(versions_url(uuid.uuid4()), headers=person.headers),
        await put_back(client, person, uuid.uuid4(), mine["id"], 3),
    ]
    for response in wrong:
        assert response.status_code == 404, response.text
    assert [r.json()["detail"] for r in wrong[:3]] == ["Resume not found"] * 3
    assert await row(session_factory, resume_id) == before
    # The other person's own resume of the same id is unreachable too, and their rows are unchanged.
    assert (await client.get(versions_url(resume_id), headers=person.headers)).status_code == 200
    no_token = await client.get(versions_url(resume_id))
    assert no_token.status_code in (401, 403)
    assert (await client.post(versions_url(resume_id, mine["id"], put_back=True), json={"revision": 3})).status_code == no_token.status_code


async def test_while_the_resume_is_being_made_or_has_failed_all_three_answer_like_the_other_calls(
    client, session_factory, folders, ai
):
    person, resume_id = await a_resume(client, session_factory, ai)
    await three_texts(client, person, resume_id)
    first = (await listed(client, person, resume_id))[0]
    before = await row(session_factory, resume_id)
    for state in ("queued", "tailoring", "rendering"):
        await set_status(session_factory, resume_id, state)
        for response in (
            await client.get(versions_url(resume_id), headers=person.headers),
            await client.get(versions_url(resume_id, first["id"]), headers=person.headers),
            await put_back(client, person, resume_id, first["id"], 3),
        ):
            assert (response.status_code, response.json()["detail"]) == (409, "This resume is still being made.")
    await set_status(session_factory, resume_id, "failed")
    for response in (
        await client.get(versions_url(resume_id), headers=person.headers),
        await client.get(versions_url(resume_id, first["id"]), headers=person.headers),
        await put_back(client, person, resume_id, first["id"], 3),
    ):
        assert response.status_code == 404 and "no text" in response.json()["detail"]
    await set_status(session_factory, resume_id, "ready")
    assert await row(session_factory, resume_id) == before


# --- twenty, and two at once -------------------------------------------------------------------------


async def test_twenty_one_saves_keep_twenty_and_a_put_back_of_the_oldest_still_works(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    content = (await opened(client, person, resume_id))["content"]
    for n in range(21):
        assert (await put(client, person, resume_id, 1 + n, with_summary(content, f"Text {n}."))).status_code == 200
    found = await listed(client, person, resume_id)
    assert len(found) == 20
    assert len(await versions(session_factory, resume_id)) == 20

    # Twenty are kept; the oldest is the made text's successor ("Text 0."). Putting it back keeps the
    # present text as the 21st, which pushes the oldest out: its text was read before that.
    oldest = found[-1]
    text = (await client.get(versions_url(resume_id, oldest["id"]), headers=person.headers)).json()["content"]
    assert text["summary"] == "Text 0."
    done = await put_back(client, person, resume_id, oldest["id"], 22)
    assert done.status_code == 200, done.text
    assert done.json()["content"] == text and done.json()["revision"] == 23
    stored = await row(session_factory, resume_id)
    assert stored["tailored_content"] == content_rules.tidied("resume", text)
    after = await listed(client, person, resume_id)
    assert len(after) == 20 and after[0]["reason"] == "put_back"
    assert oldest["id"] not in [v["id"] for v in after]
    kept_present = await client.get(versions_url(resume_id, after[0]["id"]), headers=person.headers)
    assert kept_present.json()["content"]["summary"] == "Text 20."


async def test_a_save_and_a_put_back_at_the_same_moment_one_wins_the_other_is_a_409(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    content = await three_texts(client, person, resume_id)
    first = (await listed(client, person, resume_id))[0]
    before = await row(session_factory, resume_id)

    saved, back = await asyncio.gather(
        put(client, person, resume_id, 3, with_summary(content, "Typed at the same moment.")),
        put_back(client, person, resume_id, first["id"], 3),
    )
    assert sorted([saved.status_code, back.status_code]) == [200, 409]
    stored = await row(session_factory, resume_id)
    assert stored["revision"] == 4
    expected = "First." if back.status_code == 200 else "Typed at the same moment."
    assert stored["tailored_content"]["summary"] == expected
    # No text without its version: what was current at revision 3 is the newest kept.
    kept = await versions(session_factory, resume_id)
    assert len(kept) == 3 and kept[-1].content == before["tailored_content"]
    assert kept[-1].reason == ("put_back" if back.status_code == 200 else "edit")

    # Two put backs of different versions at once: one wins as well.
    oldest = (await listed(client, person, resume_id))[-1]
    one, two = await asyncio.gather(
        put_back(client, person, resume_id, first["id"], 4), put_back(client, person, resume_id, oldest["id"], 4)
    )
    assert sorted([one.status_code, two.status_code]) == [200, 409]
    assert (await row(session_factory, resume_id))["revision"] == 5


# --- older rows, and the resume going ----------------------------------------------------------------


async def test_a_resume_of_revision_zero_is_put_back_with_its_basics_and_grouping(client, session_factory, folders):
    person = await new_person(client, PROFILE)
    old = {"summary": "Old row.", "experience": [{"company": "Northwind Works", "title": "Lead", "bullets": ["Did."]}]}
    resume_id = await add_row(session_factory, person, old, revision=0)
    completed = (await opened(client, person, resume_id))["content"]
    assert (await opened(client, person, resume_id))["revision"] == 0
    assert (await put(client, person, resume_id, 0, with_summary(completed, "New text."))).status_code == 200

    [version] = await listed(client, person, resume_id)
    look = await client.get(versions_url(resume_id, version["id"]), headers=person.headers)
    assert look.json()["content"] == completed  # the row's own text, completed from the profile
    done = await put_back(client, person, resume_id, version["id"], 1)
    assert done.status_code == 200 and done.json()["revision"] == 2
    assert done.json()["content"]["summary"] == "Old row." and done.json()["content"]["basics"]["name"] == "Wren Halloway"
    assert [v["reason"] for v in await listed(client, person, resume_id)] == ["put_back", "edit"]


async def test_the_versions_go_with_the_resume(client, session_factory, folders, ai):
    person, resume_id = await a_resume(client, session_factory, ai)
    await three_texts(client, person, resume_id)
    first = (await listed(client, person, resume_id))[0]

    async def count() -> int:
        async with session_factory() as db:
            return (
                await db.execute(select(func.count()).select_from(OutputVersion).where(OutputVersion.resume_id == uuid.UUID(resume_id)))
            ).scalar_one()

    assert await count() == 2
    assert (await client.delete(f"/api/resumes/{resume_id}", headers=person.headers)).status_code == 204
    assert await count() == 0
    for response in (
        await client.get(versions_url(resume_id), headers=person.headers),
        await client.get(versions_url(resume_id, first["id"]), headers=person.headers),
        await put_back(client, person, resume_id, first["id"], 3),
    ):
        assert response.status_code == 404
