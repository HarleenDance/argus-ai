"""Prompt self-evolution insight ORM model (v0.25.0).

Closes the loop: failed LLM invocations are aggregated, an AI-generated
prompt-improvement suggestion is persisted here, and adopting an insight
writes it into the team knowledge base so future prompts get stronger.
"""

from __future__ import annotations

import uuid
from datetime import datetime

import sqlalchemy as sa
from sqlalchemy import Boolean, ForeignKey, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, JSONType, TZDateTime, utcnow


class PromptInsight(Base):
    """One AI-generated prompt improvement suggestion built from failure stats."""

    __tablename__ = "prompt_insights"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    failure_digest: Mapped[dict | None] = mapped_column(
        JSONType,
        nullable=True,
        comment="Aggregated failure telemetry the suggestion was derived from",
    )
    suggestion_text: Mapped[str] = mapped_column(Text, nullable=False, default="")
    model_used: Mapped[str] = mapped_column(
        String(128),
        nullable=False,
        default="deterministic-fallback",
        server_default="deterministic-fallback",
    )
    is_fallback: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=sa.false(),
    )
    status: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="pending",
        server_default="pending",
        index=True,
        comment="pending | adopted | dismissed",
    )
    adopted_knowledge_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("team_knowledge.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime(),
        nullable=False,
        default=utcnow,
        server_default=func.now(),
        index=True,
    )
