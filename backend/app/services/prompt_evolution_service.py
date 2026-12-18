"""Prompt self-evolution service (v0.25.0).

Pipeline: aggregate failed LLM invocations -> ask the LLM for prompt
improvement suggestions -> persist as PromptInsight -> adopting an insight
writes it into the team knowledge base (which feeds future prompts via RAG).
"""

from __future__ import annotations

import logging
from datetime import timedelta
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.llm.client import llm
from app.llm.fallback import fallback_prompt_evolution
from app.models.knowledge import TeamKnowledge
from app.models.llm_usage import LLMUsageLog
from app.models.prompt_insight import PromptInsight
from app.prompts.prompt_evolution import build_prompt_evolution_messages
from app.services import knowledge_service

logger = logging.getLogger(__name__)

FAILURE_STATUSES = ("fallback", "error", "quota_exceeded")
INSIGHT_STATUSES = ("pending", "adopted", "dismissed")
_MAX_SAMPLE_ERRORS = 5


async def aggregate_failures(
    db: AsyncSession,
    *,
    owner_id: UUID | None,
    days: int = 14,
) -> list[dict]:
    """Group failed LLM invocations by operation over the trailing window."""
    window_start = utcnow() - timedelta(days=days)
    scope = [LLMUsageLog.created_at >= window_start]
    if owner_id is not None:
        scope.append(LLMUsageLog.user_id == owner_id)

    rows = (
        await db.execute(
            select(
                LLMUsageLog.operation,
                LLMUsageLog.status,
                LLMUsageLog.error_message,
                LLMUsageLog.model,
            ).where(
                LLMUsageLog.status.in_(FAILURE_STATUSES),
                *scope,
            )
        )
    ).all()

    per_op: dict[str, dict] = {}
    for op, st, error_message, model in rows:
        entry = per_op.setdefault(
            str(op),
            {
                "operation": str(op),
                "total_failures": 0,
                "fallback_count": 0,
                "error_count": 0,
                "quota_exceeded_count": 0,
                "models": set(),
                "sample_errors": [],
            },
        )
        entry["total_failures"] += 1
        if st == "fallback":
            entry["fallback_count"] += 1
        elif st == "error":
            entry["error_count"] += 1
        elif st == "quota_exceeded":
            entry["quota_exceeded_count"] += 1
        if model:
            entry["models"].add(model[:64])
        if (
            error_message
            and len(entry["sample_errors"]) < _MAX_SAMPLE_ERRORS
            and error_message[:200] not in entry["sample_errors"]
        ):
            entry["sample_errors"].append(error_message[:200])

    digest: list[dict] = []
    for entry in per_op.values():
        digest.append(
            {
                "operation": entry["operation"],
                "total_failures": entry["total_failures"],
                "fallback_count": entry["fallback_count"],
                "error_count": entry["error_count"],
                "quota_exceeded_count": entry["quota_exceeded_count"],
                "models": sorted(entry["models"]),
                "sample_errors": entry["sample_errors"],
            }
        )
    digest.sort(key=lambda d: -d["total_failures"])
    return digest


async def generate_insight(
    db: AsyncSession,
    *,
    owner_id: UUID | None,
    days: int = 14,
) -> PromptInsight:
    """Aggregate recent failures and persist one LLM-generated suggestion."""
    digest = await aggregate_failures(db, owner_id=owner_id, days=days)
    if not digest:
        raise LookupError(f"最近 {days} 天内没有失败的 LLM 调用，无需生成 Prompt 改进建议")

    failure_digest = {"window_days": days, "operations": digest}
    messages = build_prompt_evolution_messages(failure_digest=failure_digest)
    res = await llm.chat_text(
        messages=messages,
        fallback_fn=lambda: fallback_prompt_evolution(failure_digest),
        operation="prompt_evolution",
        db=db,
        user_id=owner_id,
    )

    insight = PromptInsight(
        owner_id=owner_id,
        failure_digest=failure_digest,
        suggestion_text=res.content,
        model_used=(res.model or "deterministic-fallback")[:128],
        is_fallback=res.is_fallback,
        status="pending",
    )
    db.add(insight)
    await db.commit()
    await db.refresh(insight)
    logger.info("Generated prompt insight %s from %d failed operations", insight.id, len(digest))
    return insight


