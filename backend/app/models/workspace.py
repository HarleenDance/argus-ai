"""Workspace file model backing the AI code editor experience."""

from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TZDateTime, utcnow


class WorkspaceFile(Base):
    """A virtual file living in the AI workspace.

    Files either stand alone or stay linked to an SDD/TDD task
    (source_type tdd_impl / tdd_test) so editor saves flow back
    into the task lifecycle. ``path`` holds the POSIX-style relative
    directory ("" for root-level files) so a whole project folder
    imported via the batch endpoint keeps its tree structure.
    """

    __tablename__ = "workspace_files"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    path: Mapped[str] = mapped_column(
        String(512), default="", server_default="", nullable=False
    )
    filename: Mapped[str] = mapped_column(String(255))
    language: Mapped[str] = mapped_column(String(32), default="python")
    content: Mapped[str] = mapped_column(Text, default="")
    source_type: Mapped[str] = mapped_column(String(32), default="general")
    task_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("requirement_tasks.id", ondelete="SET NULL"), nullable=True, index=True
    )
    requirement_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("requirements.id", ondelete="SET NULL"), nullable=True, index=True
    )
    created_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, index=True)
    updated_at: Mapped[TZDateTime] = mapped_column(TZDateTime, default=utcnow, onupdate=utcnow)
