"""Team knowledge base ORM model (lessons, standards, and reusable patterns).

The knowledge base is the "gets stronger with use" gear of the platform:
human review rejections and reviewer notes are captured as lessons, and
enabled entries are injected into SDD decomposition, TDD generation, and
code-review prompts as team context.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Boolean, ForeignKey, Index, Integer, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column
import sqlalchemy as sa

from app.db.base import Base, JSONType, TZDateTime, utcnow


class TeamKnowledge(Base):
    """A single team knowledge entry (standard / lesson / pattern)."""

    __tablename__ = "team_knowledge"
    __table_args__ = (
        Index(
            "ix_team_knowledge_owner_type",
            "owner_id",
            "k_type",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    k_type: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="lesson",
        server_default="lesson",
        index=True,
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False, default="")
    source: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="human",
        server_default="human",
    )
    source_ref: Mapped[dict] = mapped_column(JSONType, nullable=True)
    usage_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default="0",
    )
    enabled: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default=sa.true(),
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime(),
        nullable=False,
        default=utcnow,
        server_default=func.now(),
        index=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime(),
        nullable=False,
        default=utcnow,
        server_default=func.now(),
    )
