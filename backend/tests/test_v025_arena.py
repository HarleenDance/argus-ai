"""v0.25.0 model arena: golden case harvesting, confirmation, arena runs, leaderboard."""

from __future__ import annotations

import json
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.client import llm
from app.models.user import User
from app.prompts.sdd_decompose import LLMDecomposeOutput
from app.prompts.tdd_generate import LLMCodeGenOutput
from app.schemas.review import LLMReviewIssueOutput, LLMReviewOutput
from app.services import eval_service
from tests.conftest import auth_headers, register_user

_IMPL = (
    "def grade(score):\n"
    "    if score >= 60:\n"
    '        return "pass"\n'
    '    return "fail"\n'
)

_TESTS = (
    "from impl import grade\n"
    "\n"
    "\n"
    "def test_grade_pass():\n"
    '    assert grade(90) == "pass"\n'
    "\n"
    "\n"
    "def test_grade_fail():\n"
    '    assert grade(30) == "fail"\n'
)

_SDD_OUTPUT = LLMDecomposeOutput(
    tasks=[
        {
            "title": "实现成绩录入",
            "description": "提供录入接口",
            "acceptance_criteria": ["录入后可查询", "非法分数被拒绝"],
        },
        {
            "title": "实现成绩查询",
            "description": "提供查询接口",
            "acceptance_criteria": ["按学号查询"],
        },
    ]
)

_REVIEW_EXPECTED = LLMReviewOutput(
    verdict="request_changes",
    score=40,
    summary="发现 SQL 注入风险",
    issues=[
        LLMReviewIssueOutput(
            title="SQL 注入",
            severity="critical",
            category="security",
            file_path="backend/app/repo/users.py",
            line_number=10,
        )
    ],
)


async def _user_id(db: AsyncSession, username: str) -> UUID:
    row = (await db.execute(select(User).where(User.username == username))).scalar_one()
    return row.id


async def _harvest_review_case(db: AsyncSession, owner_id: UUID, name: str = "代码审查：注入样例") -> UUID:
    case = await eval_service.harvest_case(
        db,
        owner_id=owner_id,
        pipeline="review",
        name=name,
        input_text=json.dumps(
            {
                "diff": "diff --git a/users.py b/users.py\n+cursor.execute(f\"SELECT {username}\")",
                "title": "注入样例",
            },
            ensure_ascii=False,
        ),
        expected_text=_REVIEW_EXPECTED.model_dump_json(),
        source_type="review",
        source_id="manual-test-1",
    )
    return case.id