async def list_insights(
    db: AsyncSession,
    *,
    owner_id: UUID | None,
    status: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[PromptInsight], int]:
    """List insights scoped to an owner (or all when owner_id is None)."""
    filters = []
    if owner_id is not None:
        filters.append(PromptInsight.owner_id == owner_id)
    if status is not None and status in INSIGHT_STATUSES:
        filters.append(PromptInsight.status == status)

    total = int(
        (await db.execute(select(func.count(PromptInsight.id)).where(*filters))).scalar_one() or 0
    )
    rows = list(
        (
            await db.execute(
                select(PromptInsight)
                .where(*filters)
                .order_by(PromptInsight.created_at.desc())
                .offset(offset)
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return rows, total


async def _get_insight_owned(
    db: AsyncSession, owner_id: UUID | None, insight_id: UUID
) -> PromptInsight | None:
    row = (
        await db.execute(select(PromptInsight).where(PromptInsight.id == insight_id))
    ).scalar_one_or_none()
    if row is None:
        return None
    if owner_id is not None and row.owner_id != owner_id:
        return None
    return row


def _top_operations(insight: PromptInsight, limit: int = 3) -> list[str]:
    digest = insight.failure_digest or {}
    ops = [str(e.get("operation", "")) for e in digest.get("operations", []) if e.get("operation")]
    return [op for op in ops if op][:limit]


async def adopt_insight(
    db: AsyncSession,
    *,
    owner_id: UUID | None,
    insight_id: UUID,
) -> tuple[PromptInsight, TeamKnowledge]:
    """Adopt an insight: write its suggestion into the team knowledge base."""
    insight = await _get_insight_owned(db, owner_id, insight_id)
    if insight is None:
        raise LookupError("建议不存在或无权访问")
    if insight.status == "adopted":
        raise LookupError("该建议已被采纳")

    ops = _top_operations(insight)
    knowledge = await knowledge_service.create_knowledge(
        db,
        owner_id=insight.owner_id,  # type: ignore[arg-type]
        k_type="standard",
        title=f"Prompt 优化建议：{'、'.join(ops) if ops else '全局'}",
        content=insight.suggestion_text,
        source="prompt_evolution",
        source_ref={
            "insight_id": str(insight.id),
            "operations": ops,
            "window_days": (insight.failure_digest or {}).get("window_days"),
        },
    )
    insight.status = "adopted"
    insight.adopted_knowledge_id = knowledge.id
    await db.commit()
    await db.refresh(insight)
    logger.info("Adopted prompt insight %s into knowledge %s", insight.id, knowledge.id)
    return insight, knowledge


async def dismiss_insight(
    db: AsyncSession,
    *,
    owner_id: UUID | None,
    insight_id: UUID,
) -> PromptInsight:
    """Mark an insight as dismissed (kept for audit)."""
    insight = await _get_insight_owned(db, owner_id, insight_id)
    if insight is None:
        raise LookupError("建议不存在或无权访问")
    insight.status = "dismissed"
    await db.commit()
    await db.refresh(insight)
    return insight


async def delete_insight(
    db: AsyncSession,
    *,
    owner_id: UUID | None,
    insight_id: UUID,
) -> None:
    """Delete an insight (only pending/dismissed ones; adopted ones are kept)."""
    insight = await _get_insight_owned(db, owner_id, insight_id)
    if insight is None:
        raise LookupError("建议不存在或无权访问")
    if insight.status == "adopted":
        raise LookupError("已采纳的建议保留审计记录，请改为在知识库中禁用对应条目")
    await db.delete(insight)
    await db.commit()
