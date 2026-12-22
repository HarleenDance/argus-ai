"""v0.18.0 auto-fix: patch generation lifecycle, workspace apply, guards, and BYOK routing."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID

import httpx
import pytest
import pytest_asyncio

from app.core.config import settings
from app.services.autofix_runner import drain_autofix_tasks
from app.services.review_runner import drain_review_tasks
from tests.conftest import auth_headers, register_user


@pytest_asyncio.fixture(autouse=True)
async def _cleanup_background_tasks() -> AsyncGenerator[None, None]:
    yield
    await drain_review_tasks()
    await drain_autofix_tasks()


_VULN_DIFF = (
    "diff --git a/app/pay.py b/app/pay.py\n"
    "--- a/app/pay.py\n"
    "+++ b/app/pay.py\n"
    "@@ -1,3 +1,9 @@\n"
    " import sqlite3\n"
    "+import sys\n"
    "+\n"
    "+\n"
    " def get_user(conn, username):\n"
    '-    return conn.execute("SELECT * FROM users WHERE name = \'" + username + "\'").fetchall()\n'
    '+    sql = "SELECT * FROM users WHERE name = \'" + username + "\'"\n'
    '+    return conn.execute(sql).fetchall()\n'
    "+\n"
    "+\n"
    "+def split_amount(total, parts):\n"
    "+    return total / parts\n"
)


async def _completed_review_with_issue(
    client: httpx.AsyncClient, headers: dict[str, str], title: str
) -> tuple[UUID, dict[str, Any]]:
    created = await client.post(
        "/api/reviews", headers=headers, json={"title": title, "raw_diff": _VULN_DIFF}
    )
    assert created.status_code == 201, created.text
    review_id = UUID(created.json()["id"])
    await drain_review_tasks()
    detail = (await client.get(f"/api/reviews/{review_id}", headers=headers)).json()
    assert detail["status"] == "completed"
    issues = detail["issues"]
    assert issues
    return review_id, issues[0]


async def _first_issue_id(
    client: httpx.AsyncClient, headers: dict[str, str], title: str
) -> tuple[UUID, UUID]:
    review_id, issue = await _completed_review_with_issue(client, headers, title)
    return review_id, UUID(issue["id"])


@pytest.mark.asyncio
async def test_autofix_fallback_generate_poll_apply(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "af_owner", "af_owner@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    _, issue_id = await _first_issue_id(client, headers, "AutoFix Fallback Review")

    # No auto-fix record yet -> 404 on poll.
    missing = await client.get(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert missing.status_code == 404

    # Kick off generation (no LLM configured -> deterministic fallback).
    started = await client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert started.status_code == 200, started.text
    assert started.json()["fix"]["status"] in ("pending", "running")

    await drain_autofix_tasks()

    polled = await client.get(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert polled.status_code == 200
    fix = polled.json()["fix"]
    assert fix["status"] == "completed"
    assert fix["context_mode"] == "snippet"  # no matching workspace file
    assert fix["patch_code"]
    assert fix["is_fallback"] is True
    assert fix["confidence"] == "low"

    # Human approval gates the apply (v0.19.0 review flow).
    blocked = await client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert blocked.status_code == 409
    approved = await client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "approved"},
    )
    assert approved.status_code == 200

    # Apply writes a new autofix/ workspace file and preserves the open issue.
    applied = await client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert applied.status_code == 200, applied.text
    body = applied.json()
    assert body["created"] is True
    assert body["filename"] == "pay.py"
    assert body["issue"]["status"] == "open"
    assert body["fix"]["applied_at"] is not None

    files = (await client.get("/api/workspace/files", headers=headers)).json()["items"]
    patch_file = [f for f in files if f["path"] == "autofix" and f["filename"] == "pay.py"]
    assert patch_file
    assert patch_file[0]["content"] == fix["patch_code"]

    # Apply is idempotent: a second call returns the same file without creating.
    again = await client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert again.status_code == 200
    assert again.json()["created"] is False
    assert again.json()["file_id"] == body["file_id"]

    # Unverified snippet is not evidence of resolution.
    issues = (await client.get("/api/issues", headers=headers)).json()["items"]
    row = [i for i in issues if i["id"] == str(issue_id)][0]
    assert row["status"] == "open"

    # Completion + application notifications exist.
    notifications = (await client.get("/api/notifications", headers=headers)).json()["items"]
    assert any(n["source"] == "autofix" for n in notifications)


@pytest.mark.asyncio
async def test_autofix_full_file_mode_updates_workspace_file(
    client: httpx.AsyncClient,
) -> None:
    reg = await register_user(client, "af_full", "af_full@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    # Seed a workspace file whose basename matches the issue's file_path.
    seeded = await client.post(
        "/api/workspace/files",
        headers=headers,
        json={
            "filename": "pay.py",
            "path": "",
            "language": "python",
            "content": "import sqlite3\n\n\ndef get_user(conn, username):\n    sql = \"SELECT * FROM users WHERE name = '\" + username + \"'\"\n    return conn.execute(sql).fetchall()\n",
        },
    )
    assert seeded.status_code == 201, seeded.text

    _, issue_id = await _first_issue_id(client, headers, "AutoFix FullFile Review")

    started = await client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert started.status_code == 200
    await drain_autofix_tasks()

    fix = (await client.get(f"/api/issues/{issue_id}/auto-fix", headers=headers)).json()["fix"]
    assert fix["status"] == "completed"
    assert fix["context_mode"] == "full_file"

    approved = await client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "approved"},
    )
    assert approved.status_code == 200

    applied = await client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert applied.status_code == 200
    body = applied.json()
    assert body["created"] is False  # existing file updated in place
    assert body["file_id"] == seeded.json()["id"]

    # The original workspace file now carries the patch content.
    updated = (await client.get(f"/api/workspace/files/{seeded.json()['id']}", headers=headers)).json()
    assert updated["content"] == fix["patch_code"]


@pytest.mark.asyncio
async def test_autofix_guards_and_regeneration(client: httpx.AsyncClient) -> None:
    reg_a = await register_user(client, "af_guard_a", "af_guard_a@example.com", "Password123!")
    reg_b = await register_user(client, "af_guard_b", "af_guard_b@example.com", "Password123!")
    headers_a = auth_headers(reg_a.json()["access_token"])
    headers_b = auth_headers(reg_b.json()["access_token"])

    _, issue_id = await _first_issue_id(client, headers_a, "AutoFix Guard Review")

    # Unknown issue 404s.
    ghost = await client.post("/api/issues/00000000-0000-0000-0000-000000000000/auto-fix", headers=headers_a)
    assert ghost.status_code == 404

    # Cross-user access is forbidden.
    forbidden = await client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers_b)
    assert forbidden.status_code == 403

    started = await client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers_a)
    assert started.status_code == 200
    await drain_autofix_tasks()
    first = (await client.get(f"/api/issues/{issue_id}/auto-fix", headers=headers_a)).json()["fix"]
    assert first["status"] == "completed"

    # Regenerating a completed fix resets and produces a fresh patch.
    regenerate = await client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers_a)
    assert regenerate.status_code == 200
    assert regenerate.json()["fix"]["status"] in ("pending", "running")
    await drain_autofix_tasks()
    second = (await client.get(f"/api/issues/{issue_id}/auto-fix", headers=headers_a)).json()["fix"]
    assert second["status"] == "completed"

    # Applying a never-generated fix 404s.
    other_issue = await _first_issue_id(client, headers_b, "AutoFix Guard Review B")
    unapplied = await client.post(f"/api/issues/{other_issue[1]}/auto-fix/apply", headers=headers_b)
    assert unapplied.status_code == 404


@pytest.mark.asyncio
async def test_autofix_routes_through_byok_provider(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Background auto-fix must call the owner's active BYOK provider (not fallback)."""
    reg = await register_user(client, "af_byok", "af_byok@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    # Review completes first WITHOUT any mock (deterministic fallback issues).
    _, issue_id = await _first_issue_id(client, headers, "AutoFix BYOK Review")

    # Only now activate a BYOK provider and intercept /chat/completions.
    created = await client.post(
        "/api/llm-providers",
        headers=headers,
        json={
            "name": "BYOK autofix",
            "base_url": "https://byok.example.com/v1",
            "api_key": "sk-byok-secret-123",
            "model": "byok-model",
            "is_active": True,
        },
    )
    assert created.status_code == 201

    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-global-key")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 0)

    captured: dict[str, Any] = {}
    orig_post = httpx.AsyncClient.post

    async def _mock_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        if not str(url).endswith("/chat/completions"):
            return await orig_post(self, url, **kwargs)
        captured["url"] = str(url)
        captured["json"] = kwargs.get("json") or {}
        return httpx.Response(
            200,
            json={
                "id": "chatcmpl-byok-autofix",
                "model": "byok-model",
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": json.dumps(
                                {
                                    "patch_code": 'sql = "SELECT * FROM users WHERE name = ?"\nconn.execute(sql, (username,))',
                                    "explanation": "改为参数化查询，消除 SQL 注入。",
                                    "confidence": "high",
                                }
                            ),
                        },
                    }
                ],
                "usage": {"prompt_tokens": 300, "completion_tokens": 80, "total_tokens": 380},
            },
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_post)

    started = await client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert started.status_code == 200
    await drain_autofix_tasks()

    fix = (await client.get(f"/api/issues/{issue_id}/auto-fix", headers=headers)).json()["fix"]
    assert fix["status"] == "completed"
    assert fix["is_fallback"] is False
    assert fix["model_used"] == "byok-model"
    assert fix["confidence"] == "high"
    assert "execute(sql, (username,))" in fix["patch_code"]
    assert captured["url"] == "https://byok.example.com/v1/chat/completions"
    assert captured["json"]["model"] == "byok-model"
