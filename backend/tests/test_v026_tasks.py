"""v0.26.0 task assignment / due date / my-tasks (WorkBuddy-style) tests."""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select

from app.models.requirement import Requirement, RequirementTask
from tests.conftest import auth_headers, register_user


async def _create_task_for(
    client: httpx.AsyncClient,
    db_session: Any,
    token: str,
    *,
    owner_user_id: str,
    title: str = "实现登录接口",
) -> tuple[RequirementTask, Requirement]:
    """Create a requirement via API + one task directly in DB (bypasses the
    decomposition LLM) owned by the given user."""
    resp = await client.post(
        "/api/requirements",
        json={"title": "用户系统", "description": "登录注册与鉴权"},
        headers=auth_headers(token),
    )
    assert resp.status_code == 201
    req_id = resp.json()["id"]

    task = RequirementTask(
        requirement_id=uuid.UUID(req_id),
        owner_id=uuid.UUID(owner_user_id),
        order_index=0,
        title=title,
        description="",
        acceptance_criteria=[],
        status="pending",
    )
    db_session.add(task)
    await db_session.commit()
    await db_session.refresh(task)
    requirement = (
        await db_session.execute(
            select(Requirement).where(Requirement.id == uuid.UUID(req_id))
        )
    ).scalar_one()
    return task, requirement


