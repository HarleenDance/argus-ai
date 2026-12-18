"""Custom instruction library ORM model (v0.26.0 Trae parity)."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TZDateTime, utcnow


class Instruction(Base):
    """A user-defined reusable prompt saved to a personal instruction library.

    Names are unique per owner so re-saving an existing name is an explicit
    conflict (the frontend offers update instead). ``usage_count`` tracks how
    often the instruction was inserted into a chat / composer input.
    """

    __tablename__ = "instructions"
    __table_args__ = (
        UniqueConstraint("owner_id", "name", name="uq_instruction_owner_name"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    description: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    content: Mapped[str] = mapped_column(Text, nullable=False)
    usage_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(TZDateTime, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(TZDateTime, default=utcnow, onupdate=utcnow)
