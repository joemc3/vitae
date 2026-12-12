from unittest.mock import patch

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app


@pytest.fixture
async def client():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


class TestPublicConfig:
    @pytest.mark.asyncio
    @pytest.mark.parametrize("enabled", [True, False])
    async def test_reports_registration_flag(self, client, enabled):
        with patch("app.routers.config.settings.registration_enabled", enabled):
            resp = await client.get("/api/config")
        assert resp.status_code == 200
        assert resp.json()["registration_enabled"] is enabled

    @pytest.mark.asyncio
    async def test_needs_no_auth(self, client):
        resp = await client.get("/api/config")
        assert resp.status_code == 200

    @pytest.mark.asyncio
    async def test_exposes_only_the_known_fields(self, client):
        """Guards against a secret or other setting being added to the public payload."""
        resp = await client.get("/api/config")
        assert set(resp.json()) == {"registration_enabled", "upload_extensions", "max_upload_size_mb"}

    @pytest.mark.asyncio
    async def test_reports_what_the_upload_accepts(self, client):
        with patch("app.routers.config.settings.max_upload_size_mb", 10):
            resp = await client.get("/api/config")
        body = resp.json()
        assert body["max_upload_size_mb"] == 10
        assert ".txt" in body["upload_extensions"]
        assert ".doc" not in body["upload_extensions"]
