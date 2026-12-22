"""User-confirmed findings for later reviews."""

import uuid
from datetime import datetime
from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column
from app.db.base import Base, TZDateTime, utcnow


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
