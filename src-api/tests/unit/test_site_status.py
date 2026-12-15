"""The server and the admin app use the same words for a site's state.

They once did not (the server said `generating` and `ready`, the page waited for
`processing` and `completed`), so the page never updated and never showed the link.
"""

import re
from pathlib import Path
from typing import get_args

from app.schemas.sites import SiteStatus

ROOT = Path(__file__).resolve().parents[3]


def test_the_admin_app_has_the_servers_words():
    types = (ROOT / "src-ui/src/types/api.ts").read_text()
    [union] = re.findall(r"export type SiteStatus = ([^;]+);", types)
    assert set(re.findall(r"'(\w+)'", union)) == set(get_args(SiteStatus))


def test_the_server_writes_only_these_words():
    worker = (ROOT / "src-api/app/worker.py").read_text()
    service = (ROOT / "src-api/app/services/site_service.py").read_text()
    written = re.findall(r'\bsite\.status = "(\w+)"', worker)
    written += re.findall(r'\b_finish_site\([^)]*?"(\w+)"', worker)
    written += re.findall(r'\bstatus ?= ?"(\w+)"', service)
    assert set(written) == set(get_args(SiteStatus))
