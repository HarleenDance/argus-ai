"""Agent execution trace replay, adoption KPIs, and Eval Bad Case promotion routes."""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.models.agent_trace import AgentTrace
from app.models.eval import EvalCase

router = APIRouter(prefix="/agent-traces", tags=["agent-traces", "observability"])

MAX_TRACES_PER_OWNER = 500
VALID_DECISIONS = ("pending", "accepted", "rejected", "rolled_back")

_SECRET_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(?i)(\bbearer\s+)[A-Za-z0-9._\-+/=]{8,}"), r"\1[REDACTED]"),
    (re.compile(r"\bsk-[A-Za-z0-9_\-]{12,}\b"), "sk-[REDACTED]"),
    (re.compile(r"(?i)(api[_-]?key|token|secret|password)\s*[:=]\s*['\"]?[^\s'\",;]{6,}"), r"\1=[REDACTED]"),
    (re.compile(r"(https?://[^/\s:@]+:)[^@\s/]+(@)"), r"\1[REDACTED]\2"),
]


def redact_secrets(text: str, max_len: int = 2000) -> str:
    """Scrub API keys, Bearer tokens, passwords and URL creds BEFORE DB write."""
    cleaned = str(text or "")
    for pat, repl in _SECRET_PATTERNS:
        cleaned = pat.sub(repl, cleaned)
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len] + "...[truncated]"
    return cleaned


class AgentTraceStepIn(BaseModel):
    step: int = Field(default=1, ge=1, le=200)
    kind: str = Field(default="tool", max_length=32)
    tool: str = Field(default="", max_length=128)
    target: str = Field(default="", max_length=512)
    ok: bool = True
    summary: str = Field(default="", max_length=2000)
    diff_preview: str = Field(default="", max_length=4000)
    latency_ms: int = Field(default=0, ge=0)


class AgentTraceCreateRequest(BaseModel):
    session_id: str = Field(default="", max_length=64)
    source: Literal["agent", "composer", "inline-edit", "checkpoint-rollback", "aiops"] = "agent"
    title: str = Field(..., min_length=1, max_length=255)
    prompt_preview: str = Field(default="", max_length=4000)
    model_used: str = Field(default="", max_length=128)
    is_fallback: bool = False
    steps: list[AgentTraceStepIn] = Field(default_factory=list, max_length=40)
    decision: Literal["pending", "accepted", "rejected", "rolled_back"] = "pending"
    feedback_note: str = Field(default="", max_length=1000)
    total_tokens: int = Field(default=0, ge=0)
    estimated_cost_usd: float = Field(default=0.0, ge=0.0)
    latency_ms: int = Field(default=0, ge=0)


class AgentTraceDecisionRequest(BaseModel):
    decision: Literal["pending", "accepted", "rejected", "rolled_back"]
    feedback_note: str = Field(default="", max_length=1000)


class AgentTraceItem(BaseModel):
    id: str
    session_id: str
    source: str
    title: str
    prompt_preview: str
    model_used: str
    is_fallback: bool
    steps: list[dict]
    decision: str
    feedback_note: str
    total_tokens: int
    estimated_cost_usd: float
    latency_ms: int
    eval_case_id: str | None
    created_at: str
    updated_at: str


class AgentTraceSummaryMetrics(BaseModel):
    total: int
    accepted: int
    rejected: int
    rolled_back: int
    pending: int
    bad_cases: int
    # Explicitly None when no decided trace exists yet (never fake 0%)
    acceptance_rate_pct: float | None
    rollback_rate_pct: float | None
    avg_latency_ms: int | None
    total_tokens: int
    total_cost_usd: float


class AgentTraceListResponse(BaseModel):
    items: list[AgentTraceItem]
    total: int
    metrics: AgentTraceSummaryMetrics


def _to_item(row: AgentTrace) -> AgentTraceItem:
    return AgentTraceItem(
        id=str(row.id),
        session_id=row.session_id,
        source=row.source,
        title=row.title,
        prompt_preview=row.prompt_preview,
        model_used=row.model_used,
        is_fallback=row.is_fallback,
        steps=list(row.steps or []),
        decision=row.decision,
        feedback_note=row.feedback_note,
        total_tokens=row.total_tokens,
        estimated_cost_usd=float(row.estimated_cost_usd or 0),
        latency_ms=row.latency_ms,
        eval_case_id=str(row.eval_case_id) if row.eval_case_id else None,
        created_at=row.created_at.isoformat(),
        updated_at=row.updated_at.isoformat(),
    )


