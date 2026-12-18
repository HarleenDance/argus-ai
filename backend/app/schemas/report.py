"""v0.26.0 AI daily / weekly report schemas (WorkBuddy parity)."""

from __future__ import annotations

from pydantic import BaseModel, Field, field_validator

from app.schemas.validators import reject_null_bytes


class ReportGenerateRequest(BaseModel):
    """Generate (or regenerate) an activity report for a period."""

    period: str = Field(default="daily", pattern="^(daily|weekly)$")
    # 锚定日期（daily=当天；weekly=所在周的最后一天）。缺省为今天。
    date: str | None = Field(default=None, max_length=10)

    @field_validator("date")
    @classmethod
    def _reject_null_bytes_fields(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return reject_null_bytes(value)


class ReportItem(BaseModel):
    id: str
    period: str
    report_date: str
    content: str
    stats: dict = Field(default_factory=dict)
    model_used: str
    is_fallback: bool
    created_at: str
    updated_at: str


class ReportListResponse(BaseModel):
    items: list[ReportItem]
    total: int


class ReportGenerateResponse(BaseModel):
    item: ReportItem
