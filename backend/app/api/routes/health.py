"""Health check endpoints for root and /api prefixes."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.session import get_db

root_router = APIRouter(tags=["health"])
api_router = APIRouter(tags=["health"])


@root_router.get("/health")
async def root_health() -> dict[str, str]:
    """Liveness health check expected at GET /health."""
    return {"status": "ok", "version": settings.APP_VERSION}


@api_router.get("/health")
async def api_health(db: AsyncSession = Depends(get_db)) -> dict[str, str]:
    """Readiness health check verifying database connectivity."""
    try:
        await db.execute(text("SELECT 1"))
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database unavailable",
        ) from exc
    return {"status": "ok", "version": settings.APP_VERSION, "db": "connected"}
