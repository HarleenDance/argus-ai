"""Pytest fixtures and test helpers for Argus AI backend tests."""

from __future__ import annotations

import sys
from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any

import httpx
import pytest_asyncio
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

# Ensure backend/ is importable even when pytest is invoked from repo root without -c.
BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app.db.session import build_engine, get_db, init_db  # noqa: E402
from app.main import app  # noqa: E402


@pytest_asyncio.fixture
async def test_engine(tmp_path: Path) -> AsyncGenerator[AsyncEngine, None]:
    """Create an isolated per-test SQLite async engine with initialized schema."""
    db_file = tmp_path / "test_argus.db"
    eng = build_engine(f"sqlite+aiosqlite:///{db_file.as_posix()}")
    await init_db(eng)
    try:
        yield eng
    finally:
        await eng.dispose()


@pytest_asyncio.fixture
async def db_session(test_engine: AsyncEngine) -> AsyncGenerator[AsyncSession, None]:
    """Yield an async session bound to the per-test SQLite engine."""
    session_maker = async_sessionmaker(
        bind=test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
    async with session_maker() as session:
        yield session


@pytest_asyncio.fixture
async def client(test_engine: AsyncEngine) -> AsyncGenerator[httpx.AsyncClient, None]:
    """Create an httpx AsyncClient wired to the FastAPI app with overridden DB dependency."""
    session_maker = async_sessionmaker(
        bind=test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )

    async def _override_get_db() -> AsyncGenerator[AsyncSession, None]:
        async with session_maker() as session:
            yield session

    app.dependency_overrides[get_db] = _override_get_db
    transport = ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()


async def register_user(
    client: httpx.AsyncClient,
    username: str,
    email: str,
    password: str,
    display_name: str | None = None,
) -> httpx.Response:
    """Helper to call POST /api/auth/register."""
    payload: dict[str, Any] = {
        "username": username,
        "email": email,
        "password": password,
    }
    if display_name is not None:
        payload["display_name"] = display_name
    return await client.post("/api/auth/register", json=payload)


def auth_headers(token: str) -> dict[str, str]:
    """Build Authorization Bearer header dict."""
    return {"Authorization": f"Bearer {token}"}
