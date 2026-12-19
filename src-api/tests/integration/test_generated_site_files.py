"""A generated site loads every file its pages ask for, from the folder it is served in.

The worker's own job builds a portfolio (/<username>/) and a targeted site
(/<username>/<slug>/) with the real generator, nginx serves them with the
configuration production uses, and every file the pages refer to is fetched. A page
that answers 200 proves nothing here: its stylesheets and scripts can still be 404.

Needs Docker and the generator's packages (`npm ci` in src-generator), no network.
"""

import asyncio
import io
import json
import os
import re
import uuid
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx
import pytest
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from testcontainers.core.container import DockerContainer
from testcontainers.core.wait_strategies import HttpWaitStrategy
from testcontainers.postgres import PostgresContainer

from app.config import settings
from app.models import Base
from app.models.job_posting import JobPosting
from app.models.profile import Profile
from app.models.resume import Resume
from app.models.site import Site
from app.models.user import User
from app.services.resume_service import resume_pdf_path
from app.services.site_generator import run_generator
from app.services.site_service import create_portfolio_site
from app.worker import generate_site_job

ROOT = Path(__file__).resolve().parents[3]
GENERATOR = ROOT / "src-generator"
USERNAME = "jane-doe"
SLUG = "-aB3_x9Zq0k"  # the shape secrets.token_urlsafe gives, at its most awkward

# Written by Next.js into its pages and scripts: the address of any of its files.
NEXT_FILE = re.compile(r"""[^\s"'()\\<>,]*/_next/static/[^\s"'()\\<>,?]+\.\w+""")
CSS_URL = re.compile(r"""url\(\s*["']?([^"')]+)["']?\s*\)|@import\s+["']([^"']+)["']""")


class References(HTMLParser):
    """The files a page asks for: stylesheets, preloads, scripts, images, downloads."""

    def __init__(self, html: str):
        super().__init__()
        self.found: set[str] = set()
        self.feed(html)
        self.found.update(NEXT_FILE.findall(html))

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "link" or (tag == "a" and "download" in attributes):
            self.add(attributes.get("href"))
        self.add(attributes.get("src"))
        self.add(attributes.get("poster"))
        for candidate in (attributes.get("srcset") or "").split(","):
            self.add((candidate.split() or [None])[0])
        self.found.update(css_references(attributes.get("style") or ""))

    def add(self, address):
        if address and not address.startswith("data:"):
            self.found.add(address)


def css_references(css: str) -> set[str]:
    return {a or b for a, b in CSS_URL.findall(css) if not (a or b).startswith(("data:", "#"))}


def missing_files(client: httpx.Client, page: str) -> tuple[set[str], dict[str, int]]:
    """Open `page` and fetch everything it needs, and what its stylesheets need in turn.

    Returns the paths asked for, and those that did not answer 200 with their status.
    """
    response = client.get(page)
    if response.is_redirect:
        # nginx names its own port 80 here, not the one Docker published.
        page = urlsplit(response.headers["location"]).path
        response = client.get(page)
    assert response.status_code == 200, f"{page}: {response.status_code}"

    asked: set[str] = set()
    missing: dict[str, int] = {}
    waiting = {urljoin(page, a) for a in References(response.text).found}
    while waiting:
        address = waiting.pop()
        if address in asked:
            continue
        asked.add(address)
        assert not urlsplit(address).netloc, f"{page} loads {address} from another server"
        answer = client.get(address)
        if answer.status_code != 200:
            missing[address] = answer.status_code
        elif address.endswith(".css"):
            waiting |= {urljoin(address, a) for a in css_references(answer.text)}
    return asked, missing


@pytest.fixture(scope="module")
def db_url():
    with PostgresContainer("postgres:16-alpine") as postgres:
        yield postgres.get_connection_url().replace("psycopg2", "asyncpg")


@pytest.fixture
async def session_factory(db_url):
    engine = create_async_engine(db_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


@pytest.fixture
def folders(tmp_path, monkeypatch):
    assert (GENERATOR / "node_modules/next").is_dir(), "run `npm ci` in src-generator first"
    for name in ("uploads", "generation", "output"):
        (tmp_path / name).mkdir()
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path / "uploads"))
    monkeypatch.setattr(settings, "generation_dir", str(tmp_path / "generation"))
    monkeypatch.setattr(settings, "output_dir", str(tmp_path / "output"))
    monkeypatch.setattr(settings, "generator_script", str(GENERATOR / "generate.js"))
    monkeypatch.setenv(
        "NEXT_FONT_GOOGLE_MOCKED_RESPONSES", str(ROOT / "src-api/tests/fixtures/offline-google-fonts.js")
    )
    monkeypatch.setenv("NEXT_TELEMETRY_DISABLED", "1")
    return tmp_path


