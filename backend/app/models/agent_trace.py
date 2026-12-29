"""Agent execution trace & human-feedback observability ORM model."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy import Boolean, ForeignKey, Index, Integer, Numeric, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, JSONType, TZDateTime, utcnow


class AgentTrace(Base):
    """Structured execution replay trace for AI Agent / Composer / Inline edits.

    Captures redacted prompt preview, step-by-step tool calls/diffs, latency,
    token/cost telemetry, and human acceptance / rejection / rollback feedback
    so bad cases flow straight into the Eval Arena.
    """

    __tablename__ = "agent_traces"
    __table_args__ = (
        Index("ix_agent_traces_owner_created", "owner_id", "created_at"),
        Index("ix_agent_traces_owner_decision", "owner_id", "decision"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    session_id: Mapped[str] = mapped_column(String(64), nullable=False, default="", server_default="")
    # 'agent' | 'composer' | 'inline-edit' | 'checkpoint-rollback' | 'aiops'
    source: Mapped[str] = mapped_column(String(32), nullable=False, default="agent", server_default="agent")
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    prompt_preview: Mapped[str] = mapped_column(Text, nullable=False, default="")
    model_used: Mapped[str] = mapped_column(String(128), nullable=False, default="", server_default="")
    is_fallback: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=sa.false()
    )
    # List of {"step": int, "kind": str, "tool": str, "target": str, "ok": bool, "summary": str, "diff_preview": str, "latency_ms": int}
    steps: Mapped[list[dict]] = mapped_column(JSONType, nullable=False, default=list)
    # 'pending' | 'accepted' | 'rejected' | 'rolled_back'
    decision: Mapped[str] = mapped_column(
        String(24), nullable=False, default="pending", server_default="pending", index=True
    )
    feedback_note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    total_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    estimated_cost_usd: Mapped[Decimal] = mapped_column(
        Numeric(12, 6), nullable=False, default=Decimal("0"), server_default="0"
    )
    latency_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    eval_case_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("eval_cases.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now(), index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now()
    )
