"""Daily / weekly AI report ORM model (v0.26.0 WorkBuddy parity)."""

from __future__ import annotations

import uuid
from datetime import date, datetime

from sqlalchemy import Boolean, Date, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TZDateTime, utcnow


class ActivityReport(Base):
    """LLM-generated summary of a day's (or week's) platform activity.

    One row per (owner, period, anchor date); regeneration upserts in place.
    ``stats`` stores the collected activity counters as a JSON string so the
    frontend can render metric cards next to the narrative.
    """

    __tablename__ = "activity_reports"
    __table_args__ = (
        UniqueConstraint("owner_id", "period", "report_date", name="uq_report_owner_period_date"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    period: Mapped[str] = mapped_column(String(16), nullable=False, default="daily")
    report_date: Mapped[date] = mapped_column(Date, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False, default="")
    stats: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    model_used: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    is_fallback: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(TZDateTime, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(TZDateTime, default=utcnow, onupdate=utcnow)
