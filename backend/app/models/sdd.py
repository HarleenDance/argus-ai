"""SDD requirement factory models: document templates and generated documents."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Boolean, ForeignKey, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, JSONType, TZDateTime, utcnow


class SddTemplate(Base):
    """A reusable SDD document template (built-in system or user-defined).

    ``sections`` is an ordered list of ``{"key", "title", "hint"}`` dicts that
    defines the document structure: acceptance criteria, data contracts,
    evaluation plans, technical design, architecture decisions, etc.
    """

    __tablename__ = "sdd_templates"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # NULL owner = built-in system template visible to everyone.
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # [{"key": "background", "title": "背景与目标", "hint": "..."}]
    sections: Mapped[list[dict]] = mapped_column(JSONType, nullable=False, default=list)
    is_system: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false",
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now()
    )


class SddDocument(Base):
    """A structured SDD document generated from a template by keywords or edited by hand.

    ``content`` holds ``{"sections": [{"key", "title", "content"}]}``; converting
    serializes the whole document into a requirement's description for the SDD
    pipeline (decompose -> TDD -> review -> gate).
    """

    __tablename__ = "sdd_documents"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    template_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("sdd_templates.id", ondelete="SET NULL"),
        nullable=True,
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    keywords: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # {"sections": [{"key", "title", "content"}]}
    content: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    # draft | generated | converted
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default="generated", server_default="generated"
    )
    requirement_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("requirements.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now()
    )

    template: Mapped["SddTemplate"] = relationship()