@pytest.mark.asyncio
async def test_task_assignment_and_my_tasks_flow(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """Owner assigns a task with due date; the assignee sees it in「我的待办」
    and may transition its status; other users stay isolated."""
    reg_a = await register_user(client, "ownera", "ownera@example.com", "Passw0rd!123")
    reg_b = await register_user(client, "assigneeb", "assigneeb@example.com", "Passw0rd!123")
    reg_c = await register_user(client, "outsiderc", "outsiderc@example.com", "Passw0rd!123")
    token_a = reg_a.json()["access_token"]
    token_b = reg_b.json()["access_token"]
    token_c = reg_c.json()["access_token"]
    user_b_id = reg_b.json()["user"]["id"]

    task, requirement = await _create_task_for(
        client, db_session, token_a, owner_user_id=reg_a.json()["user"]["id"]
    )
    headers_a = auth_headers(token_a)

    # 1. 分配给不存在的用户 -> 404（按 id 与按用户名两种引用方式）
    resp_bad = await client.patch(
        f"/api/requirements/tasks/{task.id}",
        json={"assignee_id": str(uuid.uuid4())},
        headers=headers_a,
    )
    assert resp_bad.status_code == 404
    resp_bad_name = await client.patch(
        f"/api/requirements/tasks/{task.id}",
        json={"assignee_username": "no_such_user"},
        headers=headers_a,
    )
    assert resp_bad_name.status_code == 404

    # 1b. 按用户名分配（普通用户无账号列表权限的引用方式）
    resp_by_name = await client.patch(
        f"/api/requirements/tasks/{task.id}",
        json={"assignee_username": "assigneeb"},
        headers=headers_a,
    )
    assert resp_by_name.status_code == 200
    assert resp_by_name.json()["assignee_id"] == user_b_id
    # 清空后走正式分配 + 截止日
    await client.patch(
        f"/api/requirements/tasks/{task.id}",
        json={"assignee_id": None},
        headers=headers_a,
    )

    # 2. 正常分配 + 截止日（昨天 -> overdue）
    overdue = (date.today() - timedelta(days=1)).isoformat()
    resp = await client.patch(
        f"/api/requirements/tasks/{task.id}",
        json={"assignee_id": user_b_id, "due_date": overdue},
        headers=headers_a,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["assignee_id"] == user_b_id
    assert body["assignee_username"] == "assigneeb"
    assert body["due_date"] == overdue
    # 状态未传 -> 未被改动
    assert body["status"] == "pending"

    # 3. B 的「我的待办」可见（含需求标题与 owner 用户名、逾期标记）
    resp_b = await client.get("/api/requirements/my-tasks", headers=auth_headers(token_b))
    assert resp_b.status_code == 200
    my_tasks = resp_b.json()
    assert my_tasks["total"] == 1
    item = my_tasks["items"][0]
    assert item["title"] == "实现登录接口"
    assert item["requirement_title"] == "用户系统"
    assert item["owner_username"] == "ownera"
    assert item["is_overdue"] is True

    # 4. 他人（C）看不到 B 的待办；C 自身待办为空
    resp_c = await client.get("/api/requirements/my-tasks", headers=auth_headers(token_c))
    assert resp_c.status_code == 200
    assert resp_c.json()["total"] == 0

    # 5. assignee B 可以改任务状态（协作者权限）
    resp_b_patch = await client.patch(
        f"/api/requirements/tasks/{task.id}",
        json={"status": "completed"},
        headers=auth_headers(token_b),
    )
    assert resp_b_patch.status_code == 200
    assert resp_b_patch.json()["status"] == "completed"

    # 6. include_done=False 时已完成的任务不再出现在待办
    resp_b2 = await client.get("/api/requirements/my-tasks", headers=auth_headers(token_b))
    assert resp_b2.json()["total"] == 0
    resp_b3 = await client.get(
        "/api/requirements/my-tasks?include_done=true", headers=auth_headers(token_b)
    )
    assert resp_b3.json()["total"] == 1

    # 7. 显式 null 清空分配与截止日（owner 操作）
    resp_clear = await client.patch(
        f"/api/requirements/tasks/{task.id}",
        json={"assignee_id": None, "due_date": None},
        headers=headers_a,
    )
    assert resp_clear.status_code == 200
    assert resp_clear.json()["assignee_id"] is None
    assert resp_clear.json()["due_date"] is None

    # 8. 无关用户 C 仍然 403
    resp_c_patch = await client.patch(
        f"/api/requirements/tasks/{task.id}",
        json={"status": "pending"},
        headers=auth_headers(token_c),
    )
    assert resp_c_patch.status_code == 403


@pytest.mark.asyncio
async def test_task_update_empty_payload_and_detail_visibility(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """Empty PATCH is a no-op; the assignee can also read task detail."""
    reg_a = await register_user(client, "ownera2", "ownera2@example.com", "Passw0rd!123")
    reg_b = await register_user(client, "assigneeb2", "assigneeb2@example.com", "Passw0rd!123")
    token_a = reg_a.json()["access_token"]
    token_b = reg_b.json()["access_token"]
    user_b_id = reg_b.json()["user"]["id"]

    task, _req = await _create_task_for(
        client,
        db_session,
        token_a,
        owner_user_id=reg_a.json()["user"]["id"],
        title="编写单元测试",
    )

    await client.patch(
        f"/api/requirements/tasks/{task.id}",
        json={"assignee_id": user_b_id},
        headers=auth_headers(token_a),
    )

    # 空载荷 -> no-op 200（不改动状态）
    resp_empty = await client.patch(
        f"/api/requirements/tasks/{task.id}",
        json={},
        headers=auth_headers(token_a),
    )
    assert resp_empty.status_code == 200
    assert resp_empty.json()["status"] == "pending"

    # assignee 可以读任务详情（v0.26.0 放行）
    resp_get = await client.get(
        f"/api/requirements/tasks/{task.id}", headers=auth_headers(token_b)
    )
    assert resp_get.status_code == 200
    assert resp_get.json()["assignee_username"] == "assigneeb2"

    # 需求详情带 assignee_username（owner 视角）
    resp_detail = await client.get(
        f"/api/requirements/{task.requirement_id}", headers=auth_headers(token_a)
    )
    assert resp_detail.status_code == 200
    task_items = resp_detail.json()["tasks"]
    assert len(task_items) == 1
    assert task_items[0]["assignee_username"] == "assigneeb2"