async def _get_trace_scoped(db: AsyncSession, trace_id: UUID, scope: ViewScope) -> AgentTrace:
    filters = [AgentTrace.id == trace_id]
    if not scope.is_admin_view:
        filters.append(AgentTrace.owner_id == scope.user.id)
    row = (await db.execute(select(AgentTrace).where(*filters))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent trace not found")
    return row


@router.post("", response_model=AgentTraceItem, status_code=status.HTTP_201_CREATED)
async def create_agent_trace(
    payload: AgentTraceCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> AgentTraceItem:
    """Persist a redacted Agent execution trace and enforce retention cap."""
    sanitized_steps = [
        {
            "step": s.step,
            "kind": s.kind,
            "tool": s.tool,
            "target": s.target,
            "ok": s.ok,
            "summary": redact_secrets(s.summary, 1000),
            "diff_preview": redact_secrets(s.diff_preview, 2000),
            "latency_ms": s.latency_ms,
        }
        for s in payload.steps
    ]
    trace = AgentTrace(
        owner_id=scope.user.id,
        session_id=payload.session_id.strip(),
        source=payload.source,
        title=redact_secrets(payload.title.strip(), 255),
        prompt_preview=redact_secrets(payload.prompt_preview, 1800),
        model_used=payload.model_used.strip()[:128],
        is_fallback=payload.is_fallback,
        steps=sanitized_steps,
        decision=payload.decision,
        feedback_note=redact_secrets(payload.feedback_note, 800),
        total_tokens=payload.total_tokens,
        estimated_cost_usd=Decimal(str(round(payload.estimated_cost_usd, 6))),
        latency_ms=payload.latency_ms,
    )
    db.add(trace)
    await db.flush()

    # Retention cap: keep the newest MAX_TRACES_PER_OWNER rows for this owner
    stale_ids = list(
        (
            await db.execute(
                select(AgentTrace.id)
                .where(AgentTrace.owner_id == scope.user.id)
                .order_by(AgentTrace.created_at.desc())
                .offset(MAX_TRACES_PER_OWNER)
            )
        )
        .scalars()
        .all()
    )
    if stale_ids:
        await db.execute(delete(AgentTrace).where(AgentTrace.id.in_(stale_ids)))

    await db.commit()
    await db.refresh(trace)
    return _to_item(trace)


@router.get("", response_model=AgentTraceListResponse)
async def list_agent_traces(
    decision: str | None = Query(default=None),
    source: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> AgentTraceListResponse:
    """List Agent traces with aggregate adoption, rejection and rollback KPIs."""
    base_filters = []
    if scope.owner_filter_id is not None:
        base_filters.append(AgentTrace.owner_id == scope.owner_filter_id)

    all_rows = list(
        (
            await db.execute(
                select(AgentTrace)
                .where(*base_filters)
                .order_by(AgentTrace.created_at.desc())
                .limit(500)
            )
        )
        .scalars()
        .all()
    )

    accepted = sum(1 for r in all_rows if r.decision == "accepted")
    rejected = sum(1 for r in all_rows if r.decision == "rejected")
    rolled_back = sum(1 for r in all_rows if r.decision == "rolled_back")
    pending = sum(1 for r in all_rows if r.decision == "pending")
    decided = accepted + rejected + rolled_back
    applied_or_rolled = accepted + rolled_back

    acceptance_rate_pct = round((accepted / decided) * 100, 1) if decided > 0 else None
    rollback_rate_pct = round((rolled_back / applied_or_rolled) * 100, 1) if applied_or_rolled > 0 else None
    latencies = [r.latency_ms for r in all_rows if r.latency_ms > 0]
    avg_latency_ms = int(sum(latencies) / len(latencies)) if latencies else None

    metrics = AgentTraceSummaryMetrics(
        total=len(all_rows),
        accepted=accepted,
        rejected=rejected,
        rolled_back=rolled_back,
        pending=pending,
        bad_cases=rejected + rolled_back,
        acceptance_rate_pct=acceptance_rate_pct,
        rollback_rate_pct=rollback_rate_pct,
        avg_latency_ms=avg_latency_ms,
        total_tokens=sum(r.total_tokens for r in all_rows),
        total_cost_usd=round(sum(float(r.estimated_cost_usd or 0) for r in all_rows), 6),
    )

    filtered = all_rows
    if decision and decision in VALID_DECISIONS:
        filtered = [r for r in filtered if r.decision == decision]
    elif decision == "bad_case":
        filtered = [r for r in filtered if r.decision in ("rejected", "rolled_back")]
    if source:
        filtered = [r for r in filtered if r.source == source]

    items = [_to_item(r) for r in filtered[:limit]]
    return AgentTraceListResponse(items=items, total=len(filtered), metrics=metrics)


@router.patch("/{trace_id}/decision", response_model=AgentTraceItem)
async def update_trace_decision(
    trace_id: UUID,
    payload: AgentTraceDecisionRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> AgentTraceItem:
    """Record human decision (accepted / rejected / rolled_back) on a trace."""
    trace = await _get_trace_scoped(db, trace_id, scope)
    trace.decision = payload.decision
    if payload.feedback_note:
        trace.feedback_note = redact_secrets(payload.feedback_note, 800)
    trace.updated_at = utcnow()
    await db.commit()
    await db.refresh(trace)
    return _to_item(trace)


@router.post("/{trace_id}/promote-eval")
async def promote_trace_to_eval(
    trace_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    """Idempotently promote an Agent trace (especially Bad Cases) into EvalCase."""
    trace = await _get_trace_scoped(db, trace_id, scope)
    if trace.eval_case_id is not None:
        existing = (
            await db.execute(select(EvalCase).where(EvalCase.id == trace.eval_case_id))
        ).scalar_one_or_none()
        if existing is not None:
            return {
                "already_promoted": True,
                "eval_case_id": str(existing.id),
                "quality": existing.quality,
                "name": existing.name,
            }

    quality = "failure" if trace.decision in ("rejected", "rolled_back") else "golden"
    step_lines = []
    for st in (trace.steps or [])[:12]:
        step_lines.append(
            f"[Step {st.get('step', 1)}] {st.get('tool') or st.get('kind')} -> {st.get('target', '')} "
            f"({'OK' if st.get('ok', True) else 'FAIL'}): {st.get('summary', '')}"
        )
    input_text = (
        f"来源: {trace.source} | 模型: {trace.model_used or 'unknown'} | 人类反馈: {trace.decision}\n"
        f"Prompt: {trace.prompt_preview}\n"
        + (f"反馈备注: {trace.feedback_note}\n" if trace.feedback_note else "")
        + ("\n".join(step_lines) if step_lines else "")
    ).strip()

    expected_text = (
        f"# 回归约束（来自 Agent Bad Case: {trace.title}）\n"
        f"原执行结果被人类标记为 `{trace.decision}`，模型不得重复相同错误。"
        if quality == "failure"
        else f"# 已采纳参考输出（来自 Agent Trace: {trace.title}）\n" + "\n".join(step_lines[:4])
    )

    eval_case = EvalCase(
        owner_id=scope.user.id,
        pipeline="impl",
        name=f"[Agent {quality}] {trace.title}"[:255],
        input_text=input_text[:8000],
        expected_text=expected_text[:8000],
        quality=quality,
        source_type="agent_trace",
        source_id=str(trace.id),
        confirmed=False,
    )
    db.add(eval_case)
    await db.flush()
    trace.eval_case_id = eval_case.id
    trace.updated_at = utcnow()
    await db.commit()
    return {
        "already_promoted": False,
        "eval_case_id": str(eval_case.id),
        "quality": eval_case.quality,
        "name": eval_case.name,
    }


@router.delete("/{trace_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_agent_trace(
    trace_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete an Agent trace record (ownership enforced)."""
    trace = await _get_trace_scoped(db, trace_id, scope)
    await db.delete(trace)
    await db.commit()