@pytest.mark.asyncio
async def test_harvest_list_confirm_stats_and_isolation(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """Golden cases list/confirm/delete via API; other users get 403."""

    reg = await register_user(client, "arena_user", "arena@example.com", "Password123!")
    assert reg.status_code == 201
    headers = auth_headers(reg.json()["access_token"])
    owner_id = await _user_id(db_session, "arena_user")

    case_id = await _harvest_review_case(db_session, owner_id)

    listed = await client.get("/api/eval/cases", headers=headers)
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert body["total"] == 1
    assert body["items"][0]["id"] == str(case_id)
    assert body["items"][0]["confirmed"] is False
    assert body["items"][0]["pipeline"] == "review"

    stats = await client.get("/api/eval/stats", headers=headers)
    assert stats.status_code == 200
    stats_body = stats.json()
    assert stats_body["cases_total"] == 1
    assert stats_body["cases_confirmed"] == 0
    assert stats_body["by_pipeline"][0]["pipeline"] == "review"

    # Confirm it.
    confirm = await client.patch(
        f"/api/eval/cases/{case_id}/confirm", headers=headers, json={"confirmed": True}
    )
    assert confirm.status_code == 200, confirm.text
    assert confirm.json()["confirmed"] is True

    stats2 = await client.get("/api/eval/stats", headers=headers)
    assert stats2.json()["cases_confirmed"] == 1

    # Another user cannot confirm, see, or delete it.
    reg2 = await register_user(client, "arena_intruder", "arena2@example.com", "Password123!")
    headers2 = auth_headers(reg2.json()["access_token"])
    confirm2 = await client.patch(
        f"/api/eval/cases/{case_id}/confirm", headers=headers2, json={"confirmed": True}
    )
    assert confirm2.status_code == 403
    list2 = await client.get("/api/eval/cases", headers=headers2)
    assert list2.json()["total"] == 0
    del2 = await client.delete(f"/api/eval/cases/{case_id}", headers=headers2)
    assert del2.status_code == 403

    # Owner deletes fine.
    del_own = await client.delete(f"/api/eval/cases/{case_id}", headers=headers)
    assert del_own.status_code == 204


@pytest.mark.asyncio
async def test_arena_sdd_run_and_leaderboard(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Confirmed sdd golden case runs through the arena and hits the leaderboard."""

    captured: dict[str, object] = {}

    async def _fake_chat(*, messages, response_model, fallback_fn=None, **kwargs):
        captured["messages"] = messages
        captured["operation"] = kwargs.get("operation")
        return SimpleNamespace(data=_SDD_OUTPUT, is_fallback=False, model="test-model-x")

    monkeypatch.setattr(llm, "chat_structured", _fake_chat)

    reg = await register_user(client, "arena_sdd_user", "arenasdd@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    owner_id = await _user_id(db_session, "arena_sdd_user")

    case = await eval_service.harvest_case(
        db_session,
        owner_id=owner_id,
        pipeline="sdd",
        name="需求拆解：成绩系统",
        input_text=json.dumps(
            {"title": "成绩系统", "description": "管理成绩", "language": "python", "priority": "medium"},
            ensure_ascii=False,
        ),
        expected_text=_SDD_OUTPUT.model_dump_json(),
        source_type="requirement_decompose",
        source_id="manual-sdd-1",
    )
    await eval_service.confirm_case(db_session, case, True)

    run = await client.post("/api/eval/runs", headers=headers, json={"pipeline": "sdd"})
    assert run.status_code == 201, run.text
    run_body = run.json()
    assert run_body["pipeline"] == "sdd"
    assert run_body["model_used"] == "test-model-x"
    assert run_body["pass_rate"] == 100.0
    assert run_body["results"][0]["passed"] is True

    # The arena reuses the real decompose prompt builder.
    assert captured["operation"] == "model_eval"
    user_prompt = captured["messages"][1]["content"]
    assert "成绩系统" in user_prompt

    runs = await client.get("/api/eval/runs", headers=headers)
    assert runs.status_code == 200
    assert runs.json()["total"] == 1

    board = await client.get("/api/eval/leaderboard", headers=headers)
    assert board.status_code == 200
    entries = board.json()["items"]
    assert entries and entries[0]["model"] == "test-model-x"
    assert entries[0]["avg_pass_rate"] == 100.0
    assert entries[0]["runs"] == 1


@pytest.mark.asyncio
async def test_arena_impl_judged_by_real_sandbox(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """impl golden cases are judged by executing the golden tests in the sandbox:
    a correct implementation passes, a broken one fails."""

    good = LLMCodeGenOutput(implementation_code=_IMPL)
    broken = LLMCodeGenOutput(implementation_code="def grade(score):\n    return 1\n")

    async def _fake_chat(*, messages, response_model, fallback_fn=None, **kwargs):
        # First run (good), then broken.
        if not getattr(_fake_chat, "used", False):
            _fake_chat.used = True  # type: ignore[attr-defined]
            return SimpleNamespace(data=good, is_fallback=False, model="test-model-impl")
        return SimpleNamespace(data=broken, is_fallback=False, model="test-model-impl")

    monkeypatch.setattr(llm, "chat_structured", _fake_chat)

    reg = await register_user(client, "arena_impl_user", "arenaimpl@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    owner_id = await _user_id(db_session, "arena_impl_user")

    case = await eval_service.harvest_case(
        db_session,
        owner_id=owner_id,
        pipeline="impl",
        name="代码实现：成绩",
        input_text=json.dumps(
            {
                "task_title": "成绩判定",
                "task_description": "60 分及格",
                "acceptance_criteria": ["60 分及以上为 pass"],
                "language": "python",
                "requirement_title": "成绩系统",
                "test_code": _TESTS,
            },
            ensure_ascii=False,
        ),
        expected_text=_IMPL,
        source_type="task_impl",
        source_id="manual-impl-1",
    )
    await eval_service.confirm_case(db_session, case, True)

    run_good = await client.post("/api/eval/runs", headers=headers, json={"pipeline": "impl"})
    assert run_good.status_code == 201, run_good.text
    body = run_good.json()
    assert body["pass_rate"] == 100.0
    assert "sandbox passed" in body["results"][0]["detail"]

    run_broken = await client.post("/api/eval/runs", headers=headers, json={"pipeline": "impl"})
    assert run_broken.status_code == 201, run_broken.text
    body2 = run_broken.json()
    assert body2["pass_rate"] == 0.0
    assert body2["results"][0]["passed"] is False


@pytest.mark.asyncio
async def test_arena_review_judging(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """review golden judging: verdict+category match passes, verdict mismatch fails."""

    matching = LLMReviewOutput(
        verdict="request_changes",
        score=45,
        summary="发现注入",
        issues=[
            LLMReviewIssueOutput(
                title="SQL 注入",
                severity="high",
                category="security",
                file_path="backend/app/repo/users.py",
                line_number=10,
            )
        ],
    )
    mismatch = LLMReviewOutput(verdict="approve", score=95, summary="无问题", issues=[])

    calls = {"n": 0}

    async def _fake_chat(*, messages, response_model, fallback_fn=None, **kwargs):
        calls["n"] += 1
        data = matching if calls["n"] == 1 else mismatch
        return SimpleNamespace(data=data, is_fallback=False, model="test-model-rev")

    monkeypatch.setattr(llm, "chat_structured", _fake_chat)

    reg = await register_user(client, "arena_rev_user", "arenarev@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    owner_id = await _user_id(db_session, "arena_rev_user")
    await _harvest_review_case(db_session, owner_id)

    # Unconfirmed cases are rejected by default; include_unconfirmed opts in.
    denied = await client.post("/api/eval/runs", headers=headers, json={"pipeline": "review"})
    assert denied.status_code == 400
    assert "confirm" in denied.json()["detail"]

    run = await client.post(
        "/api/eval/runs",
        headers=headers,
        json={"pipeline": "review", "include_unconfirmed": True},
    )
    assert run.status_code == 201, run.text
    assert run.json()["pass_rate"] == 100.0
    assert "verdict matches" in run.json()["results"][0]["detail"]

    # Second call returns verdict approve -> judged as fail.
    run2 = await client.post(
        "/api/eval/runs",
        headers=headers,
        json={"pipeline": "review", "include_unconfirmed": True},
    )
    assert run2.status_code == 201, run2.text
    body2 = run2.json()
    assert body2["pass_rate"] == 0.0
    assert "verdict" in body2["results"][0]["detail"]


@pytest.mark.asyncio
async def test_arena_invalid_pipeline_rejected(
    client: httpx.AsyncClient,
) -> None:
    """Unknown pipeline values fail schema validation with 422."""

    reg = await register_user(client, "arena_bad_user", "arenabad@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    resp = await client.post("/api/eval/runs", headers=headers, json={"pipeline": "deploy"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_finetune_dataset_export(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """Confirmed golden cases export as OpenAI JSONL with real pipeline prompts."""

    reg = await register_user(client, "arena_exp_user", "arenaexp@example.com", "Password123!")
    assert reg.status_code == 201
    headers = auth_headers(reg.json()["access_token"])
    owner_id = await _user_id(db_session, "arena_exp_user")

    sdd_case = await eval_service.harvest_case(
        db_session,
        owner_id=owner_id,
        pipeline="sdd",
        name="需求拆解：导出样例",
        input_text=json.dumps(
            {"title": "导出系统", "description": "导出数据集", "language": "python", "priority": "high"},
            ensure_ascii=False,
        ),
        expected_text=_SDD_OUTPUT.model_dump_json(),
        source_type="requirement_decompose",
        source_id="manual-export-1",
    )
    await eval_service.confirm_case(db_session, sdd_case, True)
    # Unconfirmed review case: excluded by default.
    await _harvest_review_case(db_session, owner_id, name="代码审查：导出样例")

    resp = await client.get("/api/eval/export", headers=headers)
    assert resp.status_code == 200, resp.text
    assert resp.headers["content-type"].startswith("application/x-ndjson")
    assert "attachment" in resp.headers["content-disposition"]
    lines = [line for line in resp.text.split("\n") if line.strip()]
    assert len(lines) == 1
    data = json.loads(lines[0])
    roles = [m["role"] for m in data["messages"]]
    assert roles == ["system", "user", "assistant"]
    assert "导出系统" in data["messages"][1]["content"]
    assert json.loads(data["messages"][2]["content"])["tasks"]

    # Including unconfirmed cases yields both pipelines.
    resp2 = await client.get("/api/eval/export?confirmed_only=false", headers=headers)
    lines2 = [line for line in resp2.text.split("\n") if line.strip()]
    assert len(lines2) == 2

    # Pipeline filter keeps only the review sample.
    resp3 = await client.get(
        "/api/eval/export?pipeline=review&confirmed_only=false", headers=headers
    )
    lines3 = [line for line in resp3.text.split("\n") if line.strip()]
    assert len(lines3) == 1
    review_data = json.loads(lines3[0])
    assert json.loads(review_data["messages"][2]["content"])["verdict"] == "request_changes"

    # Another user exports nothing.
    reg2 = await register_user(client, "arena_exp_user2", "arenaexp2@example.com", "Password123!")
    headers2 = auth_headers(reg2.json()["access_token"])
    resp4 = await client.get("/api/eval/export", headers=headers2)
    assert resp4.status_code == 200
    assert not [line for line in resp4.text.split("\n") if line.strip()]

    # Invalid pipeline rejected.
    resp5 = await client.get("/api/eval/export?pipeline=deploy", headers=headers)
    assert resp5.status_code == 422
