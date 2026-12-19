from unittest.mock import patch

import pytest
from testcontainers.postgres import PostgresContainer

# The tests' databases are thrown away, so they live in memory and sync nothing. Setting
# one up and making and dropping all tables for every test is mostly syncing: on a disk
# where that is slow the suite took a quarter of an hour.
_configure = PostgresContainer._configure


def _configure_in_memory(self) -> None:
    _configure(self)
    self.with_command("postgres -c fsync=off -c synchronous_commit=off -c full_page_writes=off")
    self.with_kwargs(tmpfs={"/var/lib/postgresql/data": "rw"})


PostgresContainer._configure = _configure_in_memory


@pytest.fixture(autouse=True)
def enable_registration():
    """Integration tests register users via /api/auth/register — flag must be on."""
    with patch("app.routers.auth.settings.registration_enabled", True):
        yield
