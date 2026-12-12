"""Can the API reach its database? The health address asks this."""

import asyncio
import logging

import asyncpg

from app.database import engine

logger = logging.getLogger(__name__)

# The whole attempt: connect and query. It has to stay below the 5 s the container
# health check waits (docker-compose*.yml), so that check reads the answer.
TIMEOUT_SECONDS = 3.0

# Query options of the database URL that SQLAlchemy takes for itself; asyncpg
# refuses them.
_SQLALCHEMY_OPTIONS = ("async_fallback", "prepared_statement_cache_size", "prepared_statement_name_func")

_probe: asyncio.Task[bool] | None = None


async def _select_one() -> None:
    # A connection of its own, not one from the app's pool: a pooled one can be left
    # over from before a database restart, or all of them can be busy, and neither
    # means the database cannot be reached.
    _, params = engine.dialect.create_connect_args(engine.url)
    for option in _SQLALCHEMY_OPTIONS:
        params.pop(option, None)
    connection = await asyncpg.connect(**params)
    try:
        await connection.fetchval("SELECT 1")
    finally:
        # Drops the connection without waiting: a frozen server never answers a goodbye.
        connection.terminate()


async def _attempt() -> bool:
    try:
        await asyncio.wait_for(_select_one(), TIMEOUT_SECONDS)
    except Exception as error:
        # Logged here, once per attempt, however many requests are waiting for it.
        logger.warning("Health check cannot reach the database: %r", error)
        return False
    return True


async def database_reachable() -> bool:
    """True when the database answers a query within TIMEOUT_SECONDS."""
    global _probe
    # The address is public, so requests that overlap share one attempt and cannot
    # use up the database's connections.
    if _probe is None or _probe.done():
        _probe = asyncio.create_task(_attempt())
    # shield: a caller that goes away must not cancel the others' attempt.
    return await asyncio.shield(_probe)
