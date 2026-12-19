"""A small local HTTP server that answers as Anthropic's Messages API does, so that tests
exercise LiteLLM's real reading of answers and errors. LiteLLM is pointed at it with
ANTHROPIC_API_BASE. Invented data only.
"""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def message(text: str | None = "ok", stop_reason: str = "end_turn", stop_details: dict | None = None) -> tuple:
    content = [] if text is None else [{"type": "text", "text": text}]
    return 200, {
        "id": "msg_test",
        "type": "message",
        "role": "assistant",
        "model": "claude-sonnet-5-5",
        "content": content,
        "stop_reason": stop_reason,
        "stop_details": stop_details,
        "usage": {"input_tokens": 3, "output_tokens": 2},
    }


def refusal(text: str | None = None) -> tuple:
    return message(text, "refusal", {"type": "refusal", "category": "general_harms", "explanation": None})


def error(status: int, kind: str, text: str) -> tuple:
    return status, {"type": "error", "error": {"type": kind, "message": text}}


class FakeMessagesApi:
    """Answers each request with the next queued (status, body); the last one repeats.

    `responder`, when set, is called with the request's JSON and gives the (status, body) instead,
    for a test that answers by what is asked.
    """

    def __init__(self):
        self.queue: list[tuple] = []
        self.responder = None
        self.requests: list[dict] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):  # silent
                pass

            def do_POST(self):
                length = int(self.headers.get("content-length", 0))
                outer.requests.append(json.loads(self.rfile.read(length) or b"{}"))
                if outer.responder is not None:
                    status, body = outer.responder(outer.requests[-1])
                else:
                    status, body = outer.queue.pop(0) if len(outer.queue) > 1 else outer.queue[0]
                payload = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_port}"

    def answer(self, *replies: tuple) -> None:
        self.queue = list(replies)
        self.requests.clear()

    def start(self) -> "FakeMessagesApi":
        self.thread.start()
        return self

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()
