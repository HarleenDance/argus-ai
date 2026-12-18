"""Tests for account security, admin user management, key auth and snippets."""

from __future__ import annotations

import asyncssh
import httpx
import pytest

from tests.conftest import auth_headers, register_user


async def _login(client: httpx.AsyncClient, username: str, password: str) -> httpx.Response:
    return await client.post(
        "/api/auth/login",
        json={"username_or_email": username, "password": password},
        headers={"User-Agent": "pytest-agent"},
    )


# ----------------------------------------------------------------- account security


@pytest.mark.asyncio
async def test_login_success_sets_last_login_and_audit(client: httpx.AsyncClient) -> None:
    await register_user(client, "alice", "alice@t.io", "secret123")
    resp = await _login(client, "alice", "secret123")
    assert resp.status_code == 200
    assert resp.json()["user"]["last_login_at"] is not None
    assert resp.json()["user"]["is_active"] is True

    me = await client.get("/api/auth/me", headers=auth_headers(resp.json()["access_token"]))
    assert me.status_code == 200
    assert me.json()["last_login_at"] is not None

    history = await client.get(
        "/api/auth/login-history", headers=auth_headers(resp.json()["access_token"])
    )
    assert history.status_code == 200
    items = history.json()["items"]
    assert len(items) >= 1
    assert items[0]["ok"] is True
    assert items[0]["ip"] != ""
    assert items[0]["user_agent"] == "pytest-agent"


@pytest.mark.asyncio
async def test_brute_force_lockout_after_five_failures(client: httpx.AsyncClient) -> None:
    await register_user(client, "bob", "bob@t.io", "secret123")
    for _ in range(5):
        resp = await _login(client, "bob", "wrong-password")
        assert resp.status_code == 401

    # even the CORRECT password is rejected while locked
    resp = await _login(client, "bob", "secret123")
    assert resp.status_code == 423
    assert "locked" in resp.json()["detail"].lower()

    # unknown-user attempts also leave an audit trail without a user_id
    resp = await _login(client, "ghost-user", "whatever")
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_change_password_flow(client: httpx.AsyncClient) -> None:
    await register_user(client, "carol", "carol@t.io", "secret123")
    reg = await _login(client, "carol", "secret123")
    token = auth_headers(reg.json()["access_token"])

    wrong = await client.post(
        "/api/auth/change-password",
        json={"old_password": "nope", "new_password": "newsecret456"},
        headers=token,
    )
    assert wrong.status_code == 400

    same = await client.post(
        "/api/auth/change-password",
        json={"old_password": "secret123", "new_password": "secret123"},
        headers=token,
    )
    assert same.status_code == 400

    ok = await client.post(
        "/api/auth/change-password",
        json={"old_password": "secret123", "new_password": "newsecret456"},
        headers=token,
    )
    assert ok.status_code == 200
    assert ok.json()["ok"] is True

    old_login = await _login(client, "carol", "secret123")
    assert old_login.status_code == 401
    new_login = await _login(client, "carol", "newsecret456")
    assert new_login.status_code == 200


# ----------------------------------------------------------------- admin management


@pytest.mark.asyncio
async def test_admin_endpoints_require_admin_role(client: httpx.AsyncClient) -> None:
    # the first registered user becomes admin; the second one must NOT get admin access
    await register_user(client, "root-x", "rootx@t.io", "adminpass123")
    await register_user(client, "plain-user", "plain@t.io", "secret123")
    resp = await _login(client, "plain-user", "secret123")
    headers = auth_headers(resp.json()["access_token"])

    assert resp.json()["user"]["role"] == "user"
    listing = await client.get("/api/admin/users", headers=headers)
    assert listing.status_code == 403
    history = await client.get("/api/admin/login-history", headers=headers)
    assert history.status_code == 403


@pytest.mark.asyncio
async def test_admin_user_lifecycle(client: httpx.AsyncClient) -> None:
    # first registered user becomes admin
    await register_user(client, "root-admin", "root@t.io", "adminpass123")
    admin_login = await _login(client, "root-admin", "adminpass123")
    admin = auth_headers(admin_login.json()["access_token"])

    await register_user(client, "dave", "dave@t.io", "secret123")
    dave_login = await _login(client, "dave", "secret123")
    dave_token = auth_headers(dave_login.json()["access_token"])

    users = await client.get("/api/admin/users", headers=admin)
    assert users.status_code == 200
    by_name = {u["username"]: u for u in users.json()["items"]}
    assert set(by_name) >= {"root-admin", "dave"}
    assert by_name["dave"]["is_active"] is True
    assert by_name["root-admin"]["role"] == "admin"
    assert by_name["dave"]["last_login_at"] is not None

    # disable dave: token immediately rejected, login blocked
    disable = await client.patch(
        f"/api/admin/users/{by_name['dave']['id']}", json={"is_active": False}, headers=admin
    )
    assert disable.status_code == 200
    assert disable.json()["is_active"] is False

    me = await client.get("/api/auth/me", headers=dave_token)
    assert me.status_code == 403
    login_resp = await _login(client, "dave", "secret123")
    assert login_resp.status_code == 403
    assert "disabled" in login_resp.json()["detail"].lower()

    # re-enable restores access
    enable = await client.patch(
        f"/api/admin/users/{by_name['dave']['id']}", json={"is_active": True}, headers=admin
    )
    assert enable.status_code == 200
    login_again = await _login(client, "dave", "secret123")
    assert login_again.status_code == 200

    # admin reset password clears lockout and sets new password
    for _ in range(5):
        await _login(client, "dave", "wrong-pass-x")
    locked = await _login(client, "dave", "secret123")
    assert locked.status_code == 423

    reset = await client.post(
        f"/api/admin/users/{by_name['dave']['id']}/reset-password",
        json={"new_password": "freshpass789"},
        headers=admin,
    )
    assert reset.status_code == 200
    fresh = await _login(client, "dave", "freshpass789")
    assert fresh.status_code == 200

    # self-protection guards
    self_disable = await client.patch(
        f"/api/admin/users/{by_name['root-admin']['id']}", json={"is_active": False}, headers=admin
    )
    assert self_disable.status_code == 400
    self_demote = await client.patch(
        f"/api/admin/users/{by_name['root-admin']['id']}", json={"role": "user"}, headers=admin
    )
    assert self_demote.status_code == 400


