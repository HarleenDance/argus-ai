"""User-confirmed findings for later reviews."""

import uuid
from datetime import datetime
from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column
from app.db.base import Base, TZDateTime, utcnow, JSONType


class DefectMemory(Base):
    __tablename__ = "defect_memories"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    repo: Mapped[str] = mapped_column(String(255), index=True)
    path: Mapped[str] = mapped_column(String(512))
    cause: Mapped[str] = mapped_column(String(700))
    remedy: Mapped[str] = mapped_column(String(700))
    active: Mapped[bool] = mapped_column(default=True)
    expires: Mapped[datetime] = mapped_column(TZDateTime())
    updated: Mapped[datetime] = mapped_column(TZDateTime(), default=utcnow, onupdate=utcnow)

class LabRecord(Base):
    """Owner-scoped versioned decisions and immutable evidence snapshots."""
    __tablename__ = "lab_records"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    repo: Mapped[str] = mapped_column(String(255), index=True)
    review_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("reviews.id", ondelete="SET NULL"), index=True)
    kind: Mapped[str] = mapped_column(String(32), index=True)
    data: Mapped[dict] = mapped_column(JSONType)
    created: Mapped[datetime] = mapped_column(TZDateTime(), default=utcnow)
    revision: Mapped[int] = mapped_column(default=1)
    __mapper_args__ = {"version_id_col": revision}
