"""A visitor who comes back after a site was regenerated sees the new site.

A small browser stands in for a real one: it keeps what the server lets it keep and
reuses it without asking. With no word on caching it keeps the copy too, as browsers do,
and that is how an old page, an old photo or a deleted site stayed on screen. The site is
built by the real generator and served by nginx with the production configuration.

Needs Docker and the generator's packages (`npm ci` in src-generator), no network.
"""

import io
import re
import time
from dataclasses import dataclass
from urllib.parse import urljoin

import httpx
import pytest
from PIL import Image

from app.config import settings
from app.worker import generate_site_job
from tests.integration.site_stack import (  # noqa: F401  (fixtures)
    ROOT,
    client,
    db_url,
    fetch_until,
    folders,
    new_person,
    new_site,
    public_sites,
    session_factory,
)

GENERATOR = ROOT / "src-generator"
PHOTO_ADDRESS = re.compile(r"""[^\s"'(]*profile-photo/[\w.]+""")
SCRIPT_ADDRESS = re.compile(r"""[^\s"'(]*/_next/static/[\w/.-]+\.js""")


@dataclass
class Kept:
    response: httpx.Response
    until: float


class Browser:
    """Follows redirects, keeps what Cache-Control allows, and asks for the rest again."""

    def __init__(self, server: httpx.Client):
        self.server = server
        self.kept: dict[str, Kept] = {}

    def get(self, address: str) -> httpx.Response:
        for _ in range(5):
            response = self.get_one(address)
            if not response.is_redirect:
                return response
            address = response.headers["location"]
        raise AssertionError("too many redirects")

    def get_one(self, address: str) -> httpx.Response:
        kept = self.kept.get(address)
        if kept and kept.until > time.monotonic():
            return kept.response
        response = self.server.get(address)
        control = response.headers.get("cache-control")
        if control is None:
            self.kept[address] = Kept(response, float("inf"))
        elif "no-store" not in control and (age := re.search(r"max-age=(\d+)", control)):
            self.kept[address] = Kept(response, time.monotonic() + int(age.group(1)))
        return response


def photo_in(page: httpx.Response, person) -> str:
    """The address of the photo a page shows, as a browser works it out from the page's own."""
    [name] = set(PHOTO_ADDRESS.findall(page.text))
    return urljoin(f"/{person.username}/", name)


def png(color: str) -> bytes:
    data = io.BytesIO()
    Image.new("RGB", (16, 16), color).save(data, "PNG")
    return data.getvalue()


@pytest.fixture
def real_generator(folders, monkeypatch):
    assert (GENERATOR / "node_modules/next").is_dir(), "run `npm ci` in src-generator first"
    monkeypatch.setattr(settings, "generator_script", str(GENERATOR / "generate.js"))
    monkeypatch.setenv(
        "NEXT_FONT_GOOGLE_MOCKED_RESPONSES", str(ROOT / "src-api/tests/fixtures/offline-google-fonts.js")
    )
    monkeypatch.setenv("NEXT_TELEMETRY_DISABLED", "1")


async def test_a_returning_visitor_gets_the_new_page_and_the_new_photo(
    client, session_factory, real_generator, public_sites
):
    person = await new_person(client)
    ctx = {"session_factory": session_factory}

    async def publish(name: str, photo: bytes):
        profile = {"basics": {"name": name, "title": "Engineer"}}
        assert (await client.put("/api/profile", headers=person.headers, json=profile)).status_code == 200
        uploaded = await client.post(
            "/api/profile/photo", headers=person.headers, files={"file": ("me.png", photo, "image/png")}
        )
        assert uploaded.status_code == 200, uploaded.text
        site = await new_site(client, person)
        await generate_site_job(ctx, site["id"])

    first_photo, second_photo = png("navy"), png("orange")
    await publish("Jane Doe", first_photo)

    browser = Browser(public_sites)
    page = browser.get(f"/{person.username}")
    assert "Jane Doe" in page.text
    old_photo = photo_in(page, person)
    assert browser.get(old_photo).content == first_photo

    await publish("Janet Doe", second_photo)

    page = browser.get(f"/{person.username}")
    assert "Janet Doe" in page.text and "Jane Doe" not in page.text
    new_photo = photo_in(page, person)
    assert new_photo != old_photo
    assert browser.get(new_photo).content == second_photo
    # What the old page asked for is gone from the server, not only from the page.
    assert fetch_until(public_sites, old_photo, 404).status_code == 404


async def test_what_a_browser_may_keep_is_said_in_the_headers(client, session_factory, real_generator, public_sites):
    person = await new_person(client)
    await client.post(
        "/api/profile/photo", headers=person.headers, files={"file": ("me.png", png("navy"), "image/png")}
    )
    site = await new_site(client, person)
    await generate_site_job({"session_factory": session_factory}, site["id"])

    def control(address: str, status: int) -> str | None:
        response = public_sites.get(address)
        assert response.status_code == status, address
        return response.headers.get("cache-control")

    page = public_sites.get(f"/{person.username}/")
    photo = photo_in(page, person)
    script = urljoin(f"/{person.username}/", SCRIPT_ADDRESS.findall(page.text)[0])

    # The visitor's own address stays in a redirect, and nothing is kept: not the page, not
    # the redirect, not an error, not the photo (it is named by its content, but is a copy).
    redirect = public_sites.get(f"/{person.username}")
    assert (redirect.status_code, redirect.headers["location"]) == (301, f"/{person.username}/")
    assert redirect.headers["cache-control"] == "no-store"
    assert control(f"/{person.username}/", 200) == "no-store"
    assert control(f"/{person.username}/no-such-page", 404) == "no-store"
    assert control(photo, 200) == "no-store"

    # The generated scripts are named by their content, so a year is safe; a missing one is not kept.
    assert control(script, 200) == "public, max-age=31536000, immutable"
    assert "immutable" not in (control(f"/{person.username}/_next/static/chunks/missing.js", 404) or "")
