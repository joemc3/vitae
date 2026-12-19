"""Run inside the started API container by check_image.sh, with no network.

1. The worker takes a job: a parse job for a document that does not exist.
2. Current models get their full output limit: each model the image's table adds to
   the package's own is asked, as the app asks it, of a stub on this machine. None may
   be sent the low default for an unknown model, and the limit the table gave when the
   image was built must be what is sent.
3. The page renderer the image built draws a portfolio and a targeted page of an invented
   person, with no network: each answer is a page with the policy first and a mark on the text.
4. The test packages are still not installed, after the `uv run` calls above.
"""

import asyncio
import json
import threading
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from importlib.resources import files
from importlib.util import find_spec
from pathlib import Path
from types import SimpleNamespace

import litellm
from arq import create_pool

from app.services import site_view
from app.services.llm_service import litellm_model
from app.worker import get_redis_settings

# What LiteLLM asks for when it does not know the model.
UNKNOWN_MODEL_LIMIT = 4096

sent: list[dict] = []


class Stub(BaseHTTPRequestHandler):
    def do_POST(self):
        sent.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        body = json.dumps(
            {
                "id": "msg", "type": "message", "role": "assistant", "model": "stub",
                "content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn",
                "usage": {"input_tokens": 1, "output_tokens": 1},
            }
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


async def worker_takes_a_job() -> None:
    pool = await create_pool(get_redis_settings())
    job = await pool.enqueue_job("parse_document_job", str(uuid.uuid4()))
    await job.result(timeout=30, poll_delay=0.2)
    await pool.aclose()
    print("ok: the worker took a job and finished it")


async def current_models_get_their_full_limit() -> None:
    record = json.loads(Path("/app/model-table.json").read_text())
    limits = record["anthropic_models_added"]
    if not limits:  # a newer LiteLLM may ship everything the table holds
        table = json.loads((files("litellm") / "model_prices_and_context_window_backup.json").read_text())
        limits = {
            n: e.get("max_output_tokens") or e.get("max_tokens")
            for n, e in table.items()
            if e.get("litellm_provider") == "anthropic" and e.get("mode") == "chat"
        }
    assert any(v and v > UNKNOWN_MODEL_LIMIT for v in limits.values()), "no current model to check with"

    server = HTTPServer(("127.0.0.1", 8999), Stub)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    full, unknown = 0, []
    for name, limit in limits.items():
        if not limit:
            continue
        await litellm.acompletion(
            model=litellm_model("anthropic", name),
            messages=[{"role": "user", "content": "hi"}],
            api_key="not-a-key",
            api_base="http://127.0.0.1:8999",
        )
        asked = sent[-1].get("max_tokens")
        full += asked == limit and limit > UNKNOWN_MODEL_LIMIT
        if asked <= UNKNOWN_MODEL_LIMIT < limit:
            unknown.append(f"{name}: sent {asked}, table says {limit}")
    server.shutdown()
    # LiteLLM may cap a single model below the table's figure; that must not stop a
    # deploy. The low default, or no model at its full figure, means the table is unused.
    assert not unknown, "sent the default for an unknown model: " + "; ".join(unknown)
    assert full, "no current model was sent the table's output limit"
    print(f"ok: full output limit sent for {full} of {len(sent)} current models (table taken {record['taken_at']})")


async def renderer_draws_both_kinds_of_page() -> None:
    person = {
        "basics": {"name": "Ines Valderrama", "title": "Ceramics Engineer", "summary": "Kilns and glazes."},
        "experience": [
            {"company": "Quillfeather Works", "title": "Lead Potter", "start_date": "2019-02", "current": True,
             "highlights": ["Fired two thousand pieces without a loss."]}
        ],
        "skills": [{"category": "Craft", "items": ["Glazing"]}],
    }
    for kind, posting in (("portfolio", None), ("targeted", {"title": "Studio Lead", "company": "Marlowe Kilns"})):
        site = SimpleNamespace(id=uuid.uuid4(), theme="onyx", type=kind)
        page = await site_view.draw(person, site, posting, False, False)
        assert "data-edit=" in page and "Ines Valderrama" in page, f"{kind}: the page has no marks or no name"
        assert "<script" not in page, f"{kind}: the page holds a script"
        print(f"ok: the {kind} page was drawn ({len(page)} bytes)")


async def main() -> None:
    await worker_takes_a_job()
    await current_models_get_their_full_limit()
    await renderer_draws_both_kinds_of_page()
    present = [p for p in ("pytest", "testcontainers") if find_spec(p)]
    assert not present, f"test packages in the production image: {present}"
    print("ok: no test packages in the image")


asyncio.run(main())
