"""Tests for health endpoints, JWT/bcrypt auth, atomic admin init, and RBAC view isolation."""

from __future__ import annotations

import asyncio
from datetime import timedelta, timezone
from uuid import uuid4

import httpx
import pytest
from fastapi import APIRouter, Depends
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.schema import CreateIndex, CreateTable

from app.api.deps import ViewScope, resolve_stream_view_scope, resolve_view_scope
from app.core.config import settings
from app.core.security import create_access_token
from app.db.base import Base
from app.main import app
from app.models.review import Review
from tests.conftest import auth_headers, register_user


@pytest.mark.asyncio
async def test_root_health(client: httpx.AsyncClient) -> None:
    resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "version": settings.APP_VERSION}


@pytest.mark.asyncio
async def test_api_health(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "version": settings.APP_VERSION, "db": "connected"}


@pytest.mark.asyncio
async def test_first_user_is_admin_and_second_is_user(client: httpx.AsyncClient) -> None:
    r1 = await register_user(client, "alice", "alice@example.com", "StrongPass123!", "Alice Admin")
    assert r1.status_code == 201
    d1 = r1.json()
    assert d1["token_type"] == "bearer"
    assert d1["access_token"]
    assert d1["user"]["username"] == "alice"
    assert d1["user"]["display_name"] == "Alice Admin"
    assert d1["user"]["role"] == "admin"

    r2 = await register_user(client, "bob", "bob@example.com", "StrongPass123!")
    assert r2.status_code == 201
    d2 = r2.json()
    assert d2["user"]["username"] == "bob"
    assert d2["user"]["display_name"] == "bob"
    assert d2["user"]["role"] == "user"


@pytest.mark.asyncio
async def test_concurrent_registration_assigns_single_admin(client: httpx.AsyncClient) -> None:
    responses = await asyncio.gather(
        *[
            register_user(client, f"user_{idx}", f"user_{idx}@example.com", "Password123!")
            for idx in range(5)
        ]
    )
    assert all(r.status_code == 201 for r in responses)
    roles = [r.json()["user"]["role"] for r in responses]
    assert roles.count("admin") == 1
    assert roles.count("user") == 4


@pytest.mark.asyncio
async def test_duplicate_username_and_email_return_409(client: httpx.AsyncClient) -> None:
    r1 = await register_user(client, "charlie", "Charlie@Example.com", "Password123!")
    assert r1.status_code == 201

    dup_user = await register_user(client, "charlie", "other@example.com", "Password123!")
    assert dup_user.status_code == 409

    dup_email = await register_user(client, "charlie2", "charlie@example.com", "Password123!")
    assert dup_email.status_code == 409


@pytest.mark.asyncio
async def test_login_with_username_email_and_username_or_email(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "diana", "Diana@Example.com", "SecretPass99!")
    assert reg.status_code == 201

    for payload in (
        {"username_or_email": "diana", "password": "SecretPass99!"},
        {"username_or_email": "diana@example.com", "password": "SecretPass99!"},
        {"username": "diana", "password": "SecretPass99!"},
        {"email": "DIANA@EXAMPLE.COM", "password": "SecretPass99!"},
    ):
        resp = await client.post("/api/auth/login", json=payload)
        assert resp.status_code == 200
        body = resp.json()
        assert body["token_type"] == "bearer"
        assert body["user"]["username"] == "diana"

    bad_pw = await client.post(
        "/api/auth/login",
        json={"username_or_email": "diana", "password": "WrongPassword"},
    )
    assert bad_pw.status_code == 401

    unknown = await client.post(
        "/api/auth/login",
        json={"username_or_email": "nobody", "password": "SecretPass99!"},
    )
    assert unknown.status_code == 401


@pytest.mark.asyncio
async def test_long_password_over_72_bytes_bcrypt_safe(client: httpx.AsyncClient) -> None:
    long_password = "密码-🔐-" + ("x" * 90)
    assert len(long_password.encode("utf-8")) > 72

    reg = await register_user(client, "longpw_user", "longpw@example.com", long_password)
    assert reg.status_code == 201

    login_ok = await client.post(
        "/api/auth/login",
        json={"username_or_email": "longpw_user", "password": long_password},
    )
    assert login_ok.status_code == 200


