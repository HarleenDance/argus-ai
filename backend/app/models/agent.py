"""Agent platform ORM model: persona + tool set selectable in the chat composer.

An agent is a prompt persona ("who answers") plus a tool set ("what it may
use"). Presets ship as code constants in ``agent_service``; this table holds
market-installed agents and user-created custom agents. Selecting an agent in
the chat dropdown injects its persona and enables its tools for that message.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    ForeignKey,
    String,
    Text,
    Uuid,
    func,
    true as sa_true,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TZDateTime, utcnow


class AgentProfile(Base):
    """A stored agent persona owned by a user (source: custom / market)."""

    __tablename__ = "agent_profiles"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    description: Mapped[str] = mapped_column(String(255), nullable=False, default="", server_default="")
    icon: Mapped[str] = mapped_column(String(8), nullable=False, default="🤖", server_default="🤖")
    system_prompt: Mapped[str] = mapped_column(Text, nullable=False)
    # Comma-separated agent tool keys (subset of llm.agent_tools.AGENT_TOOLS).
    tools: Mapped[str] = mapped_column(String(255), nullable=False, default="", server_default="")
    # custom / market
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="custom", server_default="custom")
    market_slug: Mapped[str] = mapped_column(String(64), nullable=False, default="", server_default="")
    is_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=sa_true()
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now()
    )
