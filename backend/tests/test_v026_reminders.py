"""v0.26.0 notification center upgrade (WorkBuddy parity) tests.

Covers: due-task reminders (overdue / due-today, closed tasks skipped),
requirement completion milestones, source dedup idempotency, cross-user
isolation, and pipeline stage advancement notices.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select

from app.db.base import utcnow
from app.models.notification import Notification
from app.models.requirement import Requirement, RequirementTask
from app.services.reminder_service import notify_stage_advanced
from tests.conftest import auth_headers, register_user


def _today() -> date:
    # 与服务端同一时钟基准（UTC），避免本地时区在凌晨边界翻转
    return utcnow().date()


async def _create_requirement(
    client: httpx.AsyncClient,
    token: str,
    *,
    title: str = "用户系统",
) -> str:
    resp = await client.post(
        "/api/requirements",
        json={"title": title, "description": "登录注册与鉴权"},
        headers=auth_headers(token),
    )
    assert resp.status_code == 201
    return resp.json()["id"]


async def _insert_task(
    db_session: Any,
    *,
    requirement_id: str,
    owner_user_id: str,
    title: str,
    assignee_id: str | None,
    due_date: date | None,
    status: str = "pending",
) -> RequirementTask:
    task = RequirementTask(
        requirement_id=uuid.UUID(requirement_id),
        owner_id=uuid.UUID(owner_user_id),
        order_index=0,
        title=title,
        description="",
        acceptance_criteria=[],
        status=status,
        assignee_id=uuid.UUID(assignee_id) if assignee_id else None,
        due_date=due_date,
    )
    db_session.add(task)
    await db_session.commit()
    await db_session.refresh(task)
    return task


async def _list_notifications(
    client: httpx.AsyncClient, token: str
) -> dict[str, Any]:
    resp = await client.get("/api/notifications", headers=auth_headers(token))
    assert resp.status_code == 200
    return resp.json()


@pytest.mark.asyncio
async def test_due_task_reminders_scan(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """Overdue / due-today tasks notify the assignee via the list poll;
    closed or undated tasks stay silent; scans are idempotent and isolated."""
    reg_a = await register_user(client, "assigneea", "assigneea@example.com", "Passw0rd!123")
    reg_b = await register_user(client, "quietb", "quietb@example.com", "Passw0rd!123")
    token_a = reg_a.json()["access_token"]
    token_b = reg_b.json()["access_token"]
    user_a_id = reg_a.json()["user"]["id"]

    req_id = await _create_requirement(client, token_a)

    today = _today()
    await _insert_task(
        db_session,
        requirement_id=req_id,
        owner_user_id=user_a_id,
        title="实现登录接口",
        assignee_id=user_a_id,
        due_date=today - timedelta(days=1),
    )
    await _insert_task(
        db_session,
        requirement_id=req_id,
        owner_user_id=user_a_id,
        title="编写单元测试",
        assignee_id=user_a_id,
        due_date=today,
    )
    await _insert_task(
        db_session,
        requirement_id=req_id,
        owner_user_id=user_a_id,
        title="已完成任务",
        assignee_id=user_a_id,
        due_date=today - timedelta(days=5),
        status="completed",
    )
    await _insert_task(
        db_session,
        requirement_id=req_id,
        owner_user_id=user_a_id,
        title="无截止日任务",
        assignee_id=user_a_id,
        due_date=None,
    )

    # 首次 GET：铃铛轮询触发幂等扫描 → 2 条到期提醒（逾期 + 今日）
    data = await _list_notifications(client, token_a)
    assert data["total"] == 2
    assert data["unread"] == 2
    titles = {item["title"] for item in data["items"]}
    assert "任务已逾期：实现登录接口" in titles
    assert "任务今日到期：编写单元测试" in titles
    assert all(item["type"] == "warning" for item in data["items"])
    assert all(item["source"].startswith("task_due:") for item in data["items"])
    for item in data["items"]:
        assert item["body"].startswith("截止 ")

    # 二次 GET：幂等去重，不新增
    data_again = await _list_notifications(client, token_a)
    assert data_again["total"] == 2

    # 他人 B 的通知中心不包含 A 的提醒
    data_b = await _list_notifications(client, token_b)
    assert data_b["total"] == 0
    assert data_b["unread"] == 0

    # 标记已读后角标清零（unread 数口径）
    item_id = data["items"][0]["id"]
    resp_read = await client.patch(
        f"/api/notifications/{item_id}/read", headers=auth_headers(token_a)
    )
    assert resp_read.status_code == 200
    data_read = await _list_notifications(client, token_a)
    assert data_read["unread"] == 1


@pytest.mark.asyncio
async def test_requirement_completion_milestone(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """All tasks completed -> milestone notification for the owner (deduped);
    partially completed requirements stay silent."""
    reg_a = await register_user(client, "milea", "milea@example.com", "Passw0rd!123")
    reg_b = await register_user(client, "mileb", "mileb@example.com", "Passw0rd!123")
    token_a = reg_a.json()["access_token"]
    token_b = reg_b.json()["access_token"]
    user_a_id = reg_a.json()["user"]["id"]
    user_b_id = reg_b.json()["user"]["id"]

    # A：全部完成 -> 触发里程碑
    req_full = await _create_requirement(client, token_a, title="支付模块")
    await _insert_task(
        db_session, requirement_id=req_full, owner_user_id=user_a_id,
        title="任务一", assignee_id=None, due_date=None, status="completed",
    )
    await _insert_task(
        db_session, requirement_id=req_full, owner_user_id=user_a_id,
        title="任务二", assignee_id=user_a_id, due_date=None, status="completed",
    )

    # A：部分完成 -> 不触发
    req_partial = await _create_requirement(client, token_a, title="报表模块")
    await _insert_task(
        db_session, requirement_id=req_partial, owner_user_id=user_a_id,
        title="任务三", assignee_id=None, due_date=None, status="completed",
    )
    await _insert_task(
        db_session, requirement_id=req_partial, owner_user_id=user_a_id,
        title="任务四", assignee_id=None, due_date=None, status="pending",
    )

    data = await _list_notifications(client, token_a)
    assert data["total"] == 1
    item = data["items"][0]
    assert item["title"] == "里程碑达成：支付模块"
    assert item["type"] == "success"
    assert item["source"].startswith("req_milestone:")
    assert "2 个任务全部完成" in item["body"]

    # 幂等：二次扫描不新增
    data_again = await _list_notifications(client, token_a)
    assert data_again["total"] == 1

    # B 的需求与 A 隔离
    data_b = await _list_notifications(client, token_b)
    assert data_b["total"] == 0


@pytest.mark.asyncio
async def test_stage_advancement_notification_dedup(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """notify_stage_advanced creates one notice per (requirement, stage)."""
    reg_a = await register_user(client, "stagea", "stagea@example.com", "Passw0rd!123")
    token_a = reg_a.json()["access_token"]
    user_a_id = reg_a.json()["user"]["id"]

    req_id = await _create_requirement(client, token_a, title="推荐系统")
    requirement = (
        await db_session.execute(
            select(Requirement).where(Requirement.id == uuid.UUID(req_id))
        )
    ).scalar_one()

    requirement.pipeline_stage = "sdd"
    await db_session.commit()

    created = await notify_stage_advanced(db_session, requirement)
    assert created is True

    rows = (
        (
            await db_session.execute(
                select(Notification).where(Notification.owner_id == uuid.UUID(user_a_id))
            )
        )
        .scalars()
        .all()
    )
    assert len(rows) == 1
    note = rows[0]
    assert note.title == "管道推进：推荐系统"
    assert note.type == "info"
    assert note.source == f"stage:{req_id}:sdd"
    assert "设计拆解" in note.body  # stage_label 中文映射

    # 同一阶段重复通知 -> 去重静默
    created_again = await notify_stage_advanced(db_session, requirement)
    assert created_again is False

    # 推进到下一阶段 -> 新通知
    requirement.pipeline_stage = "tdd"
    await db_session.commit()
    created_next = await notify_stage_advanced(db_session, requirement)
    assert created_next is True
    rows2 = (
        (
            await db_session.execute(
                select(Notification).where(Notification.owner_id == uuid.UUID(user_a_id))
            )
        )
        .scalars()
        .all()
    )
    assert len(rows2) == 2
    sources = {r.source for r in rows2}
    assert f"stage:{req_id}:sdd" in sources
    assert f"stage:{req_id}:tdd" in sources