@pytest.fixture
def public_sites(folders):
    """The public-sites service: stock nginx with the repository's configuration."""
    container = (
        DockerContainer("nginx:alpine")
        .with_volume_mapping(str(folders / "output"), "/data/output", "ro")
        .with_volume_mapping(str(ROOT / "nginx/sites.conf"), "/etc/nginx/conf.d/default.conf", "ro")
        .with_exposed_ports(80)
        .waiting_for(HttpWaitStrategy(80, "/favicon.ico").for_status_code(204))
    )
    with container as nginx:
        base = f"http://{nginx.get_container_host_ip()}:{nginx.get_exposed_port(80)}"
        with httpx.Client(base_url=base, timeout=10) as client:
            yield client


async def add_sites(session_factory, uploads: Path) -> list[uuid.UUID]:
    photo = io.BytesIO()
    Image.new("RGB", (8, 8), "navy").save(photo, "PNG")
    (uploads / "jane.png").write_bytes(photo.getvalue())

    async with session_factory() as db:
        user = User(email="jane@example.com", username=USERNAME, password_hash="x")
        db.add(user)
        await db.flush()
        profile = Profile(
            user_id=user.id,
            photo_path="jane.png",
            data={
                "basics": {"name": "Jane Doe", "title": "Engineer", "email": "jane@example.com"},
                "skills": [{"category": "Languages", "items": ["Python"]}],
                # Printed by the pages though the profile's own rules do not know them.
                "experience": [
                    {"company": "Acme", "title": "Engineer", "start_date": "2020", "location": "Springfield", "highlights": ["Built things."]}
                ],
                "projects": [{"name": "Tidepool", "description": "A queue.", "url": "https://example.com/tidepool"}],
            },
        )
        job = JobPosting(user_id=user.id, title="Engineer", company="Acme", description="Build things")
        db.add_all([profile, job])
        await db.flush()
        # A current general résumé puts the download link on the portfolio.
        resume = Resume(user_id=user.id, profile_id=profile.id, theme="plain", page_target=1, status="ready")
        resume.id = uuid.uuid4()
        resume_pdf = resume_pdf_path(user.id, resume.id, general=True)
        resume_pdf.parent.mkdir(parents=True)
        resume_pdf.write_bytes(b"%PDF-")
        resume.file_path = str(resume_pdf)
        db.add(resume)
        portfolio = Site(
            user_id=user.id, profile_id=profile.id, slug=USERNAME, type="portfolio",
            theme="onyx", output_path=USERNAME,
        )
        targeted = Site(
            user_id=user.id, profile_id=profile.id, job_posting_id=job.id, slug=SLUG, type="targeted",
            theme="coral", output_path=f"{USERNAME}/{SLUG}",
        )
        db.add_all([portfolio, targeted])
        await db.commit()
        return [portfolio.id, targeted.id]


