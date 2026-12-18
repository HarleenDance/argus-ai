"""v0.17.0 closures: review delete/rerun/export, issue bulk ops, deployment retry, notification delete, keyword search."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio

from app.services.deployment_runner import drain_deployment_tasks
from app.services.review_runner import drain_review_tasks
from tests.conftest import auth_headers, register_user


@pytest_asyncio.fixture(autouse=True)
async def _cleanup_background_tasks() -> AsyncGenerator[None, None]:
    yield
    await drain_review_tasks()
    await drain_deployment_tasks()


# Diff containing SQL injection + division by zero so the deterministic
# fallback detector produces at least two issues.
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


async def _completed_review(client: httpx.AsyncClient, headers: dict[str, str], title: str) -> UUID:
    created = await client.post(
        "/api/reviews", headers=headers, json={"title": title, "raw_diff": _VULN_DIFF}
    )
    assert created.status_code == 201, created.text
    review_id = UUID(created.json()["id"])
    await drain_review_tasks()
    detail = (await client.get(f"/api/reviews/{review_id}", headers=headers)).json()
    assert detail["status"] == "completed"
    return review_id


@pytest.mark.asyncio
async def test_review_delete(client: httpx.AsyncClient) -> None:
    reg_a = await register_user(client, "del_owner", "del_owner@example.com", "Password123!")
    reg_b = await register_user(client, "del_other", "del_other@example.com", "Password123!")
    headers_a = auth_headers(reg_a.json()["access_token"])
    headers_b = auth_headers(reg_b.json()["access_token"])

    review_id = await _completed_review(client, headers_a, "Delete Me Review")
    issues = (await client.get(f"/api/reviews/{review_id}", headers=headers_a)).json()["issues"]
    assert len(issues) >= 2

    # Cross-user deletion is forbidden.
    forbidden = await client.delete(f"/api/reviews/{review_id}", headers=headers_b)
    assert forbidden.status_code == 403

    deleted = await client.delete(f"/api/reviews/{review_id}", headers=headers_a)
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True

    missing = await client.get(f"/api/reviews/{review_id}", headers=headers_a)
    assert missing.status_code == 404
    orphan = await client.get(
        "/api/issues", headers=headers_a, params={"review_id": str(review_id)}
    )
    assert orphan.json()["total"] == 0

    ghost = await client.delete(f"/api/reviews/{uuid4()}", headers=headers_a)
    assert ghost.status_code == 404


@pytest.mark.asyncio
async def test_review_rerun(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "rerun_owner", "rerun_owner@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    review_id = await _completed_review(client, headers, "Rerun Me Review")
    before = (await client.get(f"/api/reviews/{review_id}", headers=headers)).json()
    assert before["verdict"] == "request_changes"

    rerun = await client.post(f"/api/reviews/{review_id}/rerun", headers=headers)
    assert rerun.status_code == 200
    assert rerun.json()["status"] == "pending"

    await drain_review_tasks()
    after = (await client.get(f"/api/reviews/{review_id}", headers=headers)).json()
    assert after["status"] == "completed"
    assert after["verdict"] == "request_changes"
    # Issues are re-detected on the same diff.
    assert len(after["issues"]) >= 2


@pytest.mark.asyncio
async def test_review_export_markdown(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "export_owner", "export_owner@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    review_id = await _completed_review(client, headers, "Export Me Review")
    exported = await client.get(f"/api/reviews/{review_id}/export/markdown", headers=headers)
    assert exported.status_code == 200
    assert "attachment" in exported.headers.get("content-disposition", "")
    body = exported.text
    assert "代码审查报告：Export Me Review" in body
    assert "问题清单" in body
    assert "SQL" in body or "sql" in body

    other = await register_user(client, "export_other", "export_other@example.com", "Password123!")
    forbidden = await client.get(
        f"/api/reviews/{review_id}/export/markdown",
        headers=auth_headers(other.json()["access_token"]),
    )
    assert forbidden.status_code == 403
    missing = await client.get(f"/api/reviews/{uuid4()}/export/markdown", headers=headers)
    assert missing.status_code == 404


@pytest.mark.asyncio
async def test_issue_bulk_update(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "bulk_owner", "bulk_owner@example.com", "Password123!")
    other = await register_user(client, "bulk_other", "bulk_other@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    headers_other = auth_headers(other.json()["access_token"])

    review_id = await _completed_review(client, headers, "Bulk Issue Review")
    listed = (
        await client.get("/api/issues", headers=headers, params={"review_id": str(review_id)})
    ).json()
    ids = [item["id"] for item in listed["items"]]
    assert len(ids) >= 2

    resolved = await client.post(
        "/api/issues/bulk", headers=headers, json={"ids": ids, "status": "resolved"}
    )
    assert resolved.status_code == 200
    body = resolved.json()
    assert body["updated"] == len(ids)
    assert body["missing"] == 0
    assert body["scope_resolved_count"] >= len(ids)

    after = (
        await client.get("/api/issues", headers=headers, params={"review_id": str(review_id)})
    ).json()
    assert all(item["status"] == "resolved" for item in after["items"])

    # Idempotent re-resolve updates nothing.
    again = await client.post(
        "/api/issues/bulk", headers=headers, json={"ids": ids, "status": "resolved"}
    )
    assert again.json()["updated"] == 0

    # Reopen works the same way.
    reopened = await client.post(
        "/api/issues/bulk", headers=headers, json={"ids": ids, "status": "open"}
    )
    assert reopened.json()["updated"] == len(ids)

    # Foreign ids count as missing (other user's issues + random uuid).
    foreign = await client.post(
        "/api/issues/bulk",
        headers=headers,
        json={"ids": [str(uuid4())], "status": "resolved"},
    )
    assert foreign.status_code == 200
    assert foreign.json()["missing"] == 1
    assert foreign.json()["updated"] == 0

    # Cross-user bulk cannot touch the owner's issues.
    steal = await client.post(
        "/api/issues/bulk", headers=headers_other, json={"ids": ids, "status": "resolved"}
    )
    assert steal.json()["updated"] == 0
    assert steal.json()["missing"] == len(ids)


@pytest.mark.asyncio
async def test_deployment_retry(
    client: httpx.AsyncClient,
    test_engine: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    factory = async_sessionmaker(
        bind=test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
    monkeypatch.setattr("app.services.deployment_runner.async_session_factory", factory)

    reg = await register_user(client, "retry_owner", "retry_owner@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    # A requirement with a failing task makes the test gate block the pipeline.
    created_req = await client.post(
        "/api/requirements",
        headers=headers,
        json={"title": "重试验证需求", "description": "验证部署重试闭环"},
    )
    assert created_req.status_code == 201
    requirement_id = created_req.json()["id"]

    decomposed = await client.post(
        f"/api/requirements/{requirement_id}/decompose", headers=headers
    )
    assert decomposed.status_code == 200
    detail = (await client.get(f"/api/requirements/{requirement_id}", headers=headers)).json()
    tasks = detail.get("tasks") or []
    assert tasks
    task_id = tasks[0]["id"]

    patch = await client.patch(
        f"/api/requirements/tasks/{task_id}", headers=headers, json={"status": "test_failed"}
    )
    assert patch.status_code == 200

    created = await client.post(
        "/api/deployments",
        headers=headers,
        json={"title": "重试部署", "environment": "dev", "requirement_id": requirement_id},
    )
    assert created.status_code == 201
    deployment_id = UUID(created.json()["id"])
    await drain_deployment_tasks()
    assert (await client.get(f"/api/deployments/{deployment_id}", headers=headers)).json()[
        "status"
    ] == "failed"

    retry = await client.post(f"/api/deployments/{deployment_id}/retry", headers=headers)
    assert retry.status_code == 200
    assert retry.json()["status"] == "pending"
    assert retry.json()["steps"] == []

    await drain_deployment_tasks()
    after = (await client.get(f"/api/deployments/{deployment_id}", headers=headers)).json()
    assert after["status"] == "failed"
    assert after["error_message"]

    # Succeeded deployments refuse retry with 409.
    ok = await client.post(
        "/api/deployments", headers=headers, json={"title": "成功部署", "environment": "dev"}
    )
    assert ok.status_code == 201
    ok_id = UUID(ok.json()["id"])
    await drain_deployment_tasks()
    assert (await client.get(f"/api/deployments/{ok_id}", headers=headers)).json()[
        "status"
    ] == "succeeded"
    conflict = await client.post(f"/api/deployments/{ok_id}/retry", headers=headers)
    assert conflict.status_code == 409

    # Cross-user retry is forbidden.
    stranger = await register_user(client, "retry_other", "retry_other@example.com", "Password123!")
    forbidden = await client.post(
        f"/api/deployments/{deployment_id}/retry",
        headers=auth_headers(stranger.json()["access_token"]),
    )
    assert forbidden.status_code == 403


@pytest.mark.asyncio
async def test_notification_delete_and_clear_read(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "ndel_owner", "ndel_owner@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    await _completed_review(client, headers, "Notify Delete Review")

    listed = (await client.get("/api/notifications", headers=headers)).json()
    items = [n for n in listed["items"] if n["source"] == "review"]
    assert items
    first = items[0]

    read = await client.patch(f"/api/notifications/{first['id']}/read", headers=headers)
    assert read.status_code == 200

    cleared = await client.post("/api/notifications/clear-read", headers=headers)
    assert cleared.status_code == 200
    assert cleared.json()["deleted"] >= 1

    after_clear = (await client.get("/api/notifications", headers=headers)).json()
    assert all(n["is_read"] is False for n in after_clear["items"])

    if after_clear["items"]:
        target = after_clear["items"][0]
        deleted = await client.delete(f"/api/notifications/{target['id']}", headers=headers)
        assert deleted.status_code == 200
        assert deleted.json()["deleted"] is True
        final = (await client.get("/api/notifications", headers=headers)).json()
        assert target["id"] not in {n["id"] for n in final["items"]}

    ghost = await client.delete(f"/api/notifications/{uuid4()}", headers=headers)
    assert ghost.status_code == 404


@pytest.mark.asyncio
async def test_skill_keyword_search(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "skill_q", "skill_q@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    await client.post(
        "/api/skills",
        headers=headers,
        json={"name": "SQL注入审查", "description": "检查拼接查询", "prompt": "审查 SQL 拼接"},
    )
    await client.post(
        "/api/skills",
        headers=headers,
        json={"name": "日志规范", "description": "统一日志格式", "prompt": "检查日志"},
    )

    hits = (await client.get("/api/skills", params={"q": "SQL"}, headers=headers)).json()
    assert hits["total"] >= 1
    assert any("SQL注入审查" == item["name"] for item in hits["items"])
    assert all("日志规范" != item["name"] for item in hits["items"])

    none = (await client.get("/api/skills", params={"q": "不存在的关键词"}, headers=headers)).json()
    assert none["total"] == 0


@pytest.mark.asyncio
async def test_admin_user_keyword_search(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "admin_q", "admin_q@example.com", "Password123!")
    admin_headers = auth_headers(reg.json()["access_token"])

    await register_user(client, "alice_search", "alice@example.com", "Password123!")
    await register_user(client, "bob_search", "bob@example.com", "Password123!")

    hits = (await client.get("/api/admin/users", params={"q": "alice"}, headers=admin_headers)).json()
    assert hits["total"] == 1
    assert hits["items"][0]["username"] == "alice_search"

    all_users = (await client.get("/api/admin/users", headers=admin_headers)).json()
    assert all_users["total"] >= 3

    none = (
        await client.get("/api/admin/users", params={"q": "zz_no_match"}, headers=admin_headers)
    ).json()
    assert none["total"] == 0