@pytest.mark.asyncio
async def test_get_me_and_auth_failures(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "eve", "eve@example.com", "Password123!")
    assert reg.status_code == 201
    token = reg.json()["access_token"]

    me_ok = await client.get("/api/auth/me", headers=auth_headers(token))
    assert me_ok.status_code == 200
    body = me_ok.json()
    assert body["username"] == "eve"
    assert body["role"] == "admin"
    assert set(body["integrations"].keys()) == {
        "llm_configured",
        "llm_model",
        "github_token_configured",
        "github_webhook_configured",
    }

    missing = await client.get("/api/auth/me")
    assert missing.status_code == 401

    malformed = await client.get("/api/auth/me", headers=auth_headers("not.a.jwt"))
    assert malformed.status_code == 401

    expired_token = create_access_token(
        subject=reg.json()["user"]["id"],
        role="admin",
        expires_delta=timedelta(minutes=-5),
    )
    expired = await client.get("/api/auth/me", headers=auth_headers(expired_token))
    assert expired.status_code == 401

    unknown_user_token = create_access_token(subject=uuid4(), role="admin")
    unknown = await client.get("/api/auth/me", headers=auth_headers(unknown_user_token))
    assert unknown.status_code == 401


@pytest.mark.asyncio
async def test_patch_me_updates_and_email_conflict_409(client: httpx.AsyncClient) -> None:
    r1 = await register_user(client, "frank", "frank@example.com", "Password123!")
    r2 = await register_user(client, "grace", "grace@example.com", "Password123!")
    assert r1.status_code == 201 and r2.status_code == 201
    t1 = r1.json()["access_token"]

    upd = await client.patch(
        "/api/auth/me",
        headers=auth_headers(t1),
        json={"display_name": "Frank Updated", "email": "frank.new@example.com"},
    )
    assert upd.status_code == 200
    assert upd.json()["display_name"] == "Frank Updated"
    assert upd.json()["email"] == "frank.new@example.com"

    conflict = await client.patch(
        "/api/auth/me",
        headers=auth_headers(t1),
        json={"email": "GRACE@example.com"},
    )
    assert conflict.status_code == 409


@pytest.mark.asyncio
async def test_resolve_view_scope_rbac_via_http_and_unit(client: httpx.AsyncClient) -> None:
    r_admin = await register_user(client, "rootadmin", "root@example.com", "Password123!")
    r_user = await register_user(client, "normuser", "norm@example.com", "Password123!")
    admin_token = r_admin.json()["access_token"]
    admin_id = r_admin.json()["user"]["id"]
    user_token = r_user.json()["access_token"]
    user_id = r_user.json()["user"]["id"]

    temp_router = APIRouter()

    @temp_router.get("/api/_test/scope")
    async def _probe_scope(scope: ViewScope = Depends(resolve_view_scope)) -> dict[str, object]:
        return {
            "view": scope.view,
            "is_admin_view": scope.is_admin_view,
            "owner_filter_id": str(scope.owner_filter_id) if scope.owner_filter_id else None,
        }

    prior_routes = list(app.router.routes)
    app.include_router(temp_router)
    try:
        unauth = await client.get("/api/_test/scope")
        assert unauth.status_code == 401

        user_default = await client.get("/api/_test/scope", headers=auth_headers(user_token))
        assert user_default.status_code == 200
        assert user_default.json() == {
            "view": "user",
            "is_admin_view": False,
            "owner_filter_id": user_id,
        }

        user_forbidden = await client.get(
            "/api/_test/scope?view=admin",
            headers=auth_headers(user_token),
        )
        assert user_forbidden.status_code == 403

        admin_as_user = await client.get(
            "/api/_test/scope?view=user",
            headers=auth_headers(admin_token),
        )
        assert admin_as_user.status_code == 200
        assert admin_as_user.json() == {
            "view": "user",
            "is_admin_view": False,
            "owner_filter_id": admin_id,
        }

        admin_as_admin = await client.get(
            "/api/_test/scope?view=admin",
            headers=auth_headers(admin_token),
        )
        assert admin_as_admin.status_code == 200
        assert admin_as_admin.json() == {
            "view": "admin",
            "is_admin_view": True,
            "owner_filter_id": None,
        }
    finally:
        app.router.routes[:] = prior_routes


@pytest.mark.asyncio
async def test_resolve_stream_view_scope_query_token_and_rbac(client: httpx.AsyncClient) -> None:
    r_admin = await register_user(client, "streamadmin", "sadmin@example.com", "Password123!")
    r_user = await register_user(client, "streamuser", "suser@example.com", "Password123!")
    admin_token = r_admin.json()["access_token"]
    user_token = r_user.json()["access_token"]
    user_id = r_user.json()["user"]["id"]

    temp_router = APIRouter()

    @temp_router.get("/api/_test/stream-scope")
    async def _probe_stream_scope(
        scope: ViewScope = Depends(resolve_stream_view_scope),
    ) -> dict[str, object]:
        return {
            "view": scope.view,
            "is_admin_view": scope.is_admin_view,
            "owner_filter_id": str(scope.owner_filter_id) if scope.owner_filter_id else None,
        }

    prior_routes = list(app.router.routes)
    app.include_router(temp_router)
    try:
        missing = await client.get("/api/_test/stream-scope")
        assert missing.status_code == 401

        query_ok = await client.get(f"/api/_test/stream-scope?token={user_token}")
        assert query_ok.status_code == 200
        assert query_ok.json() == {
            "view": "user",
            "is_admin_view": False,
            "owner_filter_id": user_id,
        }

        query_forbidden = await client.get(
            f"/api/_test/stream-scope?token={user_token}&view=admin"
        )
        assert query_forbidden.status_code == 403

        admin_header_ok = await client.get(
            "/api/_test/stream-scope?view=admin",
            headers=auth_headers(admin_token),
        )
        assert admin_header_ok.status_code == 200
        assert admin_header_ok.json()["is_admin_view"] is True
    finally:
        app.router.routes[:] = prior_routes


