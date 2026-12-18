"""Private review runs. Only finished findings enter the shared review data model."""
from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, JSONType, TZDateTime, utcnow


class QualityRun(Base):
    __tablename__ = "quality_runs"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(150))
    kind: Mapped[str] = mapped_column(String(16))
    scope: Mapped[str] = mapped_column(String(64), index=True)
    state: Mapped[str] = mapped_column(String(20), index=True)
    lease: Mapped[str | None] = mapped_column(String(32))
    message: Mapped[str] = mapped_column(Text, default="")
    config: Mapped[dict] = mapped_column(JSONType)
    manifest: Mapped[dict] = mapped_column(JSONType)
    # Input batches stay in the DB for pause/retry only. Never sent to the browser or business backups.
    batches: Mapped[list] = mapped_column(JSONType)
    trace: Mapped[list] = mapped_column(JSONType, default=list)
    result: Mapped[dict] = mapped_column(JSONType, default=dict)
    baseline_id: Mapped[UUID | None] = mapped_column()
    report_id: Mapped[UUID | None] = mapped_column(ForeignKey("reviews.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(TZDateTime(), default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(TZDateTime(), default=utcnow, onupdate=utcnow)


class QualitySchedule(Base):
    __tablename__ = "quality_schedules"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    config: Mapped[dict] = mapped_column(JSONType)
    scope: Mapped[str] = mapped_column(String(64))
    days: Mapped[int]
    next_at: Mapped[datetime] = mapped_column(TZDateTime(), index=True)
    last_message: Mapped[str] = mapped_column(String(200), default="")
    created_at: Mapped[datetime] = mapped_column(TZDateTime(), default=utcnow)
