"""The page renderer's process: its limit, its end when the request is cancelled, and what it may say.

A small script stands in for the generator's renderer (`render.mjs`), so that these need no
build of the generator. The real one is tried in tests/integration/test_site_page.py.
Invented people only.
"""

import asyncio
import json
import logging
import os
import time
import uuid
from types import SimpleNamespace

import pytest

from app.config import settings
from app.services import site_view
from app.services.resume_generator import VIEW_POLICY

BEGINNING = site_view._BEGINNING
SECRET = "Ophelia Brandtwhistle's kiln diary"


def stand_in(tmp_path, monkeypatch, body: str):
    """A renderer made of `body` (Node code); it has the whole of stdin as `input`."""
    (tmp_path / "render.mjs").write_text(
        "import { readFileSync } from 'node:fs';\n"
        "const input = readFileSync(0, 'utf8');\n" + body
    )
    monkeypatch.setattr(settings, "site_view_dir", str(tmp_path))


def the_page(tmp_path, monkeypatch):
    stand_in(tmp_path, monkeypatch, f"process.stdout.write({json.dumps(BEGINNING)} + '</head><body>' + input + '</body></html>');")


@pytest.fixture(autouse=True)
def no_transform(monkeypatch):
    """The data for the renderer is the transform's work, tried in its own tests."""
    seen = []

    def transform(**kwargs):
        seen.append(kwargs)
        return {"profile": {"fullName": kwargs["profile_data"]["basics"]["name"]}}

    monkeypatch.setattr(site_view, "transform_profile_for_generator", transform)
    return seen


SITE = SimpleNamespace(id=uuid.uuid4(), theme="onyx", type="portfolio")
CONTENT = {"basics": {"name": "Ophelia Brandtwhistle"}}


async def draw(**changes):
    args = {"content": CONTENT, "site": SITE, "job_posting": None, "has_resume": False, "has_photo": False}
    args.update(changes)
    return await site_view.draw(**args)


async def test_the_page_is_what_the_renderer_wrote(tmp_path, monkeypatch, no_transform):
    the_page(tmp_path, monkeypatch)
    page = await draw(has_photo=True, has_resume=True, job_posting={"title": "Potter", "company": "Kilnworks"})
    assert page.startswith(BEGINNING)
    sent = json.loads(page[page.index("<body>") + 6 : page.index("</body>")])
    assert sent["policy"] == VIEW_POLICY
    assert sent["data"] == {"profile": {"fullName": "Ophelia Brandtwhistle"}}
    asked = no_transform[0]
    assert asked["paths"] is True and asked["has_resume"] is True and asked["theme"] == "onyx"
    assert asked["photo"].startswith("data:image/gif;base64,") and asked["job_posting"]["company"] == "Kilnworks"


async def test_no_photo_is_asked_for_when_there_is_none(tmp_path, monkeypatch, no_transform):
    the_page(tmp_path, monkeypatch)
    await draw()
    assert no_transform[0]["photo"] is None


async def test_a_page_that_does_not_begin_with_the_policy_is_refused(tmp_path, monkeypatch):
    stand_in(tmp_path, monkeypatch, "process.stdout.write('<!doctype html><html><head></head></html>');")
    with pytest.raises(site_view.DrawFailed):
        await draw()


async def test_an_empty_answer_is_refused(tmp_path, monkeypatch):
    stand_in(tmp_path, monkeypatch, "")
    with pytest.raises(site_view.DrawFailed):
        await draw()


async def test_node_missing_fails_the_draw(tmp_path, monkeypatch):
    the_page(tmp_path, monkeypatch)
    monkeypatch.setenv("PATH", str(tmp_path))
    with pytest.raises(site_view.DrawFailed):
        await draw()


async def test_what_the_renderer_says_when_it_fails_is_not_in_the_error_but_its_line_is_in_the_log(
    tmp_path, monkeypatch, caplog
):
    stand_in(
        tmp_path, monkeypatch,
        f"console.error('TypeError at themes/onyx/hero.tsx:12'); console.error({json.dumps(SECRET)}); process.exit(1);",
    )
    with caplog.at_level(logging.INFO), pytest.raises(site_view.DrawFailed) as failed:
        await draw()
    assert SECRET not in str(failed.value) and SECRET not in caplog.text
    assert str(SITE.id) in caplog.text and "TypeError at themes/onyx/hero.tsx:12" in caplog.text


async def test_a_renderer_past_the_limit_is_killed_and_none_is_left(tmp_path, monkeypatch):
    marker = tmp_path / "pid"
    stand_in(
        tmp_path, monkeypatch,
        f"import {{ writeFileSync }} from 'node:fs'; writeFileSync({json.dumps(str(marker))}, String(process.pid)); setInterval(() => {{}}, 1000);",
    )
    monkeypatch.setattr(site_view, "DRAW_SECONDS", 0.8)
    started = time.monotonic()
    with pytest.raises(site_view.DrawFailed):
        await draw()
    assert time.monotonic() - started < 3
    assert not _alive(int(marker.read_text()))


async def test_a_cancelled_request_leaves_no_process(tmp_path, monkeypatch):
    marker = tmp_path / "pid"
    stand_in(
        tmp_path, monkeypatch,
        f"import {{ writeFileSync }} from 'node:fs'; writeFileSync({json.dumps(str(marker))}, String(process.pid)); setInterval(() => {{}}, 1000);",
    )
    task = asyncio.create_task(draw())
    for _ in range(100):
        await asyncio.sleep(0.05)
        if marker.exists() and marker.read_text():
            break
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not _alive(int(marker.read_text()))


async def test_three_at_once_and_the_wait_counts_in_the_limit(tmp_path, monkeypatch):
    log = tmp_path / "running"
    stand_in(
        tmp_path, monkeypatch,
        "import { appendFileSync } from 'node:fs';"
        f"appendFileSync({json.dumps(str(log))}, 'in ' + Date.now() + '\\n');"
        "await new Promise((r) => setTimeout(r, 600));"
        f"appendFileSync({json.dumps(str(log))}, 'out ' + Date.now() + '\\n');"
        f"process.stdout.write({json.dumps(BEGINNING)} + '</head></html>');",
    )
    await asyncio.gather(*(draw() for _ in range(6)))
    depth = peak = 0
    for line in sorted(log.read_text().splitlines(), key=lambda row: int(row.split()[1])):
        depth += 1 if line.startswith("in") else -1
        peak = max(peak, depth)
    assert peak == site_view.AT_ONCE == 3

    # Six that take longer than the limit together: those that waited run out of time too.
    monkeypatch.setattr(site_view, "DRAW_SECONDS", 1.1)
    results = await asyncio.gather(*(draw() for _ in range(6)), return_exceptions=True)
    assert [type(r) for r in results].count(site_view.DrawFailed) == 3


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # A process that was killed but not yet collected still answers: look at its state.
    try:
        return "Z" not in open(f"/proc/{pid}/stat").read().split(") ")[1][:2]
    except (FileNotFoundError, ProcessLookupError):
        return False

