"""Opening the admin app after a deploy runs the new app, not a copy the browser kept.

The page names the script of one build. nginx once sent it with no word on caching, so
a browser opened its own copy hours later without asking, and ran the app from before
the deploy. Needs Docker, no network.
"""

from pathlib import Path

import httpx
import pytest
from testcontainers.core.container import DockerContainer
from testcontainers.core.wait_strategies import HttpWaitStrategy

ROOT = Path(__file__).resolve().parents[3]
PAGE = '<script type="module" src="/assets/index-abc123.js"></script>'


@pytest.fixture(scope="module")
def admin_app(tmp_path_factory):
    """Stock nginx with the admin app's configuration, as src-ui/Dockerfile puts it together."""
    html = tmp_path_factory.mktemp("html")
    (html / "index.html").write_text(PAGE)
    (html / "assets").mkdir()
    (html / "assets/index-abc123.js").write_text("// the app")
    html.chmod(0o755)
    container = (
        DockerContainer("nginx:alpine")
        .with_volume_mapping(str(html), "/usr/share/nginx/html", "ro")
        .with_volume_mapping(str(ROOT / "src-ui/nginx.conf"), "/etc/nginx/conf.d/default.conf", "ro")
        # nginx does not start unless the API's name resolves; nothing here calls it.
        .with_kwargs(extra_hosts={"vitae-api": "127.0.0.1"})
        .with_exposed_ports(80)
        .waiting_for(HttpWaitStrategy(80, "/").for_status_code(200))
    )
    with container as nginx:
        base = f"http://{nginx.get_container_host_ip()}:{nginx.get_exposed_port(80)}"
        with httpx.Client(base_url=base, timeout=10) as client:
            yield client


@pytest.mark.parametrize("address", ["/", "/index.html", "/login", "/app", "/app/sites", "/app/job-postings/new"])
def test_the_page_is_never_kept_by_the_browser(admin_app, address):
    answer = admin_app.get(address)
    assert (answer.status_code, answer.text) == (200, PAGE)
    assert answer.headers.get("cache-control") == "no-store"


def test_a_script_may_be_kept(admin_app):
    answer = admin_app.get("/assets/index-abc123.js")
    assert answer.status_code == 200
    assert "no-store" not in answer.headers.get("cache-control", "")


def test_a_script_that_is_gone_is_not_found_and_not_the_page(admin_app):
    answer = admin_app.get("/assets/index-old999.js")
    assert answer.status_code == 404
    assert PAGE not in answer.text
