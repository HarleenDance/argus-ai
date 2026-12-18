"""v0.26.0 AI activity reports (daily / weekly, WorkBuddy parity)."""

from __future__ import annotations

import logging
from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.models.report import ActivityReport
from app.schemas.report import (
    ReportGenerateRequest,
    ReportGenerateResponse,
    ReportItem,
    ReportListResponse,
)
from app.services import report_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/reports", tags=["reports"])


def _parse_date(value: str) -> date:
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="date must be YYYY-MM-DD",
        ) from None


@router.post("/generate", response_model=ReportGenerateResponse)
async def generate_report(
    payload: ReportGenerateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ReportGenerateResponse:
    """Generate (or regenerate) the owner's daily / weekly activity report."""
    anchor = _parse_date(payload.date) if payload.date else utcnow().date()
    row = await report_service.generate_activity_report(
        db,
        owner_id=scope.user.id,
        period=payload.period,
        report_date=anchor,
    )
    return ReportGenerateResponse(item=ReportItem(**report_service.report_to_item(row)))


@router.get("", response_model=ReportListResponse)
async def list_reports(
    period: str = Query(default="all", pattern="^(all|daily|weekly)$"),
    limit: int = Query(default=30, ge=1, le=120),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ReportListResponse:
    """List the owner's generated reports, newest anchor date first."""
    conditions = [ActivityReport.owner_id == scope.user.id]
    if period != "all":
        conditions.append(ActivityReport.period == period)
    rows = (
        (
            await db.execute(
                select(ActivityReport)
                .where(*conditions)
                .order_by(ActivityReport.report_date.desc(), ActivityReport.updated_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return ReportListResponse(
        items=[ReportItem(**report_service.report_to_item(r)) for r in rows],
        total=len(rows),
    )


@router.get("/{report_id}", response_model=ReportItem)
async def get_report(
    report_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ReportItem:
    """Fetch one generated report by id."""
    row = (
        await db.execute(
            select(ActivityReport).where(
                ActivityReport.id == report_id,
                ActivityReport.owner_id == scope.user.id,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found")
    return ReportItem(**report_service.report_to_item(row))
