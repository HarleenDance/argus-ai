"""v0.24.0 coverage gate: sandbox line coverage, task write-back, gate check."""

from __future__ import annotations

from uuid import UUID

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.requirement import Requirement, RequirementTask
from app.models.user import User
from app.services import pipeline_service
from app.services.sandbox_service import run_tdd_suite
from tests.conftest import auth_headers, register_user

# 6 executable statements; the failing branch (line 4) and unused_helper's
# body (line 8) stay uncovered when only the passing path is exercised.
_IMPL_PARTIAL = (
    "def grade(score):\n"
    "    if score >= 60:\n"
    '        return "pass"\n'
    '    return "fail"\n'
    "\n"
    "\n"
    "def unused_helper():\n"
    "    return 42\n"
)

_TEST_PARTIAL = (
    "from impl import grade\n"
    "\n"
    "\n"
    "def test_grade_pass():\n"
    '    assert grade(90) == "pass"\n'
)

_TEST_FULL = (
    "from impl import grade, unused_helper\n"
    "\n"
    "\n"
    "def test_all_paths():\n"
    '    assert grade(90) == "pass"\n'
    '    assert grade(30) == "fail"\n'
    "    assert unused_helper() == 42\n"
)


@pytest.mark.asyncio
async def test_sandbox_measures_partial_and_full_coverage() -> None:
    """The sys.settrace runner reports a fractional number for uncovered
    branches and 100% when every statement is exercised."""
    partial = await run_tdd_suite(_TEST_PARTIAL, _IMPL_PARTIAL, user_id=None)
    assert partial.mode == "executed"
    assert partial.status == "passed"
    assert partial.coverage_percent is not None
    # 4 of 6 statement lines covered (def lines run at import, failing branch
    # and unused helper body never execute).
    assert 50.0 < partial.coverage_percent < 100.0

    full = await run_tdd_suite(_TEST_FULL, _IMPL_PARTIAL, user_id=None)
    assert full.mode == "executed"
    assert full.status == "passed"
    assert full.coverage_percent == 100.0

    # Setup failures (non-compiling tests) never invent a coverage number.
    broken = await run_tdd_suite("def broken(:\n    pass\n", _IMPL_PARTIAL, user_id=None)
    assert broken.mode == "fallback"
    assert broken.coverage_percent is None


async def _user_id(db: AsyncSession, username: str) -> UUID:
    row = (await db.execute(select(User).where(User.username == username))).scalar_one()
    return row.id


async def _create_task_row(
    db: AsyncSession,
    owner_id: UUID,
    *,
    title: str,
    coverage: float | None,
    test_status: str = "passed",
    task_status: str = "completed",
) -> Requirement:
    requirement = Requirement(
        title=f"覆盖率需求 {title}",
        description="v0.24.0 覆盖率门禁测试",
        owner_id=owner_id,
    )
    db.add(requirement)
    await db.flush()
    db.add(
        RequirementTask(
            requirement_id=requirement.id,
            owner_id=owner_id,
            order_index=0,
            title=title,
            description="",
            acceptance_criteria=["覆盖验收标准"],
            priority="medium",
            language="python",
            status=task_status,
            test_code=_TEST_PARTIAL,
            implementation_code=_IMPL_PARTIAL,
            last_test_status=test_status,
            last_coverage_percent=coverage,
        )
    )
    await db.commit()
    return requirement


@pytest.mark.asyncio
async def test_run_tests_endpoint_persists_coverage(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """POST run-tests writes the sandbox-measured coverage onto the task row."""
    reg = await register_user(client, "cov_user", "cov@example.com", "Password123!")
    assert reg.status_code == 201, reg.text
    headers = auth_headers(reg.json()["access_token"])
    uid = await _user_id(db_session, "cov_user")

    requirement = await _create_task_row(db_session, uid, title="覆盖率回写", coverage=None, task_status="code_generated")
    task = (
        await db_session.execute(
            select(RequirementTask).where(RequirementTask.requirement_id == requirement.id)
        )
    ).scalar_one()

    resp = await client.post(f"/api/requirements/tasks/{task.id}/run-tests", headers=headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "completed"
    assert body["last_test_status"] == "passed"
    assert body["last_coverage_percent"] is not None
    assert 0.0 <= body["last_coverage_percent"] <= 100.0

    await db_session.refresh(task)
    assert task.last_coverage_percent is not None
    assert 0.0 <= task.last_coverage_percent <= 100.0


@pytest.mark.asyncio
async def test_gate_coverage_check_pass_fail_warn(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """Coverage check: below threshold blocks, above passes, missing data warns."""
    reg = await register_user(client, "cov_gate_user", "cov_gate@example.com", "Password123!")
    assert reg.status_code == 201
    uid = await _user_id(db_session, "cov_gate_user")

    # Fail: 25% average is below the 60% default threshold.
    req_low = await _create_task_row(db_session, uid, title="低覆盖", coverage=25.0)
    report = await pipeline_service.evaluate_gate(db_session, req_low)
    statuses = {c["name"]: c for c in report["checks"]}
    assert statuses["coverage"]["status"] == "fail"
    assert any(b["name"] == "coverage" for b in report["blockers"])
    assert report["passed"] is False

    # Pass: 80% average clears the threshold.
    req_high = await _create_task_row(db_session, uid, title="高覆盖", coverage=80.0)
    report = await pipeline_service.evaluate_gate(db_session, req_high)
    statuses = {c["name"]: c for c in report["checks"]}
    assert statuses["coverage"]["status"] == "pass"
    assert all(b["name"] != "coverage" for b in report["blockers"])

    # Warn: no measurement (static fallback / never executed) is advisory only.
    req_none = await _create_task_row(db_session, uid, title="无覆盖", coverage=None)
    report = await pipeline_service.evaluate_gate(db_session, req_none)
    statuses = {c["name"]: c for c in report["checks"]}
    assert statuses["coverage"]["status"] == "warn"
    assert all(b["name"] != "coverage" for b in report["blockers"])
