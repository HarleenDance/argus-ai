"""Model arena models: golden eval cases harvested from real usage + eval run history."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Boolean, Float, ForeignKey, Index, Integer, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, JSONType, TZDateTime, utcnow

EvalPipeline = str  # 'sdd' | 'tests' | 'impl' | 'review'


class EvalCase(Base):
    """A golden sample harvested from real pipeline output (input + expected).

    ``quality`` marks golden samples (tests green + coverage met) apart from
    counter-examples (recorded failures). ``confirmed`` marks human-reviewed
    samples that stay stable across runs.
    """

    __tablename__ = "eval_cases"
    __table_args__ = (
        Index(
            "ix_eval_cases_owner_pipeline",
            "owner_id",
            "pipeline",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    # 'sdd' | 'tests' | 'impl' | 'review'
    pipeline: Mapped[str] = mapped_column(String(16), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    # Prompt input: requirement text / task title + acceptance / diff.
    input_text: Mapped[str] = mapped_column(Text, nullable=False)
    # Golden output: expected tasks JSON / code / review summary.
    expected_text: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # 'golden' | 'failure'
    quality: Mapped[str] = mapped_column(
        String(16), nullable=False, default="golden", server_default="golden"
    )
    # Source record id (requirement/task/review) for dedup and traceability.
    source_type: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    source_id: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    confirmed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now()
    )


class EvalRun(Base):
    """One arena run: the active model executed against golden cases of a pipeline."""

    __tablename__ = "eval_runs"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    pipeline: Mapped[str] = mapped_column(String(16), nullable=False)
    model_used: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    is_fallback: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    passed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    pass_rate: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    # running | completed | failed
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default="completed", server_default="completed"
    )
    # [{"case_id", "name", "passed", "detail"}]
    results: Mapped[list[dict]] = mapped_column(JSONType, nullable=False, default=list)
    duration_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime(), nullable=False, default=utcnow, server_default=func.now(), index=True
    )
