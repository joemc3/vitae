import logging
import subprocess
from contextlib import asynccontextmanager

from fastapi import FastAPI, Response, status
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.logging_setup import configure_app_logging
from app.routers import auth, config as config_router, documents, job_postings, preview, profile, resumes, settings as settings_router, sites, themes
from app.services.database_health import database_reachable

configure_app_logging()
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Run Alembic migrations on startup
    result = subprocess.run(
        ["uv", "run", "alembic", "upgrade", "head"],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        logger.error(f"Migration failed: {result.stderr}")
    else:
        logger.info("Database migrations applied successfully")

    # Create ARQ Redis pool
    app.state.arq_pool = None
    try:
        from arq import create_pool

        from app.worker import get_redis_settings

        app.state.arq_pool = await create_pool(get_redis_settings())
        logger.info("ARQ pool connected to Redis")
    except Exception as e:
        logger.warning(f"Redis not available — background jobs disabled: {e}")

    yield

    # Cleanup
    if app.state.arq_pool is not None:
        await app.state.arq_pool.close()


app = FastAPI(
    title="Vitae API",
    version="0.2.0",
    lifespan=lifespan,
)

allowed_origins = [settings.admin_url]
if settings.cors_origins:
    allowed_origins.extend(settings.cors_origins.split(","))

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(config_router.router)
app.include_router(documents.router)
app.include_router(profile.router)
app.include_router(settings_router.router)
app.include_router(job_postings.router)
app.include_router(sites.router)
app.include_router(themes.router)
app.include_router(resumes.router)
app.include_router(preview.router)


@app.get("/api/health")
@app.get("/health")
async def health_check(response: Response):
    # 503 is what the deploy's smoke check and the container health check act on.
    if await database_reachable():
        return {"status": "ok", "database": "connected"}
    response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return {"status": "degraded", "database": "disconnected"}
