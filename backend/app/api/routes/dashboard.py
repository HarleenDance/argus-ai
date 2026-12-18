"""Workspace dashboard aggregation endpoint."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.session import get_db
from app.models.review import Review, ReviewIssue
from app.schemas.stats import (
    DashboardActivityItem,
    DashboardResponse,
    DashboardScorePoint,
)

router = APIRouter(prefix="/dashboard", tags=["dashboard"])

_ACTIVE_STATUSES: tuple[str, ...] = ("pending", "parsing", "llm_review", "persisting")


@router.get("", response_model=DashboardResponse)
async def get_dashboard(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> DashboardResponse:
    """Return dual-view scoped dashboard metrics, score trend, and recent activities."""
    issue_scope = []
    review_scope = []
    if scope.owner_filter_id is not None:
        issue_scope.append(ReviewIssue.owner_id == scope.owner_filter_id)
        review_scope.append(Review.owner_id == scope.owner_filter_id)

    open_issues_count = int(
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
    resolved_issues_count = int(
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
    total_issues_count = open_issues_count + resolved_issues_count

    active_reviews_count = int(
        (
            await db.execute(
                select(func.count(Review.id)).where(
                    Review.status.in_(_ACTIVE_STATUSES),
                    *review_scope,
                )
            )
        ).scalar_one()
        or 0
    )

    score_rows = list(
        (
            await db.execute(
                select(Review)
                .where(
                    Review.status == "completed",
                    Review.score.is_not(None),
                    *review_scope,
                )
                .order_by(Review.created_at.desc())
                .limit(10)
            )
        )
        .scalars()
        .all()
    )
    # Chronological order (oldest -> newest) for trend bar chart
    recent_scores = [
        DashboardScorePoint(
            review_id=r.id,
            title=r.title,
            score=int(r.score or 0),
            verdict=r.verdict,
            created_at=r.created_at,
        )
        for r in reversed(score_rows)
    ]

    activity_rows = list(
        (
            await db.execute(
                select(Review)
                .where(*review_scope)
                .order_by(Review.created_at.desc())
                .limit(10)
            )
        )
        .scalars()
        .all()
    )

    activity_ids = [r.id for r in activity_rows]
    counts_by_review: dict[UUID, int] = {}
    if activity_ids:
        cnt_res = await db.execute(
            select(ReviewIssue.review_id, func.count(ReviewIssue.id).label("cnt"))
            .where(ReviewIssue.review_id.in_(activity_ids))
            .group_by(ReviewIssue.review_id)
        )
        counts_by_review = {row.review_id: int(row.cnt) for row in cnt_res.all()}

    recent_activities = [
        DashboardActivityItem(
            review_id=r.id,
            title=r.title,
            source=r.source,
            status=r.status,
            verdict=r.verdict,
            score=r.score,
            issues_count=counts_by_review.get(r.id, 0),
            created_at=r.created_at,
        )
        for r in activity_rows
    ]

    return DashboardResponse(
        open_issues_count=open_issues_count,
        resolved_issues_count=resolved_issues_count,
        total_issues_count=total_issues_count,
        recent_scores=recent_scores,
        recent_activities=recent_activities,
        active_reviews_count=active_reviews_count,
    )
