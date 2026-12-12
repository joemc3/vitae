"""Run inside the started API container by check_image.sh, with no network.

1. The worker takes a job: a parse job for a document that does not exist.
2. Current models get their full output limit: each model the image's table adds to
   the package's own is asked, as the app asks it, of a stub on this machine, and the
   limit sent must be the one the table gave when the image was built.
3. The test packages are still not installed, after the `uv run` calls above.
"""

import asyncio
import json
import threading
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from importlib.resources import files
from importlib.util import find_spec
from pathlib import Path

import litellm
from arq import create_pool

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
    wrong = []
    for name, limit in limits.items():
        if not limit:
            continue
        await litellm.acompletion(
            model=litellm_model("anthropic", name),
            messages=[{"role": "user", "content": "hi"}],
            api_key="not-a-key",
            api_base="http://127.0.0.1:8999",
        )
        if sent[-1].get("max_tokens") != limit:
            wrong.append(f"{name}: sent {sent[-1].get('max_tokens')}, table says {limit}")
    server.shutdown()
    assert not wrong, "output limit not the table's: " + "; ".join(wrong)
    print(f"ok: full output limit sent for {len(sent)} current models (table taken {record['taken_at']})")


async def main() -> None:
    await worker_takes_a_job()
    await current_models_get_their_full_limit()
    present = [p for p in ("pytest", "testcontainers") if find_spec(p)]
    assert not present, f"test packages in the production image: {present}"
    print("ok: no test packages in the image")


asyncio.run(main())
