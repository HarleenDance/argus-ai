"""Tests for Argus AI differentiator highlights:
1. End-to-end Requirement Traceability Timeline (+ ownership isolation & explicit NOT_RUN).
2. Agent Execution Trace Replay, secret redaction before write, adoption/rollback KPIs & Eval Bad Case loop.
3. AIOps Root-Cause Diagnosis correlating alerts with recent deployments, reviews, and open issues.
4. Hybrid BM25 + Semantic RRF codebase retrieval.
"""

from __future__ import annotations

import uuid

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.client import llm
from app.models.deployment import Deployment
from app.models.requirement import Requirement, RequirementTask
from app.models.review import Review, ReviewIssue
from app.models.workspace import WorkspaceFile
from app.services import rag_service
from tests.conftest import auth_headers, register_user


@pytest.mark.asyncio
async def test_requirement_traceability_full_chain_and_ownership(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """Traceability endpoint links requirement -> task -> workspace -> review -> issue -> deployment."""
    reg1 = await register_user(client, "trace_owner", "trace_owner@test.dev", "Password123!")
    reg2 = await register_user(client, "trace_other", "trace_other@test.dev", "Password123!")
    h1 = auth_headers(reg1.json()["access_token"])
    h2 = auth_headers(reg2.json()["access_token"])

    req_res = await client.post(
        "/api/requirements",
        headers=h1,
        json={"title": "支付幂等校验改造", "description": "确保重复回调不产生双重扣款", "priority": "high"},
    )
    assert req_res.status_code == 201
    req_id = uuid.UUID(req_res.json()["id"])

    # Before any downstream steps: downstream stages must explicitly be "not_run" (never fake "pass")
    initial = await client.get(f"/api/requirements/{req_id}/traceability", headers=h1)
    assert initial.status_code == 200
    stage_map = {s["key"]: s["status"] for s in initial.json()["stages"]}
    assert stage_map["requirement"] == "pass"
    assert stage_map["tasks_tdd"] == "not_run"
    assert stage_map["review"] == "not_run"
    assert stage_map["deployment"] == "not_run"

    # Ownership isolation: another user must be rejected
    forbidden = await client.get(f"/api/requirements/{req_id}/traceability", headers=h2)
    assert forbidden.status_code in (403, 404)

    # Seed linked Task + WorkspaceFile + Review + ReviewIssue + Deployment
    req_row = await db_session.get(Requirement, req_id)
    assert req_row is not None
    task = RequirementTask(
        requirement_id=req_id,
        owner_id=req_row.owner_id,
        order_index=0,
        title="实现 Idempotency-Key 去重",
        status="completed",
        last_test_status="passed",
        last_coverage_percent=92.5,
    )
    db_session.add(task)
    await db_session.flush()

    wf = WorkspaceFile(
        owner_id=req_row.owner_id,  # type: ignore[arg-type]
        path="payments",
        filename="idempotency.py",
        language="python",
        content="def check_idempotency(): return True\n",
        source_type="tdd_impl",
        requirement_id=req_id,
        task_id=task.id,
    )
    rev = Review(
        owner_id=req_row.owner_id,
        requirement_id=req_id,
        title="PR #42 支付幂等检查",
        raw_diff="+def check_idempotency(): return True",
        status="completed",
        verdict="approve",
        score=94,
        model_used="test-model",
    )
    db_session.add_all([wf, rev])
    await db_session.flush()

    iss = ReviewIssue(
        review_id=rev.id,
        owner_id=req_row.owner_id,
        title="建议补充分布式锁续期注释",
        severity="low",
        category="maintainability",
        status="resolved",
        file_path="payments/idempotency.py",
        line_number=1,
    )
    dep = Deployment(
        owner_id=req_row.owner_id,
        requirement_id=req_id,
        review_id=rev.id,
        title="发布 payments v1.2.0",
        version="v1.2.0",
        environment="prod",
        status="succeeded",
        summary="灰度放量成功",
    )
    db_session.add_all([iss, dep])
    await db_session.commit()

    full = await client.get(f"/api/requirements/{req_id}/traceability", headers=h1)
    assert full.status_code == 200
    body = full.json()
    assert body["counts"]["tasks"] == 1
    assert body["counts"]["workspace_files"] == 1
    assert body["counts"]["reviews"] == 1
    assert body["counts"]["issues_total"] == 1
    assert body["counts"]["deployments"] == 1
    full_stages = {s["key"]: s["status"] for s in body["stages"]}
    assert all(v == "pass" for v in full_stages.values()), full_stages
    kinds = {node["kind"] for node in body["timeline"]}
    assert {"requirement", "task", "workspace_file", "review", "issue", "deployment"} <= kinds


@pytest.mark.asyncio
async def test_agent_trace_redaction_kpis_and_eval_bad_case_loop(
    client: httpx.AsyncClient,
) -> None:
    """Agent traces redact secrets BEFORE DB write, compute honest KPIs, and promote Bad Cases to Eval."""
    reg1 = await register_user(client, "agent_obs_1", "agent_obs_1@test.dev", "Password123!")
    reg2 = await register_user(client, "agent_obs_2", "agent_obs_2@test.dev", "Password123!")
    h1 = auth_headers(reg1.json()["access_token"])
    h2 = auth_headers(reg2.json()["access_token"])

    # Empty state must return null (None) rates — never fake 0%
    empty = await client.get("/api/agent-traces", headers=h1)
    assert empty.status_code == 200
    assert empty.json()["metrics"]["acceptance_rate_pct"] is None
    assert empty.json()["metrics"]["rollback_rate_pct"] is None

    # Create accepted trace with secrets that MUST be scrubbed before persisting
    t1 = await client.post(
        "/api/agent-traces",
        headers=h1,
        json={
            "source": "agent",
            "title": "重构支付鉴权",
            "prompt_preview": "Use Bearer super_secret_bearer_token_999 and sk-live_secret_1234567890abcd",
            "model_used": "deepseek-chat",
            "decision": "accepted",
            "total_tokens": 1200,
            "estimated_cost_usd": 0.0024,
            "latency_ms": 850,
            "steps": [
                {
                    "step": 1,
                    "kind": "tool",
                    "tool": "write_file",
                    "target": "auth.py",
                    "ok": True,
                    "summary": "api_key=my_hidden_key_8888",
                    "diff_preview": "+def verify(): pass",
                    "latency_ms": 120,
                }
            ],
        },
    )
    assert t1.status_code == 201
    t1_body = t1.json()
    assert "super_secret_bearer_token_999" not in t1_body["prompt_preview"]
    assert "sk-live_secret_1234567890abcd" not in t1_body["prompt_preview"]
    assert "my_hidden_key_8888" not in t1_body["steps"][0]["summary"]
    assert "[REDACTED]" in t1_body["prompt_preview"]

    # Create rolled_back Bad Case trace
    t2 = await client.post(
        "/api/agent-traces",
        headers=h1,
        json={
            "source": "checkpoint-rollback",
            "title": "时光机回滚：误改路由",
            "prompt_preview": "帮我修改路由配置",
            "decision": "rolled_back",
            "feedback_note": "破坏了登录跳转",
            "steps": [{"step": 1, "kind": "rollback", "tool": "checkpoint_restore", "target": "App.tsx", "ok": True}],
        },
    )
    assert t2.status_code == 201
    t2_id = t2.json()["id"]

    # Ownership fail-closed: user 2 gets 404 when trying to mutate or promote user 1's trace
    other_patch = await client.patch(
        f"/api/agent-traces/{t2_id}/decision",
        headers=h2,
        json={"decision": "accepted"},
    )
    assert other_patch.status_code == 404

    # KPI check: 1 accepted, 1 rolled_back -> 50.0% acceptance, 50.0% rollback, 1 bad case
    listed = await client.get("/api/agent-traces", headers=h1)
    assert listed.status_code == 200
    m = listed.json()["metrics"]
    assert m["total"] == 2
    assert m["accepted"] == 1
    assert m["rolled_back"] == 1
    assert m["bad_cases"] == 1
    assert m["acceptance_rate_pct"] == 50.0
    assert m["rollback_rate_pct"] == 50.0

    # Promote Bad Case into EvalCase (idempotent on second call!)
    p1 = await client.post(f"/api/agent-traces/{t2_id}/promote-eval", headers=h1)
    assert p1.status_code == 200
    assert p1.json()["already_promoted"] is False
    assert p1.json()["quality"] == "failure"

    p2 = await client.post(f"/api/agent-traces/{t2_id}/promote-eval", headers=h1)
    assert p2.status_code == 200
    assert p2.json()["already_promoted"] is True
    assert p2.json()["eval_case_id"] == p1.json()["eval_case_id"]


@pytest.mark.asyncio
async def test_aiops_diagnose_correlates_changes_with_disclaimer_and_isolation(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """AIOps diagnose correlates alert logs with recent failed deployment/review/issue & enforces ownership."""
    reg1 = await register_user(client, "aiops_u1", "aiops_u1@test.dev", "Password123!")
    reg2 = await register_user(client, "aiops_u2", "aiops_u2@test.dev", "Password123!")
    h1 = auth_headers(reg1.json()["access_token"])
    h2 = auth_headers(reg2.json()["access_token"])

    from sqlalchemy import select
    from app.models.user import User

    u1 = (await db_session.execute(select(User).where(User.username == "aiops_u1"))).scalar_one()
    dep = Deployment(
        owner_id=u1.id,
        title="发布 checkout_service v2.4.1",
        version="v2.4.1",
        environment="prod",
        status="failed",
        error_message="connection pool timeout in checkout_service.py",
    )
    rev = Review(
        owner_id=u1.id,
        title="重构 checkout_service 连接池",
        raw_diff="+++ b/checkout_service.py\n+pool_size = 2\n",
        status="completed",
        verdict="request_changes",
        summary="连接池过小可能导致高并发超时",
    )
    db_session.add_all([dep, rev])
    await db_session.commit()

    res = await client.post(
        "/api/ops/diagnose",
        headers=h1,
        json={
            "alert_text": "500 Error in checkout_service.py: OperationalError timeout waiting for connection pool",
            "host_name": "prod-api-01",
            "deployment_id": str(dep.id),
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert "人工核验" in body["disclaimer"]
    assert body["severity"] in ("critical", "high", "medium", "low")
    assert len(body["suspected_changes"]) >= 2
    correlated_ids = {c["id"] for c in body["suspected_changes"]}
    assert str(dep.id) in correlated_ids
    assert str(rev.id) in correlated_ids
    assert len(body["root_cause_hypotheses"]) >= 1
    assert "checkout_service" in body["suggested_fix_prompt"]

    # User 2 must NOT see User 1's deployment/review in suspected_changes
    res2 = await client.post(
        "/api/ops/diagnose",
        headers=h2,
        json={"alert_text": "500 Error in checkout_service.py: connection pool timeout"},
    )
    assert res2.status_code == 200
    ids2 = {c["id"] for c in res2.json()["suspected_changes"]}
    assert str(dep.id) not in ids2
    assert str(rev.id) not in ids2


@pytest.mark.asyncio
async def test_rag_hybrid_bm25_and_semantic_rrf_retrieval(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Hybrid RRF retrieval rescues exact code symbols via BM25 and fuses with semantic embeddings."""
    uid = None

    async def _fake_embed(texts, **_kwargs):
        # Map 'billing'/'invoice'/'query_vec_a' -> [1.0, 0.0], exact_sym chunk -> [0.0, 1.0]
        return [
            [1.0, 0.0]
            if any(k in t.lower() for k in ("invoice", "billing", "orthogonal_miss"))
            else [0.0, 1.0]
            for t in texts
        ]

    monkeypatch.setattr(llm, "embed_texts", _fake_embed)

    await rag_service.index_record(
        db_session,
        owner_id=uid,
        source_type=rag_service.CODEBASE_SOURCE_TYPE,
        source_id="f1:0",
        title="billing/tax.py #1",
        content="def compute_billing_tax_v2(amount):\n    return round(amount * 0.06, 2)\n",
    )
    await rag_service.index_record(
        db_session,
        owner_id=uid,
        source_type=rag_service.CODEBASE_SOURCE_TYPE,
        source_id="f2:0",
        title="core/exact_sym.py #1",
        content="def calcOrderDiscountToken(x):\n    return x * 0.9\n",
    )
    await rag_service.index_record(
        db_session,
        owner_id=uid,
        source_type=rag_service.CODEBASE_SOURCE_TYPE,
        source_id="f3:0",
        title="misc/readme.md #1",
        content="General introduction and onboarding guide",
    )

    # 1. Both semantic + BM25 agree on f1:0 -> ranking == 'hybrid-rrf'
    hybrid_hits = await rag_service.search_similar(
        db_session,
        owner_id=uid,
        query="compute_billing_tax_v2 invoice",
        source_types=[rag_service.CODEBASE_SOURCE_TYPE],
        hybrid=True,
    )
    assert len(hybrid_hits) >= 1
    assert hybrid_hits[0].source_id == "f1:0"
    assert hybrid_hits[0].ranking == "hybrid-rrf"

    # 2. Exact camelCase symbol query where embedding is orthogonal (cosine=0) -> BM25 rescues f2:0!
    sym_hits = await rag_service.search_similar(
        db_session,
        owner_id=uid,
        query="calcOrderDiscountToken orthogonal_miss",
        source_types=[rag_service.CODEBASE_SOURCE_TYPE],
        hybrid=True,
    )
    assert any(h.source_id == "f2:0" and h.ranking == "bm25" for h in sym_hits), f"BM25 should rescue exact symbol, got {sym_hits!r}"
