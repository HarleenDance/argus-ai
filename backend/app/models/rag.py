"""RAG embedding index ORM model: semantic search over team history.

Each row indexes one retrievable record (requirement / task / knowledge entry)
for the RAG retrieval layer. Embeddings are stored as JSON float arrays so the
table works identically on SQLite and PostgreSQL — when no embedding provider
is reachable the service degrades to keyword search over the same rows.
"""

from __future__ import annotations

import uuid
from datetime import datetime

import sqlalchemy as sa
from sqlalchemy import ForeignKey, Index, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TZDateTime, utcnow

RAG_SOURCE_TYPES = ("requirement", "task", "knowledge", "tdd_failure", "workspace_file")


class RagChunk(Base):
    """One indexed record for similarity retrieval (one row per source)."""

    __tablename__ = "rag_chunks"
    __table_args__ = (
        Index(
            "ix_rag_chunks_owner_type",
            "owner_id",
            "source_type",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    source_type: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="requirement",
        server_default="requirement",
        index=True,
    )
    # String (not UUID) so knowledge ids, task ids, and requirement ids share one column.
    source_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    content: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # JSON-encoded list[float]; NULL when embedding is unavailable (keyword mode only).
    embedding: Mapped[str | None] = mapped_column(Text, nullable=True)
    embedding_model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime(),
        nullable=False,
        default=utcnow,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime(),
        nullable=False,
        default=utcnow,
        server_default=func.now(),
    )
    enabled: Mapped[bool] = mapped_column(
        sa.Boolean,
        nullable=False,
        default=True,
        server_default=sa.true(),
    )
