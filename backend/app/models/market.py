"""Plugin marketplace models: per-user installs of catalog plugins."""

from __future__ import annotations

import uuid

from sqlalchemy import Boolean, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TZDateTime, utcnow


class PluginInstall(Base):
    """A user's installation record of a marketplace plugin.

    Installing a plugin copies its bundled skill prompts into the user's skill
    center (``source='market'``); ``skill_ids`` remembers which rows belong to
    this install so enable/disable/uninstall can manage them as one unit.
    """

    __tablename__ = "plugin_installs"
    __table_args__ = (UniqueConstraint("owner_id", "plugin_slug", name="uq_plugin_install"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    plugin_slug: Mapped[str] = mapped_column(String(64), index=True)
    plugin_name: Mapped[str] = mapped_column(String(128), default="")
    plugin_version: Mapped[str] = mapped_column(String(32), default="1.0.0")
    is_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    skill_ids: Mapped[str] = mapped_column(Text, default="[]")  # JSON list of skill UUIDs
    created_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, index=True)
    updated_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, onupdate=utcnow)
