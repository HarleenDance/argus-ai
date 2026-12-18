"""Platform-wide or user-scoped statistics endpoint."""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import Integer, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.models.llm_usage import LLMUsageLog
from app.models.review import Review, ReviewIssue
from app.schemas.stats import (
    StatsResponse,
    UsageDashboardResponse,
    UsageDayEntry,
    UsageModelEntry,
    UsageOperationEntry,
)

router = APIRouter(prefix="/stats", tags=["stats"])


@router.get("", response_model=StatsResponse)
async def get_stats(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> StatsResponse:
    """Return aggregate review, issue distribution, token, cost, and latency metrics."""
    review_scope = []
    issue_scope = []
    usage_scope = []
    if scope.owner_filter_id is not None:
        review_scope.append(Review.owner_id == scope.owner_filter_id)
        issue_scope.append(ReviewIssue.owner_id == scope.owner_filter_id)
        usage_scope.append(LLMUsageLog.user_id == scope.owner_filter_id)

    total_reviews = int(
        (await db.execute(select(func.count(Review.id)).where(*review_scope))).scalar_one() or 0
    )
    completed_reviews = int(
        (
            await db.execute(
                select(func.count(Review.id)).where(
                    Review.status == "completed",
                    *review_scope,
                )
            )
        ).scalar_one()
        or 0
    )
    failed_reviews = int(
        (
            await db.execute(
                select(func.count(Review.id)).where(
                    Review.status == "failed",
                    *review_scope,
                )
            )
        ).scalar_one()
        or 0
    )

    avg_score_raw = (
        await db.execute(
            select(func.avg(Review.score)).where(
                Review.status == "completed",
                Review.score.is_not(None),
                *review_scope,
            )
        )
    ).scalar_one()
    average_score = round(float(avg_score_raw), 2) if avg_score_raw is not None else 0.0

    avg_dur_raw = (
        await db.execute(
            select(func.avg(Review.duration_ms)).where(
                Review.status == "completed",
                *review_scope,
            )
        )
    ).scalar_one()
    average_duration_ms = round(float(avg_dur_raw), 2) if avg_dur_raw is not None else 0.0

    open_issues = int(
        (
            await db.execute(
                select(func.count(ReviewIssue.id)).where(
                    ReviewIssue.status == "open",
                    *issue_scope,
                )
            )
        ).scalar_one()
        or 0
    )
    resolved_issues = int(
        (
            await db.execute(
                select(func.count(ReviewIssue.id)).where(
                    ReviewIssue.status == "resolved",
                    *issue_scope,
                )
            )
        ).scalar_one()
        or 0
    )
    total_issues = open_issues + resolved_issues

    severity_distribution: dict[str, int] = {
        "critical": 0,
        "high": 0,
        "medium": 0,
        "low": 0,
        "info": 0,
    }
    sev_rows = (
        await db.execute(
            select(ReviewIssue.severity, func.count(ReviewIssue.id))
            .where(*issue_scope)
            .group_by(ReviewIssue.severity)
        )
    ).all()
    for sev, cnt in sev_rows:
        severity_distribution[str(sev)] = int(cnt)

    category_distribution: dict[str, int] = {
        "security": 0,
        "bug": 0,
        "performance": 0,
        "maintainability": 0,
        "style": 0,
    }
    cat_rows = (
        await db.execute(
            select(ReviewIssue.category, func.count(ReviewIssue.id))
            .where(*issue_scope)
            .group_by(ReviewIssue.category)
        )
    ).all()
    for cat, cnt in cat_rows:
        category_distribution[str(cat)] = int(cnt)

    usage_agg = (
        await db.execute(
            select(
                func.coalesce(func.sum(LLMUsageLog.total_tokens), 0),
                func.coalesce(func.sum(LLMUsageLog.estimated_cost_usd), 0),
            ).where(*usage_scope)
        )
    ).one()
    total_tokens = int(usage_agg[0] or 0)
    total_cost_usd = float(usage_agg[1] or 0.0)

    return StatsResponse(
        total_reviews=total_reviews,
        completed_reviews=completed_reviews,
        failed_reviews=failed_reviews,
        average_score=average_score,
        total_issues=total_issues,
        open_issues=open_issues,
        resolved_issues=resolved_issues,
        severity_distribution=severity_distribution,
        category_distribution=category_distribution,
        total_tokens=total_tokens,
        total_cost_usd=total_cost_usd,
        average_duration_ms=average_duration_ms,
    )


@router.get("/usage", response_model=UsageDashboardResponse)
async def get_usage_dashboard(
    days: int = Query(default=30, ge=1, le=365),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> UsageDashboardResponse:
    """v0.25.0 usage + quota dashboard: month rollup, per-model/day/operation splits.

    User view reports the caller's own quota and spend; admin view aggregates
    the whole platform (quota shown as unlimited since it is per-account).
    """
    base_scope = []
    if scope.owner_filter_id is not None:
        base_scope.append(LLMUsageLog.user_id == scope.owner_filter_id)

    now = utcnow()
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    window_start = now - timedelta(days=days)

    month_scope = [LLMUsageLog.created_at >= month_start, *base_scope]
    window_scope = [LLMUsageLog.created_at >= window_start, *base_scope]

    async def _agg(conditions: list) -> tuple[int, float, int]:
        row = (
            await db.execute(
                select(
                    func.coalesce(func.sum(LLMUsageLog.total_tokens), 0),
                    func.coalesce(func.sum(LLMUsageLog.estimated_cost_usd), 0),
                    func.coalesce(func.count(LLMUsageLog.id), 0),
                ).where(*conditions)
            )
        ).one()
        return int(row[0] or 0), float(row[1] or 0.0), int(row[2] or 0)

    month_tokens, month_cost, month_calls = await _agg(month_scope)
    window_tokens, window_cost, window_calls = await _agg(window_scope)

    quota: int | None = None
    if not scope.is_admin_view:
        quota = scope.user.monthly_token_quota
    quota_used = month_tokens if quota is not None else 0
    quota_remaining = (quota - quota_used) if quota is not None else None

    model_rows = (
        await db.execute(
            select(
                LLMUsageLog.model,
                func.count(LLMUsageLog.id),
                func.coalesce(func.sum(LLMUsageLog.total_tokens), 0),
                func.coalesce(func.sum(LLMUsageLog.estimated_cost_usd), 0),
                func.coalesce(func.sum(func.cast(LLMUsageLog.is_fallback, Integer)), 0),
            )
            .where(*window_scope)
            .group_by(LLMUsageLog.model)
            .order_by(func.coalesce(func.sum(LLMUsageLog.total_tokens), 0).desc())
        )
    ).all()

    day_expr = func.date(LLMUsageLog.created_at)
    day_rows = (
        await db.execute(
            select(
                day_expr,
                func.count(LLMUsageLog.id),
                func.coalesce(func.sum(LLMUsageLog.total_tokens), 0),
                func.coalesce(func.sum(LLMUsageLog.estimated_cost_usd), 0),
            )
            .where(*window_scope)
            .group_by(day_expr)
            .order_by(day_expr.asc())
        )
    ).all()

    op_rows = (
        await db.execute(
            select(
                LLMUsageLog.operation,
                func.count(LLMUsageLog.id),
                func.coalesce(func.sum(LLMUsageLog.total_tokens), 0),
            )
            .where(*window_scope)
            .group_by(LLMUsageLog.operation)
            .order_by(func.coalesce(func.sum(LLMUsageLog.total_tokens), 0).desc())
        )
    ).all()

    return UsageDashboardResponse(
        quota=quota,
        quota_used=quota_used,
        quota_remaining=quota_remaining,
        month_tokens=month_tokens,
        month_cost_usd=round(month_cost, 6),
        month_calls=month_calls,
        window_days=days,
        window_tokens=window_tokens,
        window_cost_usd=round(window_cost, 6),
        window_calls=window_calls,
        by_model=[
            UsageModelEntry(
                model=str(r[0]),
                calls=int(r[1] or 0),
                total_tokens=int(r[2] or 0),
                total_cost_usd=round(float(r[3] or 0.0), 6),
                fallback_calls=int(r[4] or 0),
            )
            for r in model_rows
        ],
        by_day=[
            UsageDayEntry(
                date=str(r[0]),
                calls=int(r[1] or 0),
                total_tokens=int(r[2] or 0),
                total_cost_usd=round(float(r[3] or 0.0), 6),
            )
            for r in day_rows
        ],
        by_operation=[
            UsageOperationEntry(
                operation=str(r[0]),
                calls=int(r[1] or 0),
                total_tokens=int(r[2] or 0),
            )
            for r in op_rows
        ],
    )
