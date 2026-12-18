"""v0.26.0 Builder (Trae-style): one-shot requirement TDD tree write tests."""

from __future__ import annotations

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select

from app.models.requirement import Requirement, RequirementTask
from app.models.workspace import WorkspaceFile
from tests.conftest import auth_headers, register_user


async def _create_requirement_with_tasks(
    client: httpx.AsyncClient,
    db_session: Any,
    token: str,
    *,
    owner_user_id: str,
    title: str,
    tasks: list[dict[str, Any]],
) -> Requirement:
    """Create a requirement via API + tasks directly in DB (bypasses the
    decomposition LLM). Each task dict: title / language / implementation_code
    / test_code (impl & test default to None)."""
    resp = await client.post(
        "/api/requirements",
        json={"title": title, "description": "Builder 落盘测试需求"},
        headers=auth_headers(token),
    )
    assert resp.status_code == 201
    req_id = resp.json()["id"]

    for index, spec in enumerate(tasks, start=1):
        db_session.add(
            RequirementTask(
                requirement_id=uuid.UUID(req_id),
                owner_id=uuid.UUID(owner_user_id),
                order_index=spec.get("order_index", index),
                title=spec["title"],
                description="",
                acceptance_criteria=[],
                language=spec.get("language", "python"),
                status="pending",
                implementation_code=spec.get("implementation_code"),
                test_code=spec.get("test_code"),
            )
        )
    await db_session.commit()
    return (
        await db_session.execute(select(Requirement).where(Requirement.id == uuid.UUID(req_id)))
    ).scalar_one()


