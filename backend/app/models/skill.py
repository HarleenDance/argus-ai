"""Skill center models: AI skills with self-evolution telemetry."""

from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TZDateTime, utcnow


class Skill(Base):
    """A user-owned AI skill whose prompt is injected into platform AI calls.

    Categories decide where a skill applies:
    - ``chat``: AI chat assistant (sidebar assistant / review discussions)
    - ``terminal``: smart terminal AI agent (plan generation)
    - ``universal``: applies to every AI surface
    """

    __tablename__ = "skills"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(String(500), default="")
    category: Mapped[str] = mapped_column(String(32), default="universal")
    prompt: Mapped[str] = mapped_column(Text)
    is_enabled: Mapped[bool] = mapped_column(default=True)
    source: Mapped[str] = mapped_column(String(32), default="manual")  # manual / preset / evolution / market
    usage_count: Mapped[int] = mapped_column(Integer, default=0)
    feedback_useful: Mapped[int] = mapped_column(Integer, default=0)
    feedback_not_useful: Mapped[int] = mapped_column(Integer, default=0)
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, index=True)
    updated_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, onupdate=utcnow)


class SkillEvolutionLog(Base):
    """Audit trail of automatic skill evolution actions (create/disable/suggest)."""

    __tablename__ = "skill_evolution_logs"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    skill_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("skills.id", ondelete="SET NULL"), nullable=True, index=True
    )
    event: Mapped[str] = mapped_column(String(48))  # auto_created / auto_disabled / suggestion
    reason: Mapped[str] = mapped_column(String(500), default="")
    detail: Mapped[str] = mapped_column(Text, default="")  # JSON payload
    created_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, index=True)
