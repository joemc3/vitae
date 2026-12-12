"""The health address with no database behind it. A real one is in tests/integration."""

import asyncio
import socket
import struct
import time
from contextlib import asynccontextmanager

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import create_async_engine

from app.main import app
from app.services import database_health

PATHS = ["/health", "/api/health"]
UNREACHABLE = {"status": "degraded", "database": "disconnected"}


@pytest.fixture
async def client():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


@pytest.fixture
def database_at(monkeypatch):
    def point(port: int):
        url = f"postgresql+asyncpg://vitae:invented@127.0.0.1:{port}/vitae"
        monkeypatch.setattr(database_health, "engine", create_async_engine(url))
        monkeypatch.setattr(database_health, "TIMEOUT_SECONDS", 0.5)

    return point


def _message(kind: bytes, body: bytes) -> bytes:
    return kind + struct.pack("!i", len(body) + 4) + body


@asynccontextmanager
async def silent_server(log_in: bool = False):
    """Accepts connections and says nothing; with log_in, lets the client in and
    then answers no query. Yields (port, list with one entry per connection)."""
    connections = []

    async def handle(reader, writer):
        connections.append(writer)
        if log_in:
            # asyncpg first asks for TLS (8 bytes); say no, then accept the login.
            await reader.readexactly(8)
            writer.write(b"N")
            length = struct.unpack("!i", await reader.readexactly(4))[0]
            await reader.readexactly(length - 4)
            writer.write(
                _message(b"R", struct.pack("!i", 0))
                + _message(b"S", b"server_version\x0016.0\x00")
                + _message(b"S", b"client_encoding\x00UTF8\x00")
                + _message(b"Z", b"I")
            )
        await reader.read()  # until the client hangs up
        writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    async with server:
        yield server.sockets[0].getsockname()[1], connections


@pytest.mark.parametrize("path", PATHS)
async def test_503_when_the_database_refuses_the_connection(client, database_at, path):
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    database_at(port)

    resp = await client.get(path)

    assert resp.status_code == 503
    assert resp.json() == UNREACHABLE


@pytest.mark.parametrize("log_in", [False, True], ids=["on connect", "on the query"])
async def test_503_in_time_when_the_database_stops_answering(client, database_at, log_in):
    async with silent_server(log_in) as (port, connections):
        database_at(port)

        started = time.monotonic()
        resp = await client.get("/api/health")

        # Not before the limit (the server answers nothing, so an earlier 503 would
        # be some other failure) and not long after it.
        assert 0.45 < time.monotonic() - started < 2
        assert resp.status_code == 503
        assert resp.json() == UNREACHABLE
        assert len(connections) == 1


async def test_overlapping_requests_share_one_connection(client, database_at, caplog):
    async with silent_server() as (port, connections):
        database_at(port)

        responses = await asyncio.gather(*(client.get("/api/health") for _ in range(20)))

        assert [r.status_code for r in responses] == [503] * 20
        assert len(connections) == 1
        assert caplog.text.count("cannot reach the database") == 1
