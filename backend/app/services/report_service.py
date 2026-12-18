"""v0.26.0 AI activity report service (WorkBuddy daily/weekly parity).

Collects a window of platform activity (requirements, tasks, reviews,
issues, chat, LLM usage), asks the LLM for a narrative Markdown report,
and upserts the result per (owner, period, date). LLM failures always
degrade to a deterministic stats-based report.
"""

from __future__ import annotations

import json
import logging
from datetime import date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import Integer, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.llm.client import llm
from app.models.chat import ChatMessage
from app.models.llm_usage import LLMUsageLog
from app.models.report import ActivityReport
from app.models.requirement import Requirement, RequirementTask
from app.models.review import Review, ReviewIssue
from app.prompts.report import build_report_messages

logger = logging.getLogger(__name__)


async def collect_activity(
    db: AsyncSession, *, owner_id: UUID, start: datetime, end: datetime
) -> dict:
    """Aggregate the owner's platform activity within [start, end)."""

    async def _count(stmt) -> int:
        return int((await db.execute(stmt)).scalar_one() or 0)

    requirements_created = await _count(
        select(func.count(Requirement.id)).where(
            Requirement.owner_id == owner_id,
            Requirement.created_at >= start,
            Requirement.created_at < end,
        )
    )
    requirements_decomposed = await _count(
        select(func.count(Requirement.id)).where(
            Requirement.owner_id == owner_id,
            Requirement.decomposed_at.is_not(None),
            Requirement.decomposed_at >= start,
            Requirement.decomposed_at < end,
        )
    )
    tasks_touched = await _count(
        select(func.count(RequirementTask.id)).where(
            RequirementTask.owner_id == owner_id,
            RequirementTask.updated_at >= start,
            RequirementTask.updated_at < end,
        )
    )
    tasks_done = await _count(
        select(func.count(RequirementTask.id)).where(
            RequirementTask.owner_id == owner_id,
            RequirementTask.status == "done",
            RequirementTask.updated_at >= start,
            RequirementTask.updated_at < end,
        )
    )
    reviews_completed = await _count(
        select(func.count(Review.id)).where(
            Review.owner_id == owner_id,
            Review.status == "completed",
            Review.completed_at.is_not(None),
            Review.completed_at >= start,
            Review.completed_at < end,
        )
    )
    issues_opened = await _count(
        select(func.count(ReviewIssue.id)).where(
            ReviewIssue.owner_id == owner_id,
            ReviewIssue.created_at >= start,
            ReviewIssue.created_at < end,
        )
    )
    issues_resolved = await _count(
        select(func.count(ReviewIssue.id)).where(
            ReviewIssue.owner_id == owner_id,
            ReviewIssue.resolved_at.is_not(None),
            ReviewIssue.resolved_at >= start,
            ReviewIssue.resolved_at < end,
        )
    )
    chat_messages = await _count(
        select(func.count(ChatMessage.id)).where(
            ChatMessage.owner_id == owner_id,
            ChatMessage.created_at >= start,
            ChatMessage.created_at < end,
        )
    )

    usage_row = (
        await db.execute(
            select(
                func.count(LLMUsageLog.id),
                func.coalesce(func.sum(LLMUsageLog.total_tokens), 0),
                func.coalesce(func.sum(LLMUsageLog.estimated_cost_usd), 0),
                func.coalesce(func.sum(func.cast(LLMUsageLog.is_fallback, Integer)), 0),
            ).where(
                LLMUsageLog.user_id == owner_id,
                LLMUsageLog.created_at >= start,
                LLMUsageLog.created_at < end,
            )
        )
    ).one()
    llm_calls = int(usage_row[0] or 0)
    llm_tokens = int(usage_row[1] or 0)
    llm_cost_usd = round(float(usage_row[2] or 0.0), 6)
    llm_fallback_calls = int(usage_row[3] or 0)

    return {
        "requirements_created": requirements_created,
        "requirements_decomposed": requirements_decomposed,
        "tasks_touched": tasks_touched,
        "tasks_done": tasks_done,
        "reviews_completed": reviews_completed,
        "issues_opened": issues_opened,
        "issues_resolved": issues_resolved,
        "chat_messages": chat_messages,
        "llm_calls": llm_calls,
        "llm_tokens": llm_tokens,
        "llm_cost_usd": llm_cost_usd,
        "llm_fallback_calls": llm_fallback_calls,
    }


