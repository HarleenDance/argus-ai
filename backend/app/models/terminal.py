"""Smart terminal models: SSH hosts, sessions, command audit and agent plans."""

from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from app.db.base import Base, TZDateTime, utcnow


class TerminalHost(Base):
    """A managed SSH server asset.

    Credentials are stored encrypted (Fernet, key derived from JWT_SECRET)
    and are only decrypted in-memory right before opening a connection.
    """

    __tablename__ = "terminal_hosts"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(255))
    host: Mapped[str] = mapped_column(String(255))
    port: Mapped[int] = mapped_column(Integer, default=22)
    username: Mapped[str] = mapped_column(String(128))
    auth_type: Mapped[str] = mapped_column(String(16), default="password")
    secret_cipher: Mapped[str] = mapped_column(Text, default="")
    label: Mapped[str] = mapped_column(String(64), default="dev")
    status: Mapped[str] = mapped_column(String(16), default="unknown")
    status_detail: Mapped[str] = mapped_column(String(255), default="")
    last_checked_at: Mapped[TZDateTime | None] = mapped_column(
        TZDateTime, nullable=True, default=None
    )
    trust_host_key: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, index=True)
    updated_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, onupdate=utcnow)


class TerminalSession(Base):
    """A PTY terminal session bridging browser <-> SSH channel."""

    __tablename__ = "terminal_sessions"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    host_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("terminal_hosts.id", ondelete="CASCADE"), index=True
    )
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[str] = mapped_column(String(16), default="active")
    created_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, index=True)
    closed_at: Mapped[TZDateTime | None] = mapped_column(TZDateTime, nullable=True, default=None)


class TerminalCommand(Base):
    """Audit log for every command executed through the smart terminal."""

    __tablename__ = "terminal_commands"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    host_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("terminal_hosts.id", ondelete="CASCADE"), index=True
    )
    session_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("terminal_sessions.id", ondelete="SET NULL"), nullable=True, index=True
    )
    command: Mapped[str] = mapped_column(Text)
    source: Mapped[str] = mapped_column(String(16), default="manual")  # manual / agent / plan / voice
    risk_level: Mapped[str] = mapped_column(String(16), default="safe")  # safe / confirm / dangerous
    result_action: Mapped[str] = mapped_column(String(16), default="executed")
    exit_code: Mapped[int | None] = mapped_column(Integer, nullable=True, default=None)
    output_excerpt: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, index=True)


class TerminalPlan(Base):
    """An AI agent execution plan: natural language goal -> command steps."""

    __tablename__ = "terminal_plans"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    host_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("terminal_hosts.id", ondelete="CASCADE"), index=True
    )
    goal: Mapped[str] = mapped_column(Text)
    steps: Mapped[list | None] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"), default=list
    )
    status: Mapped[str] = mapped_column(String(16), default="draft")  # draft / running / completed / failed / cancelled
    executed_index: Mapped[int] = mapped_column(Integer, default=-1)
    model: Mapped[str] = mapped_column(String(64), default="")
    is_fallback: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, index=True)
    updated_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, onupdate=utcnow)


class TerminalSnippet(Base):
    """Reusable command snippet library (Termius-style)."""

    __tablename__ = "terminal_snippets"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(String(128))
    command: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, index=True)
    updated_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, onupdate=utcnow)
