"""The .doc reader runs in a limited child process (document_parser._parse_doc).

These tests run real child processes: the real reader on a real sample, and small
stand-in scripts where the point is how the parent treats a child that hangs, dies,
prints garbage or tries to reach out.
"""

import json
import os
import signal
import subprocess
import sys
import textwrap
import time
from pathlib import Path

import pytest

from app.services import document_parser
from app.services.document_parser import _parse_doc, parse_document
from app.services.word97 import MEMORY_REASON, PASSWORD_REASON, DocReadError

DOC_DIR = Path(__file__).parent.parent / "fixtures" / "doc"
WORD97 = Path(document_parser.__file__).with_name("word97.py")


def _stand_in(tmp_path, body: str) -> str:
    script = tmp_path / "stand_in.py"
    script.write_text(textwrap.dedent(body))
    return str(script)


def _run_isolated(code: str, timeout=30) -> subprocess.CompletedProcess:
    """Run code in a `python -I -B` child that has word97 loaded as module `w`."""
    prelude = textwrap.dedent(f"""
        import importlib.util
        spec = importlib.util.spec_from_file_location("word97", {str(WORD97)!r})
        w = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(w)
    """)
    return subprocess.run(
        [sys.executable, "-I", "-B", "-c", prelude + textwrap.dedent(code)],
        capture_output=True, text=True, timeout=timeout, env={},
    )


class TestRealChild:
    def test_reads_a_sample(self):
        text = _parse_doc(str(DOC_DIR / "resume-lo.doc"))
        assert text.startswith("Marisol Quentin-Ährenfeld")
        assert "日本語: 技術者の履歴書." in text

    def test_parse_document_routes_msword_to_the_child(self):
        text = parse_document(str(DOC_DIR / "resume-textutil.doc"), "application/msword")
        assert "Русский: Привет, инженер." in text

    def test_olefile_is_importable_in_isolated_mode(self):
        # The image runs the API with the venv's python; -I must still see its packages.
        proc = subprocess.run([sys.executable, "-I", "-c", "import olefile"], capture_output=True, env={})
        assert proc.returncode == 0, proc.stderr

    def test_refusal_reason_reaches_the_parent(self):
        with pytest.raises(DocReadError) as e:
            _parse_doc(str(DOC_DIR / "password.doc"))
        assert e.value.reason == PASSWORD_REASON

    def test_child_protocol(self):
        ok = subprocess.run(
            [sys.executable, "-I", "-B", str(WORD97), str(DOC_DIR / "resume-lo.doc"), "30", "512"],
            capture_output=True, env={},
        )
        assert ok.returncode == 0
        assert json.loads(ok.stdout)["text"].startswith("Marisol")
        refused = subprocess.run(
            [sys.executable, "-I", "-B", str(WORD97), str(DOC_DIR / "password.doc"), "30", "512"],
            capture_output=True, env={},
        )
        assert refused.returncode == 2
        assert json.loads(refused.stdout) == {"error": PASSWORD_REASON}

    def test_unexpected_failure_is_reported_as_damaged(self, tmp_path):
        missing = tmp_path / "gone.doc"  # olefile cannot open it: not a DocReadError path
        proc = subprocess.run(
            [sys.executable, "-I", "-B", str(WORD97), str(missing), "30", "512"],
            capture_output=True, env={},
        )
        assert proc.returncode == 2
        assert json.loads(proc.stdout)["error"].startswith("the file is damaged (")


