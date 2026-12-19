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
    # The site's part of the worker, not the document's or the resume's.
    site_part = worker[worker.index("async def generate_site_job") : worker.index("RESUME_TOO_LONG")]
    service = (ROOT / "src-api/app/services/site_service.py").read_text()
    router = (ROOT / "src-api/app/routers/sites.py").read_text()
    queue = (ROOT / "src-api/app/services/job_queue.py").read_text()
    written = re.findall(r'\.values\(status="(\w+)"', site_part)
    written += re.findall(r'\b_finish_site\([^)]*?"(\w+)"', site_part)
    written += re.findall(r'\bsite\.status = "(\w+)"', site_part)
    written += re.findall(r'\bstatus ?= ?"(\w+)"', service)
    written += re.findall(r'\.values\(status="(\w+)"', router)
    written += re.findall(r'\.values\(status="(\w+)"', queue)
    assert set(written) == set(get_args(SiteStatus))
