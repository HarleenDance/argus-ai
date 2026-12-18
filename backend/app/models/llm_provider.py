"""BYOK (Bring Your Own Key) LLM provider models."""

from __future__ import annotations

import uuid

from sqlalchemy import Boolean, Float, ForeignKey, Integer, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TZDateTime, utcnow


class LLMProvider(Base):
    """A user-owned OpenAI-compatible model provider (BYOK).

    api_key is stored encrypted (Fernet, key derived from JWT_SECRET) and only
    decrypted in-memory right before an LLM invocation. At most one provider
    per user may be active (is_active=True); the active provider overrides the
    global LLM_* settings for that user's AI calls.
    """

    __tablename__ = "llm_providers"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    name: Mapped[str] = mapped_column(String(64))
    base_url: Mapped[str] = mapped_column(String(255))
    api_key_cipher: Mapped[str] = mapped_column(Text, default="")
    model: Mapped[str] = mapped_column(String(128))
    input_cost_per_1m: Mapped[float] = mapped_column(Float, default=0.0)
    output_cost_per_1m: Mapped[float] = mapped_column(Float, default=0.0)
    is_active: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    last_tested_at: Mapped[TZDateTime | None] = mapped_column(TZDateTime(), nullable=True, default=None)
    last_test_status: Mapped[str] = mapped_column(String(16), default="", server_default="")
    last_test_detail: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[TZDateTime] = mapped_column(TZDateTime(), default=utcnow, index=True)
    updated_at: Mapped[TZDateTime] = mapped_column(TZDateTime(), default=utcnow, onupdate=utcnow)
