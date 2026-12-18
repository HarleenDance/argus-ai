"""Workspace folder import tests: batch upsert, path validation, isolation, search."""

from __future__ import annotations

import httpx
import pytest

from tests.conftest import auth_headers, register_user


async def _register_and_login(client: httpx.AsyncClient, username: str) -> dict:
    reg = await register_user(client, username, f"{username}@t.io", "secret123")
    assert reg.status_code == 201
    login = await client.post(
        "/api/auth/login",
        json={"username_or_email": username, "password": "secret123"},
    )
    assert login.status_code == 200
    return auth_headers(login.json()["access_token"])


def _batch_payload() -> dict:
    return {
        "files": [
            {"path": "", "filename": "README.md", "language": "markdown", "content": "# demo\n"},
            {"path": "backend/app", "filename": "main.py", "language": "python", "content": "print('hi')\n"},
            {"path": "backend/app", "filename": "utils.py", "language": "python", "content": "def f():\n    return 1\n"},
            {"path": "frontend/src", "filename": "index.ts", "language": "typescript", "content": "export {};\n"},
        ]
    }


@pytest.mark.asyncio
async def test_batch_import_creates_tree_and_upserts(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "ws_user1")

    created = await client.post("/api/workspace/files/batch", headers=headers, json=_batch_payload())
    assert created.status_code == 201
    body = created.json()
    assert body == {"created": 4, "updated": 0, "total": 4}

    listing = (await client.get("/api/workspace/files", headers=headers)).json()
    items = {f["path"] + "/" + f["filename"]: f for f in listing["items"]}
    assert set(items) == {
        "/README.md",
        "backend/app/main.py",
        "backend/app/utils.py",
        "frontend/src/index.ts",
    }

    # Re-import with changed content -> upsert, no duplicates.
    payload = _batch_payload()
    payload["files"][1]["content"] = "print('changed')\n"
    again = await client.post("/api/workspace/files/batch", headers=headers, json=payload)
    assert again.status_code == 201
    assert again.json() == {"created": 0, "updated": 4, "total": 4}

    listing2 = (await client.get("/api/workspace/files", headers=headers)).json()
    assert listing2["total"] == 4
    changed = [f for f in listing2["items"] if f["filename"] == "main.py"][0]
    assert "changed" in changed["content"]

    # Search now matches on the directory path too.
    by_path = (await client.get("/api/workspace/files", headers=headers, params={"q": "backend/app"})).json()
    assert by_path["total"] == 2


@pytest.mark.asyncio
async def test_batch_import_rejects_path_traversal_and_absolute(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "ws_user2")

    traversal = {
        "files": [
            {"path": "ok/dir", "filename": "a.py", "language": "python", "content": "x = 1\n"},
            {"path": "../escape", "filename": "b.py", "language": "python", "content": "x = 2\n"},
        ]
    }
    res = await client.post("/api/workspace/files/batch", headers=headers, json=traversal)
    assert res.status_code == 422

    absolute = {
        "files": [{"path": "C:/windows/system32", "filename": "c.py", "language": "python", "content": ""}]
    }
    res2 = await client.post("/api/workspace/files/batch", headers=headers, json=absolute)
    assert res2.status_code == 422

    # Nothing must have been written by the failed calls.
    listing = (await client.get("/api/workspace/files", headers=headers)).json()
    assert listing["total"] == 0


@pytest.mark.asyncio
async def test_batch_import_is_owner_scoped(client: httpx.AsyncClient) -> None:
    user_a = await _register_and_login(client, "ws_user3")
    user_b = await _register_and_login(client, "ws_user4")

    res = await client.post("/api/workspace/files/batch", headers=user_a, json=_batch_payload())
    assert res.status_code == 201

    listing_b = (await client.get("/api/workspace/files", headers=user_b)).json()
    assert listing_b["total"] == 0
    listing_a = (await client.get("/api/workspace/files", headers=user_a)).json()
    assert listing_a["total"] == 4


@pytest.mark.asyncio
async def test_batch_import_rejects_oversized_batch_and_path_in_filename(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "ws_user5")

    oversized = {
        "files": [
            {"path": f"dir{i}", "filename": f"f{i}.py", "language": "python", "content": "x"}
            for i in range(201)
        ]
    }
    res = await client.post("/api/workspace/files/batch", headers=headers, json=oversized)
    assert res.status_code == 422

    sneaky = {
        "files": [
            {"path": "", "filename": "evil/../escape.py", "language": "python", "content": ""}
        ]
    }
    res2 = await client.post("/api/workspace/files/batch", headers=headers, json=sneaky)
    assert res2.status_code == 422

    listing = (await client.get("/api/workspace/files", headers=headers)).json()
    assert listing["total"] == 0


@pytest.mark.asyncio
async def test_single_create_and_save_support_path(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "ws_user6")

    created = await client.post(
        "/api/workspace/files",
        headers=headers,
        json={"filename": "app.py", "language": "python", "content": "a = 1\n", "path": "src/core"},
    )
    assert created.status_code == 201
    file = created.json()
    assert file["path"] == "src/core"
    file_id = file["id"]

    saved = await client.put(
        f"/api/workspace/files/{file_id}",
        headers=headers,
        json={"content": "a = 2\n", "path": "src/refactored"},
    )
    assert saved.status_code == 200
    assert saved.json()["path"] == "src/refactored"