@pytest.mark.asyncio
async def test_partial_unique_idempotency_indexes_cross_dialect(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    # Verify DDL compiles cleanly for both PostgreSQL and SQLite dialects
    for dialect in (postgresql.dialect(), sqlite.dialect()):
        for table in Base.metadata.sorted_tables:
            ddl = str(CreateTable(table).compile(dialect=dialect))
            assert table.name in ddl
            for idx in table.indexes:
                idx_ddl = str(CreateIndex(idx).compile(dialect=dialect))
                assert idx.name in idx_ddl

    reg = await register_user(client, "owner1", "owner1@example.com", "Password123!")
    owner_uuid = reg.json()["user"]["id"]
    from uuid import UUID

    owner_id = UUID(owner_uuid)

    # Two reviews for the same owner with NULL idempotency_key must succeed
    r_null_1 = Review(owner_id=owner_id, title="Null Key 1", raw_diff="diff 1", idempotency_key=None)
    r_null_2 = Review(owner_id=owner_id, title="Null Key 2", raw_diff="diff 2", idempotency_key=None)
    db_session.add_all([r_null_1, r_null_2])
    await db_session.commit()
    await db_session.refresh(r_null_1)

    # Verify TZDateTime restores timezone.utc on SQLite read-back
    assert r_null_1.created_at.tzinfo == timezone.utc

    # Duplicate (owner_id, idempotency_key) must raise IntegrityError
    r_key_1 = Review(owner_id=owner_id, title="Key 1", raw_diff="diff a", idempotency_key="idem-1")
    db_session.add(r_key_1)
    await db_session.commit()

    r_key_dup = Review(owner_id=owner_id, title="Key Dup", raw_diff="diff b", idempotency_key="idem-1")
    db_session.add(r_key_dup)
    with pytest.raises(IntegrityError):
        await db_session.commit()
    await db_session.rollback()

    # Duplicate (NULL, idempotency_key) for webhook/system reviews must raise IntegrityError
    sys_1 = Review(
        owner_id=None,
        title="Webhook 1",
        source="github_webhook",
        raw_diff="diff w1",
        idempotency_key="gh-pr-42-sha1",
    )
    db_session.add(sys_1)
    await db_session.commit()

    sys_dup = Review(
        owner_id=None,
        title="Webhook 2",
        source="github_webhook",
        raw_diff="diff w2",
        idempotency_key="gh-pr-42-sha1",
    )
    db_session.add(sys_dup)
    with pytest.raises(IntegrityError):
        await db_session.commit()
    await db_session.rollback()


@pytest.mark.asyncio
async def test_auth_endpoints_reject_null_bytes_with_422(client: httpx.AsyncClient) -> None:
    # Register: username, email, display_name with \x00 -> 422
    for bad_payload in (
        {"username": "bad\x00user", "email": "ok@example.com", "password": "Password123!"},
        {"username": "okuser", "email": "bad\x00@example.com", "password": "Password123!"},
        {
            "username": "okuser",
            "email": "ok@example.com",
            "password": "Password123!",
            "display_name": "Bad\x00Name",
        },
    ):
        reg_resp = await client.post("/api/auth/register", json=bad_payload)
        assert reg_resp.status_code == 422

    # Valid registration to test login & PATCH /me
    ok_reg = await register_user(client, "validuser", "valid@example.com", "Password123!")
    assert ok_reg.status_code == 201
    token = ok_reg.json()["access_token"]

    # Login: username_or_email, username, email with \x00 -> 422
    for login_payload in (
        {"username_or_email": "valid\x00user", "password": "Password123!"},
        {"username": "valid\x00user", "password": "Password123!"},
        {"email": "valid\x00@example.com", "password": "Password123!"},
    ):
        login_resp = await client.post("/api/auth/login", json=login_payload)
        assert login_resp.status_code == 422

    # PATCH /api/auth/me: display_name, email with \x00 -> 422
    for patch_payload in (
        {"display_name": "New\x00Name"},
        {"email": "new\x00@example.com"},
    ):
        patch_resp = await client.patch(
            "/api/auth/me",
            headers=auth_headers(token),
            json=patch_payload,
        )
        assert patch_resp.status_code == 422
