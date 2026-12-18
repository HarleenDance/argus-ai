"""v0.24.0 auto-heal: failure sedimentation, failure-aware repair, resubmission."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.client import llm
from app.models.rag import RagChunk
from app.models.requirement import Requirement, RequirementTask
from app.models.review import Review
from app.models.user import User
from app.services.review_runner import drain_review_tasks
from tests.conftest import auth_headers, register_user

# A runnable sandbox pair. The initial implementation is deliberately wrong
# (always "fail") so the first run fails; the "healed" implementation the fake
# LLM returns makes the suite green.
_TEST_CODE = (
    "from impl import grade\n"
    "\n"
    "\n"
    "def test_grade_pass():\n"
    '    assert grade(90) == "pass"\n'
)

_IMPL_BROKEN = 'def grade(score):\n    return "fail"\n'

_IMPL_FIXED = 'def grade(score):\n    return "pass" if score >= 60 else "fail"\n'


@pytest_asyncio.fixture(autouse=True)
async def _cleanup_background_tasks() -> AsyncGenerator[None, None]:
    yield
    await drain_review_tasks()


async def _user_id(db: AsyncSession, username: str) -> UUID:
    row = (await db.execute(select(User).where(User.username == username))).scalar_one()
    return row.id


async def _seed_failed_task(db: AsyncSession, owner_id: UUID, *, title: str) -> RequirementTask:
    requirement = Requirement(
        title=f"自愈需求 {title}",
        description="v0.24.0 自愈回路测试",
        owner_id=owner_id,
    )
    db.add(requirement)
    await db.flush()
    task = RequirementTask(
        requirement_id=requirement.id,
        owner_id=owner_id,
        order_index=0,
        title=title,
        description="",
        acceptance_criteria=["及格判定正确"],
        priority="medium",
        language="python",
        status="code_generated",
        test_code=_TEST_CODE,
        implementation_code=_IMPL_BROKEN,
        last_test_status="not_run",
    )
    db.add(task)
    await db.commit()
    return task


@pytest.mark.asyncio
async def test_failure_sediments_into_rag_and_heal_succeeds(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """run-tests failure upserts a tdd_failure lesson; auto-heal regenerates
    the implementation against the failing output and turns the suite green."""

    async def _no_embed(texts, **kwargs):
        return None

    monkeypatch.setattr(llm, "embed_texts", _no_embed)

    captured_prompts: list[str] = []

    async def _fake_chat_structured(*, messages, response_model, **kwargs):
        system = messages[0]["content"] if messages else ""
        user = messages[-1]["content"] if messages else ""
        captured_prompts.append(f"{system}\n{user}")
        # Emulate LLMStructuredResult: the route only reads .data.implementation_code.
        return SimpleNamespace(
            data=response_model(
                implementation_code=_IMPL_FIXED,
                notes="targeted fix for the failing assertion",
            )
        )

    monkeypatch.setattr(llm, "chat_structured", _fake_chat_structured)

    reg = await register_user(client, "heal_user", "heal@example.com", "Password123!")
    assert reg.status_code == 201, reg.text
    headers = auth_headers(reg.json()["access_token"])
    uid = await _user_id(db_session, "heal_user")

    task = await _seed_failed_task(db_session, uid, title="及格判定")

    # 1) Real failing run -> failure lesson is indexed.
    run = await client.post(f"/api/requirements/tasks/{task.id}/run-tests", headers=headers)
    assert run.status_code == 200, run.text
    assert run.json()["last_test_status"] == "failed"

    lesson = (
        await db_session.execute(
            select(RagChunk).where(
                RagChunk.source_type == "tdd_failure", RagChunk.source_id == str(task.id)
            )
        )
    ).scalar_one_or_none()
    assert lesson is not None
    assert "及格判定" in lesson.title
    assert "FAILED" in (lesson.content or "")

    # 2) Auto-heal: regeneration sees the failing output, tests turn green.
    heal = await client.post(f"/api/requirements/tasks/{task.id}/auto-heal", headers=headers)
    assert heal.status_code == 200, heal.text
    body = heal.json()
    assert body["healed"] is True
    assert body["status"] == "passed"
    assert body["mode"] == "sandbox"
    assert body["coverage_percent"] is not None
    assert body["resubmitted"] is False  # requirement was never reviewed before
    assert any("未送审" in note for note in body["notes"])

    # The repair prompt must carry the failing output (failure-awareness).
    assert any("FAILED" in prompt for prompt in captured_prompts)
    assert any("最近一次测试失败输出" in prompt for prompt in captured_prompts)

    await db_session.refresh(task)
    assert task.implementation_code == _IMPL_FIXED.strip()
    assert task.status == "completed"
    assert task.last_test_status == "passed"

    # 3) Healing a task without a failure record is rejected.
    again = await client.post(f"/api/requirements/tasks/{task.id}/auto-heal", headers=headers)
    assert again.status_code == 409
    assert "没有失败记录" in again.json()["detail"]


@pytest.mark.asyncio
async def test_auto_heal_resubmits_review_after_success(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When the requirement was reviewed before, a successful heal relaunches
    a linked AI review (fix -> retest -> re-review continuity)."""

    async def _no_embed(texts, **kwargs):
        return None

    monkeypatch.setattr(llm, "embed_texts", _no_embed)

    async def _fake_chat_structured(*, response_model, **kwargs):
        return SimpleNamespace(data=response_model(implementation_code=_IMPL_FIXED, notes="fixed"))

    monkeypatch.setattr(llm, "chat_structured", _fake_chat_structured)

    reg = await register_user(client, "heal_resub_user", "heal_resub@example.com", "Password123!")
    assert reg.status_code == 201
    headers = auth_headers(reg.json()["access_token"])
    uid = await _user_id(db_session, "heal_resub_user")

    task = await _seed_failed_task(db_session, uid, title="重送审判定")
    requirement_id = task.requirement_id

    # First run fails and leaves a failure record.
    run = await client.post(f"/api/requirements/tasks/{task.id}/run-tests", headers=headers)
    assert run.json()["last_test_status"] == "failed"

    # Simulate a previously submitted (linked) review on this requirement.
    db_session.add(
        Review(
            owner_id=uid,
            title="历史送审：重送审判定",
            source="pipeline",
            requirement_id=requirement_id,
            raw_diff="diff --git a/impl.py b/impl.py\n--- a/impl.py\n+++ b/impl.py\n@@ -1,1 +1,1 @@\n-old\n+new\n",
            status="completed",
        )
    )
    await db_session.commit()

    heal = await client.post(f"/api/requirements/tasks/{task.id}/auto-heal", headers=headers)
    assert heal.status_code == 200, heal.text
    body = heal.json()
    assert body["healed"] is True
    assert body["resubmitted"] is True
    assert body["review_id"]
    assert any("重新送审" in note for note in body["notes"])

    linked = (
        await db_session.execute(select(Review).where(Review.requirement_id == requirement_id))
    ).scalars().all()
    assert len(linked) == 2  # historical one + the resubmitted one
    assert any(r.title.startswith("流水线送审") for r in linked)


