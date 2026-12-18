"""SDD requirement and TDD task ORM models."""

from __future__ import annotations

import uuid
from datetime import date, datetime

from sqlalchemy import Date, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, JSONType, TZDateTime, utcnow


class Requirement(Base):
    """Spec-driven development requirement document and its decomposition state."""

    __tablename__ = "requirements"
    __table_args__ = (
        Index(
            "ix_requirements_owner_status",
            "owner_id",
            "status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    priority: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="medium",
        server_default="medium",
    )
    language: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="python",
        server_default="python",
    )
    status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="draft",
        server_default="draft",
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime(),
        nullable=False,
        default=utcnow,
        server_default=func.now(),
        index=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime(),
        nullable=False,
        default=utcnow,
        server_default=func.now(),
    )
    decomposed_at: Mapped[datetime | None] = mapped_column(TZDateTime(), nullable=True)
    pipeline_stage: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="requirement",
        server_default="requirement",
        index=True,
    )

    tasks: Mapped[list["RequirementTask"]] = relationship(
        back_populates="requirement",
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by="RequirementTask.order_index",
    )


class RequirementTask(Base):
    """A single decomposed task tracked through the TDD lifecycle."""

    __tablename__ = "requirement_tasks"
    __table_args__ = (
        Index(
            "ix_requirement_tasks_requirement_order",
            "requirement_id",
            "order_index",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    requirement_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("requirements.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    order_index: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default="0",
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    acceptance_criteria: Mapped[list[str]] = mapped_column(
        JSONType,
        nullable=False,
        default=list,
    )
    priority: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="medium",
        server_default="medium",
    )
    language: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="python",
        server_default="python",
    )
    status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="pending",
        server_default="pending",
        index=True,
    )
    test_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    implementation_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_test_status: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="not_run",
        server_default="not_run",
    )
    last_test_output: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Line coverage (%) of implementation_code measured by the sandbox TDD
    # runner via ``sys.settrace``; NULL when the suite fell back to static
    # checks where no trustworthy number exists.
    last_coverage_percent: Mapped[float | None] = mapped_column(Float, nullable=True)
    last_test_mode: Mapped[str | None] = mapped_column(String(24))
    evidence_version: Mapped[str] = mapped_column(String(32), default="initial", server_default="initial")
    assignment_round: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # v0.26.0 WorkBuddy-style assignment: who is responsible for this task
    # (nullable, cross-user collaboration) and the target due date.
    assignee_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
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

    requirement: Mapped["Requirement"] = relationship(back_populates="tasks")

    def invalidate_tests(self) -> None:
        """New content must not inherit a previous run's results or sign-off."""
        self.evidence_version = uuid.uuid4().hex
        self.last_test_status = "not_run"
        self.last_test_output = None
        self.last_test_mode = None
        self.last_coverage_percent = None


class HandoffEvent(Base):
    """Immutable exchange between one task's owner and its current assignee."""

    __tablename__ = "handoff_events"
    __table_args__ = (UniqueConstraint("task_id", "assignment_round", "sequence"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    task_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("requirement_tasks.id", ondelete="CASCADE"))
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    assignment_round: Mapped[int] = mapped_column(Integer)
    sequence: Mapped[int] = mapped_column(Integer)
    evidence_version: Mapped[str] = mapped_column(String(32))
    action: Mapped[str] = mapped_column(String(16))
    note: Mapped[str] = mapped_column(Text)
    reference: Mapped[str] = mapped_column(Text, default="")
    criteria: Mapped[list[str]] = mapped_column(JSONType, default=list)
    test_mode: Mapped[str | None] = mapped_column(String(24))
    test_status: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(TZDateTime(), default=utcnow)
