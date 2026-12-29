"""FastAPI application entrypoint for Argus AI backend."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import api_router, health
from app.core.config import settings
from app.db.session import async_session_factory, engine, init_db, seed_default_admin
from app.services import backup_service, project_jobs


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Initialize database tables on startup and dispose engine on shutdown."""
    await init_db()
    await seed_default_admin(async_session_factory)
    backup_service.start_backup_scheduler(async_session_factory)
    monitor = asyncio.create_task(project_jobs.supervise(async_session_factory))
    try:
        yield
    finally:
        backup_service.stop_backup_scheduler()
        monitor.cancel()
        await asyncio.gather(monitor, return_exceptions=True)
        await project_jobs.shutdown(async_session_factory)
        await engine.dispose()


def create_app() -> FastAPI:
    """Build and configure the FastAPI application instance."""
    application = FastAPI(
        title=settings.APP_NAME,
        version=settings.APP_VERSION,
        lifespan=lifespan,
    )

    origins = settings.cors_origin_list
    if origins:
        application.add_middleware(
            CORSMiddleware,
            allow_origins=origins,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    application.include_router(health.root_router)
    application.include_router(api_router)
    return application


app = create_app()
