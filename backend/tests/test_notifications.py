"""Alert center: notifications for review outcomes, deployment results, read/ isolation."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID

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


_DIFF = (
    "diff --git a/app/mod.py b/app/mod.py\n"
    "--- a/app/mod.py\n"
    "+++ b/app/mod.py\n"
    "@@ -1,1 +1,2 @@\n"
    "+def helper(x):\n"
    "+    return x + 1\n"
)


@pytest.mark.asyncio
async def test_review_completion_creates_notification(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "notify_owner", "notify_owner@example.com", "Password123!")
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    created = await client.post(
        "/api/reviews",
        headers=headers,
        json={"title": "Notification Source Review", "raw_diff": _DIFF},
    )
    assert created.status_code == 201
    review_id = UUID(created.json()["id"])
    await drain_review_tasks()

    listed = await client.get("/api/notifications", headers=headers)
    assert listed.status_code == 200
    body = listed.json()
    assert body["total"] >= 1
    assert body["unread"] >= 1
    review_alerts = [n for n in body["items"] if n["source"] == "review"]
    assert review_alerts, "review completion must push a notification"
    alert = review_alerts[0]
    assert alert["title"].startswith("审查")
    assert alert["type"] in ("info", "success", "warning", "critical")
    assert alert["is_read"] is False


@pytest.mark.asyncio
async def test_deployment_success_creates_notification(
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

    reg = await register_user(client, "notify_deploy", "notify_deploy@example.com", "Password123!")
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    created = await client.post(
        "/api/deployments",
        headers=headers,
        json={"title": "通知链路部署", "environment": "dev"},
    )
    assert created.status_code == 201
    deployment_id = UUID(created.json()["id"])
    await drain_deployment_tasks()

    detail = await client.get(f"/api/deployments/{deployment_id}", headers=headers)
    assert detail.status_code == 200
    assert detail.json()["status"] == "succeeded"

    listed = await client.get("/api/notifications", headers=headers)
    body = listed.json()
    deploy_alerts = [n for n in body["items"] if n["source"] == "deployment"]
    assert deploy_alerts
    assert deploy_alerts[0]["type"] == "success"
    assert deploy_alerts[0]["title"].startswith("部署成功")


@pytest.mark.asyncio
async def test_notification_read_and_isolation(client: httpx.AsyncClient) -> None:
    reg_a = await register_user(client, "notify_a", "notify_a@example.com", "Password123!")
    reg_b = await register_user(client, "notify_b", "notify_b@example.com", "Password123!")
    token_a = reg_a.json()["access_token"]
    headers_a = auth_headers(token_a)
    headers_b = auth_headers(reg_b.json()["access_token"])

    created = await client.post(
        "/api/reviews",
        headers=headers_a,
        json={"title": "Read Isolation Review", "raw_diff": _DIFF},
    )
    review_id = UUID(created.json()["id"])
    await drain_review_tasks()

    # User B sees none of A's alerts.
    listed_b = await client.get("/api/notifications", headers=headers_b)
    assert listed_b.json()["total"] == 0

    listed_a = await client.get("/api/notifications", headers=headers_a)
    items = [n for n in listed_a.json()["items"] if n["source"] == "review"]
    assert items
    first = items[0]

    # Mark one as read.
    read = await client.patch(f"/api/notifications/{first['id']}/read", headers=headers_a)
    assert read.status_code == 200
    assert read.json()["is_read"] is True

    # 404 + 403 guards.
    missing = await client.patch(
        "/api/notifications/00000000-0000-0000-0000-000000000000/read",
        headers=headers_a,
    )
    assert missing.status_code == 404
    forbidden = await client.patch(
        f"/api/notifications/{first['id']}/read", headers=headers_b
    )
    assert forbidden.status_code == 403

    # read-all flips remaining unread.
    read_all = await client.post("/api/notifications/read-all", headers=headers_a)
    assert read_all.status_code == 200
    assert read_all.json()["updated"] >= 0
    after = await client.get("/api/notifications", headers=headers_a)
    assert after.json()["unread"] == 0


@pytest.mark.asyncio
async def test_notification_type_for_issues_mapping() -> None:
    from app.services.notification_service import notification_type_for_issues

    assert notification_type_for_issues(["critical"]) == "critical"
    assert notification_type_for_issues(["low", "high"]) == "critical"
    assert notification_type_for_issues(["medium", "low"]) == "warning"
    assert notification_type_for_issues(["info"]) == "info"
    assert notification_type_for_issues([]) == "info"


@pytest.mark.asyncio
async def test_notification_unread_only_filter(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "notify_filter", "notify_filter@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    created = await client.post(
        "/api/reviews",
        headers=headers,
        json={"title": "Filter Review", "raw_diff": _DIFF},
    )
    await drain_review_tasks()

    all_items = (await client.get("/api/notifications", headers=headers)).json()
    review_items = [n for n in all_items["items"] if n["source"] == "review"]
    assert review_items
    target = review_items[0]

    await client.patch(f"/api/notifications/{target['id']}/read", headers=headers)

    unread = (
        await client.get("/api/notifications", params={"unread_only": True}, headers=headers)
    ).json()
    assert all(n["is_read"] is False for n in unread["items"])
    assert target["id"] not in {n["id"] for n in unread["items"]}


@pytest.mark.asyncio
async def test_notification_bad_type_falls_back_to_info() -> None:
    from app.services.notification_service import add_notification

    class _FakeSession:
        def __init__(self) -> None:
            self.added: list[Any] = []

        def add(self, obj: Any) -> None:
            self.added.append(obj)

    session = _FakeSession()
    add_notification(
        session,  # type: ignore[arg-type]
        owner_id=UUID("12345678-1234-1234-1234-123456789012"),
        type="explode",
        title="t",
        source="s",
    )
    assert session.added[0].type == "info"
