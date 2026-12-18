"""v0.23.0 pipeline: stage gates, auto flow, versioned release, rollback, team knowledge."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from uuid import UUID

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.services import deployment_runner as deployment_runner_module
from app.services.deployment_runner import drain_deployment_tasks
from app.services.review_runner import drain_review_tasks
from tests.conftest import auth_headers, register_user


@pytest_asyncio.fixture(autouse=True)
async def _cleanup_background_tasks() -> AsyncGenerator[None, None]:
    yield
    await drain_review_tasks()
    await drain_deployment_tasks()


# Vuln diff (same fixture family as the v0.17 suite) so the deterministic
# fallback reviewer returns request_changes with open critical issues.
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


async def _completed_review(
    client: httpx.AsyncClient, headers: dict[str, str], title: str
) -> UUID:
    created = await client.post(
        "/api/reviews", headers=headers, json={"title": title, "raw_diff": _VULN_DIFF}
    )
    assert created.status_code == 201, created.text
    review_id = UUID(created.json()["id"])
    await drain_review_tasks()
    detail = (await client.get(f"/api/reviews/{review_id}", headers=headers)).json()
    assert detail["status"] == "completed"
    return review_id


async def _create_requirement(
    client: httpx.AsyncClient, headers: dict[str, str], title: str
) -> str:
    created = await client.post(
        "/api/requirements",
        headers=headers,
        json={"title": title, "description": "v0.23.0 流水线测试需求"},
    )
    assert created.status_code == 201, created.text
    return created.json()["id"]


# ---------------------------------------------------------------------------
# End-to-end: auto flow -> gate -> human approval -> versioned release -> rollback
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_pipeline_auto_flow_gate_release_and_rollback(
    client: httpx.AsyncClient,
    test_engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Rollback relaunches its pipeline via the module-level session factory.
    factory = async_sessionmaker(
        bind=test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
    monkeypatch.setattr(deployment_runner_module, "async_session_factory", factory)
    # Skip artificial step delays to keep the three pipelines fast.
    monkeypatch.setattr(
        deployment_runner_module,
        "_STEP_DELAYS",
        {name: 0.0 for name in deployment_runner_module._STEP_DELAYS},
    )

    reg = await register_user(client, "pipe_v23_e2e", "pipe_v23_e2e@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    rid = await _create_requirement(client, headers, "积分商城流水线需求")

    # Full auto flow: SDD -> TDD per task -> sandbox/static tests -> review submit.
    auto = await client.post(f"/api/requirements/{rid}/pipeline/auto", headers=headers)
    assert auto.status_code == 200, auto.text
    body = auto.json()
    assert body["decomposed"] is True
    assert body["tasks_processed"] >= 1
    assert body["tasks_completed"] == body["tasks_processed"]
    assert body["tasks_failed"] == 0
    assert body["review_id"]
    assert body["stage"] == "review"
    assert any("送审" in note for note in body["notes"])
    for run in body["test_runs"]:
        assert run["mode"] in ("sandbox", "static_fallback")
        assert run["status"] == "passed"

    # The background review finishes with the deterministic fallback verdict.
    review_id = body["review_id"]
    await drain_review_tasks()
    review_detail = (await client.get(f"/api/reviews/{review_id}", headers=headers)).json()
    assert review_detail["status"] == "completed"
    assert review_detail["verdict"] == "approve"
    assert review_detail["source"] == "pipeline"
    assert review_detail["requirement_id"] == rid

    # Reviews can be filtered by their linked requirement.
    linked = await client.get(
        "/api/reviews", headers=headers, params={"requirement_id": rid}
    )
    assert linked.status_code == 200
    assert str(review_id) in [item["id"] for item in linked.json()["items"]]

    # Gate: tasks/tests/AI review pass, human gate still open.
    gate = await client.get(f"/api/requirements/{rid}/pipeline/gate", headers=headers)
    assert gate.status_code == 200
    gate_body = gate.json()
    statuses = {check["name"]: check["status"] for check in gate_body["checks"]}
    assert statuses["tasks_completed"] == "pass"
    assert statuses["tests_green"] == "pass"
    assert statuses["ai_review"] == "pass"
    assert statuses["human_gate"] == "fail"
    assert gate_body["passed"] is False
    assert gate_body["latest_review"]["review_id"] == str(review_id)

    # Release is blocked while the gate is red.
    blocked = await client.post(
        f"/api/requirements/{rid}/pipeline/release", headers=headers, json={"environment": "dev"}
    )
    assert blocked.status_code == 409
    assert "质量门禁未通过" in blocked.json()["detail"]

    # Human approval clears the gate.
    approved = await client.post(
        f"/api/reviews/{review_id}/manual-review",
        headers=headers,
        json={"verdict": "approved", "comment": "人工复核通过，准予上线"},
    )
    assert approved.status_code == 200
    gate_after = (await client.get(f"/api/requirements/{rid}/pipeline/gate", headers=headers)).json()
    assert gate_after["passed"] is True
    assert gate_after["blockers"] == []

    # Versioned release carries the gate snapshot.
    rel1 = await client.post(
        f"/api/requirements/{rid}/pipeline/release", headers=headers, json={"environment": "dev"}
    )
    assert rel1.status_code == 201, rel1.text
    d1 = rel1.json()
    assert d1["version"] == "v1.0"
    assert d1["requirement_id"] == rid
    assert d1["review_id"] == str(review_id)
    assert d1["gate_summary"]["gate"] == "release"
    assert d1["gate_summary"]["passed"] is True
    assert d1["gate_summary"]["version"] == "v1.0"
    await drain_deployment_tasks()
    assert (
        await client.get(f"/api/deployments/{d1['id']}", headers=headers)
    ).json()["status"] == "succeeded"

    # The requirement itself advanced to the release stage.
    req_detail = (await client.get(f"/api/requirements/{rid}", headers=headers)).json()
    assert req_detail["pipeline_stage"] == "release"
    # Advancing past release is a guided no-op.
    adv = await client.post(f"/api/requirements/{rid}/pipeline/advance", headers=headers)
    assert adv.status_code == 200
    assert adv.json()["advanced"] is False
    assert "发布阶段" in adv.json()["reason"]

    # Second release is v1.1; rolling it back targets v1.0.
    rel2 = await client.post(
        f"/api/requirements/{rid}/pipeline/release", headers=headers, json={"environment": "dev"}
    )
    assert rel2.status_code == 201
    d2 = rel2.json()
    assert d2["version"] == "v1.1"
    await drain_deployment_tasks()
    assert (
        await client.get(f"/api/deployments/{d2['id']}", headers=headers)
    ).json()["status"] == "succeeded"

    rollback = await client.post(f"/api/deployments/{d2['id']}/rollback", headers=headers)
    assert rollback.status_code == 200, rollback.text
    rb = rollback.json()
    assert rb["rolled_back_id"] == d2["id"]
    assert rb["target_version"] == "v1.0"
    assert rb["new_status"] == "pending"

    await drain_deployment_tasks()
    d2_after = (await client.get(f"/api/deployments/{d2['id']}", headers=headers)).json()
    assert d2_after["status"] == "rolled_back"
    new_dep = (await client.get(f"/api/deployments/{rb['new_deployment_id']}", headers=headers)).json()
    assert new_dep["version"] == "v1.0"
    assert new_dep["status"] == "succeeded"
    assert new_dep["gate_summary"]["gate"] == "rollback"
    assert new_dep["gate_summary"]["target_version"] == "v1.0"
    assert new_dep["gate_summary"]["source_deployment_id"] == d2["id"]


# ---------------------------------------------------------------------------
# Gate / advance / submit-review preconditions
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_release_gate_blocked_without_tasks(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "pipe_v23_block", "pipe_v23_block@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    rid = await _create_requirement(client, headers, "未拆解即发布需求")

    gate = await client.get(f"/api/requirements/{rid}/pipeline/gate", headers=headers)
    assert gate.status_code == 200
    gate_body = gate.json()
    assert gate_body["passed"] is False
    names = {check["name"] for check in gate_body["blockers"]}
    assert "tasks_completed" in names
    assert "ai_review" in names
    assert "human_gate" in names
    assert gate_body["latest_review"] is None

    blocked = await client.post(
        f"/api/requirements/{rid}/pipeline/release", headers=headers, json={"environment": "dev"}
    )
    assert blocked.status_code == 409
    assert "质量门禁未通过" in blocked.json()["detail"]

    # Submitting a review without TDD artifacts is rejected with a friendly 409.
    empty = await client.post(f"/api/requirements/{rid}/pipeline/submit-review", headers=headers)
    assert empty.status_code == 409
    assert "没有可送审的 TDD 产物" in empty.json()["detail"]


@pytest.mark.asyncio
async def test_advance_stage_entry_conditions(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "pipe_v23_adv", "pipe_v23_adv@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    rid = await _create_requirement(client, headers, "阶段推进条件需求")

    # requirement -> sdd requires decomposition first.
    first = await client.post(f"/api/requirements/{rid}/pipeline/advance", headers=headers)
    assert first.status_code == 200
    assert first.json()["advanced"] is False
    assert first.json()["stage"] == "requirement"
    assert "SDD" in first.json()["reason"]

    # After decomposition but before TDD artifacts, sdd -> tdd is blocked.
    decomposed = await client.post(f"/api/requirements/{rid}/decompose", headers=headers)
    assert decomposed.status_code == 200
    assert decomposed.json()["requirement"]["pipeline_stage"] == "sdd"
    second = await client.post(f"/api/requirements/{rid}/pipeline/advance", headers=headers)
    assert second.status_code == 200
    assert second.json()["advanced"] is False
    assert second.json()["stage"] == "sdd"
    assert "测试" in second.json()["reason"]

    # Cross-user gate access is not allowed (requirement ownership).
    stranger = await register_user(client, "pipe_v23_stranger", "s@example.com", "Password123!")
    forbidden = await client.get(
        f"/api/requirements/{rid}/pipeline/gate",
        headers=auth_headers(stranger.json()["access_token"]),
    )
    assert forbidden.status_code in (403, 404)


# ---------------------------------------------------------------------------
# Team knowledge base (CRUD + auto-capture + usage bump)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_knowledge_crud_lifecycle_and_isolation(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "kn_v23_owner", "kn_v23_owner@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    created = await client.post(
        "/api/knowledge",
        headers=headers,
        json={
            "k_type": "standard",
            "title": "SQL 必须参数化",
            "content": "任何数据库查询禁止字符串拼接，一律使用参数绑定。",
        },
    )
    assert created.status_code == 201, created.text
    entry = created.json()
    assert entry["source"] == "human"
    assert entry["enabled"] is True
    assert entry["usage_count"] == 0

    lesson = await client.post(
        "/api/knowledge",
        headers=headers,
        json={
            "k_type": "lesson",
            "title": "禁止裸 except",
            "content": "吞掉异常导致线上排障困难，必须记录日志并重抛。",
        },
    )
    assert lesson.status_code == 201

    # Type filter + keyword search.
    by_type = await client.get(
        "/api/knowledge", headers=headers, params={"type": "standard"}
    )
    assert by_type.status_code == 200
    assert [item["id"] for item in by_type.json()["items"]] == [entry["id"]]
    hits = await client.get("/api/knowledge", headers=headers, params={"q": "参数化"})
    assert hits.json()["total"] == 1
    miss = await client.get("/api/knowledge", headers=headers, params={"q": "不存在关键词"})
    assert miss.json()["total"] == 0

    # Update + disable: hidden by default, visible with include_disabled.
    updated = await client.patch(
        f"/api/knowledge/{entry['id']}",
        headers=headers,
        json={"title": "SQL 必须参数化（修订）", "enabled": False},
    )
    assert updated.status_code == 200
    assert updated.json()["title"] == "SQL 必须参数化（修订）"
    assert updated.json()["enabled"] is False
    default_list = await client.get("/api/knowledge", headers=headers)
    assert entry["id"] not in [item["id"] for item in default_list.json()["items"]]
    full_list = await client.get(
        "/api/knowledge", headers=headers, params={"include_disabled": True}
    )
    assert entry["id"] in [item["id"] for item in full_list.json()["items"]]

    # Single fetch + cross-user isolation.
    single = await client.get(f"/api/knowledge/{entry['id']}", headers=headers)
    assert single.status_code == 200
    other = await register_user(client, "kn_v23_other", "kn_v23_other@example.com", "Password123!")
    forbidden = await client.get(
        f"/api/knowledge/{entry['id']}", headers=auth_headers(other.json()["access_token"])
    )
    assert forbidden.status_code == 403

    # Delete removes the entry.
    deleted = await client.delete(f"/api/knowledge/{entry['id']}", headers=headers)
    assert deleted.status_code == 204
    missing = await client.get(f"/api/knowledge/{entry['id']}", headers=headers)
    assert missing.status_code == 404


@pytest.mark.asyncio
async def test_manual_review_rejection_captures_lesson_once(
    client: httpx.AsyncClient,
) -> None:
    reg = await register_user(client, "kn_v23_reject", "kn_v23_reject@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    review_id = await _completed_review(client, headers, "驳回沉淀教训审查")

    rejected = await client.post(
        f"/api/reviews/{review_id}/manual-review",
        headers=headers,
        json={"verdict": "rejected", "comment": "SQL 拼接必须修复，驳回本次上线。"},
    )
    assert rejected.status_code == 200

    lessons = await client.get(
        "/api/knowledge", headers=headers, params={"type": "lesson"}
    )
    captured = [
        item for item in lessons.json()["items"] if item["source"] == "manual_review"
    ]
    assert len(captured) == 1
    assert "人工驳回教训" in captured[0]["title"]
    assert "SQL 拼接必须修复" in captured[0]["content"]
    assert captured[0]["source_ref"]["review_id"] == str(review_id)

    # A second rejection of the same review does not duplicate the lesson.
    again = await client.post(
        f"/api/reviews/{review_id}/manual-review",
        headers=headers,
        json={"verdict": "rejected", "comment": "补充：请补齐参数绑定测试。"},
    )
    assert again.status_code == 200
    lessons_after = await client.get(
        "/api/knowledge", headers=headers, params={"type": "lesson"}
    )
    still = [
        item for item in lessons_after.json()["items"] if item["source"] == "manual_review"
    ]
    assert len(still) == 1


@pytest.mark.asyncio
async def test_decompose_injects_and_bumps_knowledge_usage(
    client: httpx.AsyncClient,
) -> None:
    reg = await register_user(client, "kn_v23_bump", "kn_v23_bump@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    created = await client.post(
        "/api/knowledge",
        headers=headers,
        json={
            "k_type": "pattern",
            "title": "仓库层统一分页模式",
            "content": "列表接口统一使用 offset/limit 分页并返回 total。",
        },
    )
    assert created.status_code == 201
    entry_id = created.json()["id"]

    rid = await _create_requirement(client, headers, "知识注入拆解需求")
    decomposed = await client.post(f"/api/requirements/{rid}/decompose", headers=headers)
    assert decomposed.status_code == 200
    assert len(decomposed.json()["requirement"]["tasks"]) >= 1

    # The injected entry's usage counter was bumped (the "gets stronger" gear).
    after = await client.get(f"/api/knowledge/{entry_id}", headers=headers)
    assert after.status_code == 200
    assert after.json()["usage_count"] >= 1
