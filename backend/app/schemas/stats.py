"""Dashboard and statistics response schemas."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field


class DashboardScorePoint(BaseModel):
    """Quality score point for dashboard trend bar chart."""

    review_id: UUID
    title: str
    score: int
    verdict: str | None = None
    created_at: datetime


class DashboardActivityItem(BaseModel):
    """Compact recent activity entry for dashboard widget."""

    review_id: UUID
    title: str
    source: str
    status: str
    verdict: str | None = None
    score: int | None = None
    issues_count: int = 0
    created_at: datetime


class DashboardResponse(BaseModel):
    """Aggregated workspace dashboard metrics."""

    open_issues_count: int
    resolved_issues_count: int
    total_issues_count: int
    recent_scores: list[DashboardScorePoint] = Field(default_factory=list)
    recent_activities: list[DashboardActivityItem] = Field(default_factory=list)
    active_reviews_count: int


class StatsResponse(BaseModel):
    """Platform-wide or user-scoped aggregate review and LLM usage metrics."""

    total_reviews: int
    completed_reviews: int
    failed_reviews: int
    average_score: float
    total_issues: int
    open_issues: int
    resolved_issues: int
    severity_distribution: dict[str, int] = Field(default_factory=dict)
    category_distribution: dict[str, int] = Field(default_factory=dict)
    total_tokens: int
    total_cost_usd: float
    average_duration_ms: float


class UsageModelEntry(BaseModel):
    """Per-model usage rollup."""

    model: str
    calls: int
    total_tokens: int
    total_cost_usd: float
    fallback_calls: int = 0


class UsageDayEntry(BaseModel):
    """Per-day usage rollup."""

    date: str
    calls: int
    total_tokens: int
    total_cost_usd: float


class UsageOperationEntry(BaseModel):
    """Per-operation usage rollup."""

    operation: str
    calls: int
    total_tokens: int


class UsageDashboardResponse(BaseModel):
    """v0.25.0 usage + quota dashboard for the caller (admin view: platform-wide)."""

    quota: int | None
    quota_used: int
    quota_remaining: int | None
    month_tokens: int
    month_cost_usd: float
    month_calls: int
    window_days: int
    window_tokens: int
    window_cost_usd: float
    window_calls: int
    by_model: list[UsageModelEntry] = Field(default_factory=list)
    by_day: list[UsageDayEntry] = Field(default_factory=list)
    by_operation: list[UsageOperationEntry] = Field(default_factory=list)
