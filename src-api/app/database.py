from collections.abc import AsyncGenerator

from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.config import settings



def make_engine(url: str) -> AsyncEngine:
    # pre_ping: a database restart leaves the pool holding dead connections, and
    # without it each one fails a request before it is replaced.
    # hide_parameters: SQLAlchemy puts the bound values in the text of a database error, and
    # uvicorn logs that text at any log level; a profile written when the database fails
    # would then be in the log.
    return create_async_engine(url, echo=(settings.log_level == "debug"), pool_pre_ping=True, hide_parameters=True)


engine = make_engine(settings.database_url)
async_session_factory = async_sessionmaker(engine, expire_on_commit=False)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with async_session_factory() as session:
        yield session