async def test_every_file_a_generated_site_asks_for_is_there(session_factory, folders, public_sites):
    site_ids = await add_sites(session_factory, folders / "uploads")
    # What an earlier version published, and a neighbour that must stay.
    output_root = folders / "output"
    for old in (output_root / USERNAME / "preview/_placeholder", output_root / USERNAME / SLUG / "preview/_placeholder"):
        old.mkdir(parents=True)
        (old / "index.html").write_text("<title>Sample Portfolio</title>")
    neighbour = output_root / USERNAME / "Zz9_-Aa1bCd"
    neighbour.mkdir()
    (neighbour / "index.html").write_text("a targeted site")
    for site_id in site_ids:
        await generate_site_job({"session_factory": session_factory}, str(site_id))

    async with session_factory() as db:
        sites = (await db.execute(select(Site))).scalars().all()
    assert {s.type: (s.status, s.error_message) for s in sites} == {
        "portfolio": ("ready", None),
        "targeted": ("ready", None),
    }

    # The page's title is the person's name; the preview page is not published.
    for site in sites:
        site_folder = output_root / site.output_path
        # What each was built from is stored, and what the pages print of it is on the page.
        assert site.revision == 1 and site.content["experience"][0]["location"] == "Springfield", site.type
        assert site.content["projects"][0]["url"] == "https://example.com/tidepool", site.type
        assert "photo" not in site.content["basics"], site.type
        page = (site_folder / "index.html").read_text()
        assert "https://example.com/tidepool" in page, site.type
        # The targeted pages never show a position's location.
        assert ("Springfield" in page) == (site.type == "portfolio"), site.type
        assert "<title>Jane Doe</title>" in (site_folder / "index.html").read_text(), site.type
        assert not (site_folder / "preview").exists(), site.type
    assert (neighbour / "index.html").read_text() == "a targeted site"
    assert not list(output_root.rglob("_placeholder"))

    # The marks the admin app's view puts on a page never reach a real build: not in a page,
    # not in a script or a data file the page loads.
    marks = (b"data-edit", b"data-item", b"data-add", b"data-company", b"data-with")
    marked = [
        path.relative_to(output_root).as_posix()
        for path in output_root.rglob("*")
        if path.is_file() and any(mark in path.read_bytes() for mark in marks)
    ]
    assert marked == []

    for site in sites:
        # As the Sites page links to it, without a slash at the end.
        folder = f"/{site.output_path}"
        asked, missing = missing_files(public_sites, folder)
        assert missing == {}, site.type

        # The check is worth something only if it saw each kind of file.
        kinds = {path.rsplit(".", 1)[-1] for path in asked}
        assert {"css", "js", "woff2", "png"} <= kinds, site.type
        assert ("pdf" in kinds) == (site.type == "portfolio")

        # What scripts load later, they look for under the address the webpack runtime holds.
        output = folders / "output" / site.output_path
        [runtime] = (output / "_next/static/chunks").glob("webpack-*.js")
        assert re.findall(r'\.p="([^"]*)"', runtime.read_text()) == [f"{folder}/_next/"]

    # Every other page that went public with the sites (Next.js's own 404 page among them).
    for page in (folders / "output").rglob("*.html"):
        _, missing = missing_files(public_sites, "/" + page.relative_to(folders / "output").as_posix())
        assert missing == {}, page


async def test_a_portfolio_regenerated_during_its_generation_ends_ready(session_factory, folders, monkeypatch):
    [site_id, _] = await add_sites(session_factory, folders / "uploads")
    built = []
    started, go_on = asyncio.Event(), asyncio.Event()

    async def build(input_path):
        started.set()
        await go_on.wait()
        built.append(json.loads(Path(input_path).read_text())["portfolio_data"]["theme"]["name"])

    async def status():
        async with session_factory() as db:
            return (await db.get(Site, site_id)).status

    monkeypatch.setattr("app.worker.run_generator", build)
    ctx = {"session_factory": session_factory}

    jobs = [asyncio.create_task(generate_site_job(ctx, str(site_id)))]
    try:
        await asyncio.wait_for(started.wait(), 10)
        assert await status() == "generating"

        async with session_factory() as db:
            site = await db.get(Site, site_id)
            await create_portfolio_site(db, site.user_id, site.profile_id, USERNAME, "coral")
        jobs.append(asyncio.create_task(generate_site_job(ctx, str(site_id))))
        await asyncio.sleep(0.2)
        assert await status() == "queued"

        # The first job ends while the second is still to come: the row must not say it is done.
        go_on.set()
        await jobs[0]
        assert await status() in ("queued", "generating")

        await jobs[1]
        assert built == ["onyx", "coral"]
        assert await status() == "ready"
    finally:
        # A job left over holds a transaction, and dropping the tables would wait for it.
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)


async def test_a_build_out_of_time_is_ended_with_everything_it_started(tmp_path, monkeypatch):
    pid_file = tmp_path / "pid"
    script = tmp_path / "generate.js"
    script.write_text(
        f"require('child_process').execSync('echo $$ > {pid_file}.new; mv {pid_file}.new {pid_file}; exec sleep 60')"
    )
    monkeypatch.setattr(settings, "generator_script", str(script))

    build = asyncio.create_task(run_generator("unused"))
    for _ in range(100):
        if pid_file.exists():
            break
        await asyncio.sleep(0.1)
    child = int(pid_file.read_text())
    build.cancel()
    with pytest.raises(asyncio.CancelledError):
        await build

    for _ in range(50):
        try:
            os.kill(child, 0)
        except ProcessLookupError:
            return
        await asyncio.sleep(0.1)
    pytest.fail("the build's own process is still running")