@pytest.mark.asyncio
async def test_admin_login_history_and_csv_export(client: httpx.AsyncClient) -> None:
    await register_user(client, "root2", "root2@t.io", "adminpass123")
    admin_login = await _login(client, "root2", "adminpass123")
    admin = auth_headers(admin_login.json()["access_token"])

    await register_user(client, "eve", "eve@t.io", "secret123")
    await _login(client, "eve", "bad-password-1")
    await _login(client, "eve", "secret123")

    history = await client.get("/api/admin/login-history?limit=50", headers=admin)
    assert history.status_code == 200
    reasons = {item["reason"] for item in history.json()["items"]}
    assert "ok" in reasons
    assert "bad_password" in reasons
    assert any(item["username"] == "eve" for item in history.json()["items"])

    failed_only = await client.get("/api/admin/login-history?only_failed=true", headers=admin)
    assert failed_only.status_code == 200
    assert all(item["ok"] is False for item in failed_only.json()["items"])

    export = await client.get("/api/admin/login-history/export", headers=admin)
    assert export.status_code == 200
    assert export.headers["content-type"].startswith("text/csv")
    body = export.text
    assert body.startswith("\ufeff")
    assert "username,ip,user_agent,ok,reason" in body


# ----------------------------------------------------------------- terminal key auth + snippets


@pytest.mark.asyncio
async def test_terminal_host_key_auth_and_snippets(client: httpx.AsyncClient) -> None:
    await register_user(client, "frank", "frank@t.io", "secret123")
    resp = await _login(client, "frank", "secret123")
    headers = auth_headers(resp.json()["access_token"])

    key = asyncssh.generate_private_key("ssh-ed25519")
    pem = key.export_private_key().decode()
    assert "PRIVATE KEY" in pem

    created = await client.post(
        "/api/terminals/hosts",
        json={
            "name": "key-host",
            "host": "203.0.113.10",
            "port": 22,
            "username": "deploy",
            "auth_type": "key",
            "private_key": pem,
        },
        headers=headers,
    )
    assert created.status_code == 201
    host_id = created.json()["id"]

    listing = await client.get("/api/terminals/hosts", headers=headers)
    assert any(h["id"] == host_id for h in listing.json()["items"])

    # invalid key is rejected up front
    bad = await client.post(
        "/api/terminals/hosts",
        json={
            "name": "bad-host",
            "host": "203.0.113.11",
            "username": "deploy",
            "auth_type": "key",
            "private_key": "not a key",
        },
        headers=headers,
    )
    assert bad.status_code == 422 or bad.status_code == 400

    # password auth without password fails validation
    no_secret = await client.post(
        "/api/terminals/hosts",
        json={"name": "x", "host": "203.0.113.12", "username": "u", "auth_type": "password"},
        headers=headers,
    )
    assert no_secret.status_code == 422

    # snippet CRUD
    snip = await client.post(
        "/api/terminals/snippets",
        json={"title": "disk usage", "command": "df -h", "description": "check disk"},
        headers=headers,
    )
    assert snip.status_code == 201
    snippet_id = snip.json()["id"]
    assert snip.json()["command"] == "df -h"

    updated = await client.patch(
        f"/api/terminals/snippets/{snippet_id}",
        json={"command": "df -h --total"},
        headers=headers,
    )
    assert updated.status_code == 200
    assert updated.json()["command"] == "df -h --total"

    listing = await client.get("/api/terminals/snippets", headers=headers)
    assert listing.json()["total"] >= 1

    deleted = await client.delete(f"/api/terminals/snippets/{snippet_id}", headers=headers)
    assert deleted.status_code == 204
    gone = await client.delete(f"/api/terminals/snippets/{snippet_id}", headers=headers)
    assert gone.status_code == 404


@pytest.mark.asyncio
async def test_terminal_commands_csv_export(client: httpx.AsyncClient) -> None:
    await register_user(client, "gina", "gina@t.io", "secret123")
    resp = await _login(client, "gina", "secret123")
    headers = auth_headers(resp.json()["access_token"])

    host = await client.post(
        "/api/terminals/hosts",
        json={
            "name": "h",
            "host": "203.0.113.20",
            "username": "u",
            "auth_type": "password",
            "password": "pw123456",
        },
        headers=headers,
    )
    assert host.status_code == 201

    export = await client.get("/api/terminals/commands/export", headers=headers)
    assert export.status_code == 200
    assert export.headers["content-type"].startswith("text/csv")
    assert export.text.startswith("\ufeff")
    assert "command,source,risk_level,result_action" in export.text