async def _workspace_rows(db_session: Any, owner_id: uuid.UUID) -> list[WorkspaceFile]:
    # populate_existing：绕过 identity map，读到 app 会话提交后的最新内容
    return list(
        (
            await db_session.execute(
                select(WorkspaceFile)
                .where(WorkspaceFile.owner_id == owner_id)
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .all()
    )


@pytest.mark.asyncio
async def test_builder_writes_requirement_tree(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """A requirement's whole TDD output lands as a real directory tree
    (``{root}/src`` + ``{root}/tests``), ordered, multi-language, 201."""
    reg_a = await register_user(client, "buildera", "buildera@example.com", "Passw0rd!123")
    token_a = reg_a.json()["access_token"]
    user_a_id = reg_a.json()["user"]["id"]

    requirement = await _create_requirement_with_tasks(
        client,
        db_session,
        token_a,
        owner_user_id=user_a_id,
        title="用户登录系统",
        tasks=[
            {
                "title": "Implement Login API",
                "language": "python",
                "implementation_code": "def login():\n    return 'ok'\n",
                "test_code": "def test_login():\n    assert login() == 'ok'\n",
            },
            {
                "title": "Login Form Component",
                "language": "typescript",
                "implementation_code": "export const LoginForm = () => null;\n",
                "test_code": "test('renders', () => {});\n",
            },
        ],
    )

    resp = await client.post(
        "/api/workspace/builder/write",
        json={"requirement_id": str(requirement.id), "slot": "both"},
        headers=auth_headers(token_a),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["requirement_id"] == str(requirement.id)
    assert body["written"] == 4
    assert body["skipped"] == 0
    assert len(body["files"]) == 4

    by_key = {(f["path"], f["filename"]): f for f in body["files"]}
    # 真实目录树：需求标题 snake 化为根目录（中文保留），src / tests 子目录
    root = "用户登录系统"
    assert (f"{root}/src", "task1_implement_login_api.py") in by_key
    assert (f"{root}/tests", "test_task1_implement_login_api.py") in by_key
    assert (f"{root}/src", "task2_login_form_component.ts") in by_key
    assert (f"{root}/tests", "test_task2_login_form_component.ts") in by_key
    # 内容与 language 落位正确
    assert by_key[(f"{root}/src", "task1_implement_login_api.py")]["content"].startswith(
        "def login"
    )
    assert by_key[(f"{root}/src", "task2_login_form_component.ts")]["language"] == "typescript"

    rows = await _workspace_rows(db_session, uuid.UUID(user_a_id))
    assert len(rows) == 4


@pytest.mark.asyncio
async def test_builder_upsert_and_flat_path_migration(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """Re-running upserts in place (no row growth, content refreshes) and an
    earlier flat single-task import gets migrated onto the tree path."""
    reg_a = await register_user(client, "builderb", "builderb@example.com", "Passw0rd!123")
    token_a = reg_a.json()["access_token"]
    user_a_id = reg_a.json()["user"]["id"]
    user_a = uuid.UUID(user_a_id)

    requirement = await _create_requirement_with_tasks(
        client,
        db_session,
        token_a,
        owner_user_id=user_a_id,
        title="builder-demo",
        tasks=[
            {
                "title": "Write Parser",
                "implementation_code": "def parse():\n    return 1\n",
                "test_code": "def test_parse():\n    assert parse() == 1\n",
            },
        ],
    )
    task = (
        await db_session.execute(
            select(RequirementTask).where(RequirementTask.requirement_id == requirement.id)
        )
    ).scalar_one()

    # 先走旧的单任务平铺导入（path = 根目录）
    resp_flat = await client.post(
        f"/api/workspace/files/import-task/{task.id}",
        json={"slot": "both"},
        headers=auth_headers(token_a),
    )
    assert resp_flat.status_code == 201
    flat_files = {(f["path"], f["filename"]): f for f in resp_flat.json()["files"]}
    assert ("", "task1_write_parser.py") in flat_files

    # Builder 写入：平铺文件被迁入目录树（同 task 同 slot 复用行，不新增）
    resp = await client.post(
        "/api/workspace/builder/write",
        json={"requirement_id": str(requirement.id)},
        headers=auth_headers(token_a),
    )
    assert resp.status_code == 201
    assert resp.json()["written"] == 2

    tree_files = {(f["path"], f["filename"]): f for f in resp.json()["files"]}
    impl = tree_files[("builder_demo/src", "task1_write_parser.py")]
    assert impl["id"] == flat_files[("", "task1_write_parser.py")]["id"]
    assert impl["content"].startswith("def parse")

    rows = await _workspace_rows(db_session, user_a)
    assert len(rows) == 2  # upsert 未增长
    total = (
        await db_session.execute(
            select(func.count()).select_from(WorkspaceFile).where(WorkspaceFile.owner_id == user_a)
        )
    ).scalar_one()
    assert total == 2

    # 任务产物更新后再次 builder 写入 -> 原地刷新内容，行数不变
    task.implementation_code = "def parse():\n    return 2\n"
    db_session.add(task)
    await db_session.commit()

    resp2 = await client.post(
        "/api/workspace/builder/write",
        json={"requirement_id": str(requirement.id)},
        headers=auth_headers(token_a),
    )
    assert resp2.status_code == 201
    assert resp2.json()["written"] == 2
    rows2 = await _workspace_rows(db_session, user_a)
    assert len(rows2) == 2
    impl_row = next(r for r in rows2 if r.source_type == "tdd_impl")
    assert "return 2" in impl_row.content


@pytest.mark.asyncio
async def test_builder_skips_partial_slots_and_isolation(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """Empty slots are counted as skipped (not fatal); foreign requirements
    403/404; slot filtering works; requirement without tasks 409."""
    reg_a = await register_user(client, "builderc", "builderc@example.com", "Passw0rd!123")
    reg_b = await register_user(client, "builderd", "builderd@example.com", "Passw0rd!123")
    token_a = reg_a.json()["access_token"]
    token_b = reg_b.json()["access_token"]
    user_a_id = reg_a.json()["user"]["id"]

    requirement = await _create_requirement_with_tasks(
        client,
        db_session,
        token_a,
        owner_user_id=user_a_id,
        title="partial",
        tasks=[
            {
                "title": "Only Impl",
                "implementation_code": "print('impl only')\n",
                # 无 test_code
            },
        ],
    )

    # 1. slot=both：impl 写入、test 空缺计入 skipped（批量场景非致命）
    resp = await client.post(
        "/api/workspace/builder/write",
        json={"requirement_id": str(requirement.id), "slot": "both"},
        headers=auth_headers(token_a),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["written"] == 1
    assert body["skipped"] == 1

    # 2. slot=implementation：只写实现，无空缺计数
    resp_impl = await client.post(
        "/api/workspace/builder/write",
        json={"requirement_id": str(requirement.id), "slot": "implementation"},
        headers=auth_headers(token_a),
    )
    assert resp_impl.status_code == 201
    assert resp_impl.json()["written"] == 1
    assert resp_impl.json()["skipped"] == 0

    # 3. slot=test：唯一实现型任务全部空缺 -> written=0 skipped=1
    resp_test = await client.post(
        "/api/workspace/builder/write",
        json={"requirement_id": str(requirement.id), "slot": "test"},
        headers=auth_headers(token_a),
    )
    assert resp_test.status_code == 201
    assert resp_test.json()["written"] == 0
    assert resp_test.json()["skipped"] == 1

    # 4. 他人（B）无权限构建 A 的需求 -> 403
    resp_b = await client.post(
        "/api/workspace/builder/write",
        json={"requirement_id": str(requirement.id)},
        headers=auth_headers(token_b),
    )
    assert resp_b.status_code == 403

    # 5. 匿名 -> 401；不存在 -> 404
    resp_anon = await client.post("/api/workspace/builder/write", json={"requirement_id": str(requirement.id)})
    assert resp_anon.status_code == 401
    resp_missing = await client.post(
        "/api/workspace/builder/write",
        json={"requirement_id": str(uuid.uuid4())},
        headers=auth_headers(token_a),
    )
    assert resp_missing.status_code == 404

    # 6. 未拆解任务的需求 -> 409
    resp_req = await client.post(
        "/api/requirements",
        json={"title": "empty req", "description": "no tasks"},
        headers=auth_headers(token_a),
    )
    resp_empty = await client.post(
        "/api/workspace/builder/write",
        json={"requirement_id": resp_req.json()["id"]},
        headers=auth_headers(token_a),
    )
    assert resp_empty.status_code == 409