@pytest.mark.asyncio
async def test_auto_heal_preconditions(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """Auto-heal refuses tasks without a full TDD pair, and degraded (no LLM)
    heals answer coherently instead of raising."""
    reg = await register_user(client, "heal_409_user", "heal_409@example.com", "Password123!")
    assert reg.status_code == 201
    headers = auth_headers(reg.json()["access_token"])
    uid = await _user_id(db_session, "heal_409_user")

    requirement = Requirement(title="自愈前置校验", description="", owner_id=uid)
    db_session.add(requirement)
    await db_session.flush()
    task = RequirementTask(
        requirement_id=requirement.id,
        owner_id=uid,
        order_index=0,
        title="无产物任务",
        description="",
        acceptance_criteria=[],
        priority="medium",
        language="python",
        status="tests_generated",
        test_code=_TEST_CODE,
        implementation_code=None,
        last_test_status="failed",
    )
    db_session.add(task)
    await db_session.commit()

    resp = await client.post(f"/api/requirements/tasks/{task.id}/auto-heal", headers=headers)
    assert resp.status_code == 409
    assert "先" in resp.json()["detail"]

    # With a full pair but no live LLM, the deterministic fallback regenerates
    # a scaffold: the endpoint must answer with healed True/False + notes.
    task.implementation_code = _IMPL_BROKEN
    task.status = "test_failed"
    await db_session.commit()

    heal = await client.post(f"/api/requirements/tasks/{task.id}/auto-heal", headers=headers)
    assert heal.status_code == 200, heal.text
    body = heal.json()
    assert body["healed"] in (True, False)
    assert body["notes"]
