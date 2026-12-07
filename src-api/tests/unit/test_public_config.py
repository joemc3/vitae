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
        assert resp.json() == {"registration_enabled": enabled}

    @pytest.mark.asyncio
    async def test_needs_no_auth(self, client):
        resp = await client.get("/api/config")
        assert resp.status_code == 200

    @pytest.mark.asyncio
    async def test_exposes_only_the_registration_flag(self, client):
        """Guards against a secret or other setting being added to the public payload."""
        resp = await client.get("/api/config")
        assert set(resp.json()) == {"registration_enabled"}