def _window(period: str, anchor: date) -> tuple[datetime, datetime, str]:
    """Resolve the [start, end) window + human label for a period."""
    if period == "weekly":
        start_day = anchor - timedelta(days=6)
        start = datetime.combine(start_day, time.min)
        end = datetime.combine(anchor + timedelta(days=1), time.min)
        label = f"{start_day.isoformat()} ~ {anchor.isoformat()}"
    else:
        start = datetime.combine(anchor, time.min)
        end = datetime.combine(anchor + timedelta(days=1), time.min)
        label = anchor.isoformat()
    return start, end, label


def _fallback_report(*, period: str, window_label: str, stats: dict) -> str:
    title = "AI 日报" if period == "daily" else "AI 周报"
    lines = [
        f"# {title}（降级版）",
        f"统计窗口: {window_label}",
        "",
        "## 概览",
        f"- 新建需求 {stats.get('requirements_created', 0)} 个，完成分解 {stats.get('requirements_decomposed', 0)} 个",
        f"- 任务推进 {stats.get('tasks_touched', 0)} 项，其中完成 {stats.get('tasks_done', 0)} 项",
        f"- AI 审查完成 {stats.get('reviews_completed', 0)} 次，新增问题 {stats.get('issues_opened', 0)} 个，解决问题 {stats.get('issues_resolved', 0)} 个",
        f"- 对话消息 {stats.get('chat_messages', 0)} 条，LLM 调用 {stats.get('llm_calls', 0)} 次（fallback {stats.get('llm_fallback_calls', 0)} 次），消耗 {stats.get('llm_tokens', 0)} tokens",
        "",
        "## 下一步建议",
        "- 在配置模型后重新生成，可获得 AI 撰写的分析型报告",
        "- 优先处理未解决的审查问题，推进任务闭环",
    ]
    return "\n".join(lines)


async def generate_activity_report(
    db: AsyncSession,
    *,
    owner_id: UUID,
    period: str,
    report_date: date,
) -> ActivityReport:
    """Collect stats, generate the narrative, and upsert the report row."""
    start, end, window_label = _window(period, report_date)
    stats = await collect_activity(db, owner_id=owner_id, start=start, end=end)

    messages = build_report_messages(period=period, window_label=window_label, stats=stats)
    content = ""
    model_used = ""
    is_fallback = True
    try:
        llm_res = await llm.chat_text(
            messages=messages,
            fallback_fn=lambda: _fallback_report(
                period=period, window_label=window_label, stats=stats
            ),
            operation="daily_report" if period == "daily" else "weekly_report",
            db=db,
            user_id=owner_id,
            temperature=0.3,
        )
        content = llm_res.content.strip()
        model_used = llm_res.model or ""
        is_fallback = bool(llm_res.is_fallback)
    except Exception as exc:  # pragma: no cover - defense-in-depth
        logger.warning("Activity report generation failed: %s", exc)
        content = _fallback_report(period=period, window_label=window_label, stats=stats)
        model_used = "deterministic-fallback"
        is_fallback = True

    if not content.strip():
        content = _fallback_report(period=period, window_label=window_label, stats=stats)
        is_fallback = True

    row = (
        await db.execute(
            select(ActivityReport).where(
                ActivityReport.owner_id == owner_id,
                ActivityReport.period == period,
                ActivityReport.report_date == report_date,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        row = ActivityReport(
            owner_id=owner_id,
            period=period,
            report_date=report_date,
        )
        db.add(row)
    row.content = content
    row.stats = json.dumps(stats, ensure_ascii=False)
    row.model_used = model_used or "deterministic-fallback"
    row.is_fallback = is_fallback
    row.updated_at = utcnow()
    await db.commit()
    await db.refresh(row)
    return row


def report_to_item(row: ActivityReport) -> dict:
    """Serialize a report row into an API-friendly dict."""
    try:
        stats = json.loads(row.stats) if row.stats else {}
    except (ValueError, TypeError):
        stats = {}
    return {
        "id": str(row.id),
        "period": row.period,
        "report_date": row.report_date.isoformat(),
        "content": row.content or "",
        "stats": stats,
        "model_used": row.model_used or "",
        "is_fallback": bool(row.is_fallback),
        "created_at": (row.created_at or utcnow()).isoformat(),
        "updated_at": (row.updated_at or utcnow()).isoformat(),
    }
