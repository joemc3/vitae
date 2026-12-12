"""Can the API reach its database? The health address asks this."""

import asyncio
import logging

import asyncpg

from app.database import engine

logger = logging.getLogger(__name__)

# The whole attempt: connect and query. It has to stay below the 5 s the container
# health check waits (docker-compose*.yml), so that check reads the answer.
TIMEOUT_SECONDS = 3.0

_probe: asyncio.Task[None] | None = None


async def _select_one() -> None:
    # A connection of its own, not one from the app's pool: a pooled one can be left
    # over from before a database restart, or all of them can be busy, and neither
    # means the database cannot be reached.
    _, params = engine.dialect.create_connect_args(engine.url)
    connection = await asyncpg.connect(**params)
    try:
        await connection.fetchval("SELECT 1")
    finally:
        # Drops the connection without waiting: a frozen server never answers a goodbye.
        connection.terminate()


async def database_reachable() -> bool:
    """True when the database answers a query within TIMEOUT_SECONDS."""
    global _probe
    # The address is public, so requests that overlap share one attempt and cannot
    # use up the database's connections.
    if _probe is None or _probe.done():
        _probe = asyncio.create_task(asyncio.wait_for(_select_one(), TIMEOUT_SECONDS))
    try:
        # shield: a caller that goes away must not cancel the others' attempt.
        await asyncio.shield(_probe)
    except Exception as error:
        logger.warning("Health check cannot reach the database: %r", error)
        return False
    return True