class TestParentHandling:
    def test_a_child_that_hangs_is_stopped(self, tmp_path, monkeypatch):
        monkeypatch.setattr(document_parser, "_WORD97_SCRIPT", _stand_in(tmp_path, "import time\ntime.sleep(60)\n"))
        monkeypatch.setattr(document_parser, "DOC_PARSE_TIMEOUT_SECONDS", 1)
        started = time.monotonic()
        with pytest.raises(DocReadError) as e:
            _parse_doc("ignored.doc")
        assert time.monotonic() - started < 10
        assert e.value.reason == (
            "reading it took longer than 1 seconds, so it was stopped; the file may be damaged"
        )

    def test_limits_are_the_agreed_values(self):
        assert document_parser.DOC_PARSE_TIMEOUT_SECONDS == 30
        assert document_parser.DOC_PARSE_MEMORY_MB == 512

    def test_no_secrets_reach_the_child(self, tmp_path, monkeypatch):
        monkeypatch.setenv("JWT_SECRET", "invented-secret-value")
        monkeypatch.setenv("ANTHROPIC_API_KEY", "invented-key-value")
        script = _stand_in(tmp_path, """
            import json, os, sys
            sys.stdout.write(json.dumps({"text": json.dumps(dict(os.environ))}))
        """)
        monkeypatch.setattr(document_parser, "_WORD97_SCRIPT", script)
        env = json.loads(_parse_doc("ignored.doc"))
        assert "JWT_SECRET" not in env and "ANTHROPIC_API_KEY" not in env
        assert "invented-secret-value" not in json.dumps(env)
        assert env.get("PYTHONIOENCODING") == "utf-8"

    def test_garbage_output_is_damaged(self, tmp_path, monkeypatch):
        monkeypatch.setattr(document_parser, "_WORD97_SCRIPT", _stand_in(tmp_path, "print('Segmentation fault')\n"))
        with pytest.raises(DocReadError, match=r"^the file is damaged \(the reader stopped unexpectedly\)$"):
            _parse_doc("ignored.doc")

    def test_killed_child(self, tmp_path, monkeypatch):
        script = _stand_in(tmp_path, "import os, signal\nos.kill(os.getpid(), signal.SIGKILL)\n")
        monkeypatch.setattr(document_parser, "_WORD97_SCRIPT", script)
        with pytest.raises(DocReadError) as e:
            _parse_doc("ignored.doc")
        assert e.value.reason == MEMORY_REASON

    def test_empty_text(self, tmp_path, monkeypatch):
        script = _stand_in(tmp_path, "import sys\nsys.stdout.write('{\"text\": \" \\\\n \"}')\n")
        monkeypatch.setattr(document_parser, "_WORD97_SCRIPT", script)
        with pytest.raises(DocReadError, match="^no text was found in it$"):
            _parse_doc("ignored.doc")


class TestSandbox:
    def test_audit_hook_refuses_network_processes_and_writes(self, tmp_path):
        target = tmp_path / "written.txt"
        readable = DOC_DIR / "README.md"
        proc = _run_isolated(f"""
            import ctypes, os, socket, subprocess
            w._install_audit_hook()
            attempts = {{
                "socket": lambda: socket.socket(),
                "connect": lambda: socket.create_connection(("127.0.0.1", 9)),
                "subprocess": lambda: subprocess.run(["true"]),
                "system": lambda: os.system("true"),
                "fork": lambda: os.fork(),
                "dlopen": lambda: ctypes.CDLL(None),
                "write": lambda: open({str(target)!r}, "w"),
                "append": lambda: open({str(target)!r}, "ab"),
                "os.open": lambda: os.open({str(target)!r}, os.O_WRONLY | os.O_CREAT),
            }}
            for name, attempt in attempts.items():
                try:
                    attempt()
                    print(name, "ALLOWED")
                except PermissionError as e:
                    print(name, "refused")
            with open({str(readable)!r}, "rb") as f:
                print("read", "ok" if f.read() else "empty")
        """)
        assert proc.returncode == 0, proc.stderr
        lines = dict(line.split(" ", 1) for line in proc.stdout.splitlines())
        assert lines.pop("read") == "ok"
        assert lines == {name: "refused" for name in lines}
        assert set(lines) == {"socket", "connect", "subprocess", "system", "fork", "dlopen", "write", "append", "os.open"}
        assert not target.exists()

    def test_cpu_limit_stops_a_runaway_reader(self):
        started = time.monotonic()
        proc = _run_isolated("""
            w._set_limits(1, 512)
            while True:
                pass
        """)
        assert proc.returncode in (-signal.SIGXCPU, -signal.SIGKILL)
        assert time.monotonic() - started < 15

    def test_parent_reports_the_cpu_limit_as_too_long(self, tmp_path, monkeypatch):
        script = _stand_in(tmp_path, "import os, signal\nos.kill(os.getpid(), signal.SIGXCPU)\n")
        monkeypatch.setattr(document_parser, "_WORD97_SCRIPT", script)
        with pytest.raises(DocReadError, match="took longer than 30 seconds"):
            _parse_doc("ignored.doc")

    def test_file_size_limit_blocks_writes_even_without_the_hook(self, tmp_path):
        target = tmp_path / "big.txt"
        proc = _run_isolated(f"""
            import signal
            signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
            w._set_limits(30, 512)
            try:
                with open({str(target)!r}, "wb") as f:
                    f.write(b"x" * 10)
                print("ALLOWED")
            except OSError:
                print("refused")
        """)
        assert proc.stdout.strip() == "refused", proc.stderr
        assert not target.exists() or target.stat().st_size == 0

    @pytest.mark.skipif(sys.platform == "darwin", reason="macOS refuses RLIMIT_AS")
    def test_memory_limit_ends_in_the_memory_reason(self):
        proc = _run_isolated("""
            w._set_limits(30, 64)
            try:
                hog = bytearray(256 * 1024 * 1024)
                print("ALLOWED")
            except MemoryError:
                print("refused")
        """)
        assert proc.stdout.strip() == "refused", proc.stderr
