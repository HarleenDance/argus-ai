"""Team governance, integration checkpoints and resumable project work."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import BigInteger, ForeignKey, ForeignKeyConstraint, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, JSONType, TZDateTime, utcnow


class Created:
    created_at: Mapped[datetime] = mapped_column(TZDateTime(), default=utcnow)


class Department(Created, Base):
    __tablename__ = "departments"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    path: Mapped[str] = mapped_column(String(240), unique=True)


class DepartmentUser(Created, Base):
    __tablename__ = "department_users"

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    department_id: Mapped[UUID] = mapped_column(ForeignKey("departments.id", ondelete="CASCADE"), index=True)


class ProjectAudit(Created, Base):
    __tablename__ = "project_audit"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[UUID | None] = mapped_column(ForeignKey("team_projects.id"), index=True)
    actor_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    action: Mapped[str] = mapped_column(String(48))
    subject: Mapped[str] = mapped_column(String(240), default="")


class ProjectArchive(Created, Base):
    __tablename__ = "project_archives"

    project_id: Mapped[UUID] = mapped_column(ForeignKey("team_projects.id"), primary_key=True)


class ProjectBuild(Created, Base):
    """High water mark per configured project workflow."""
    __tablename__ = "project_builds"

    project_id: Mapped[UUID] = mapped_column(ForeignKey("team_projects.id"), primary_key=True)
    source: Mapped[str] = mapped_column(String(512))
    sha: Mapped[str] = mapped_column(String(40))
    run_id: Mapped[int] = mapped_column(BigInteger)
    number: Mapped[int] = mapped_column(BigInteger)
    attempt: Mapped[int]
    phase: Mapped[int]
    state: Mapped[str] = mapped_column(String(32))
    updated_at: Mapped[datetime] = mapped_column(TZDateTime(), default=utcnow, onupdate=utcnow)


class SharedSource(Created):
    project_id: Mapped[UUID] = mapped_column(index=True)
    requirement_id: Mapped[UUID]


def source_fk():
    return ForeignKeyConstraint(["project_id", "requirement_id"],
                                ["project_requirements.project_id", "project_requirements.requirement_id"],
                                ondelete="CASCADE")


class CIWatch(SharedSource, Base):
    __tablename__ = "project_ci_watches"
    __table_args__ = (source_fk(), UniqueConstraint("requirement_id"))

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    source: Mapped[str] = mapped_column(String(512))


class ProjectJob(SharedSource, Base):
    __tablename__ = "project_jobs"
    __table_args__ = (source_fk(),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    author_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    status: Mapped[str] = mapped_column(String(16), default="queued", index=True)
    fingerprint: Mapped[str] = mapped_column(String(64))
    checkpoint: Mapped[int] = mapped_column(default=0)
    # Results are reviewed by the author before any use. No code execution.
    outputs: Mapped[list] = mapped_column(JSONType, default=list)
    lease: Mapped[str | None] = mapped_column(String(32))
    error: Mapped[str] = mapped_column(String(200), default="")
    updated_at: Mapped[datetime] = mapped_column(TZDateTime(), default=utcnow, onupdate=utcnow)


class NoteRevision(Created, Base):
    __tablename__ = "project_note_revisions"
    __table_args__ = (UniqueConstraint("note_id", "version"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    note_id: Mapped[UUID] = mapped_column(ForeignKey("project_notes.id", ondelete="CASCADE"))
    version: Mapped[int]
    title: Mapped[str] = mapped_column(String(100))
    body: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(String(16))


class SandboxRequest(Created, Base):
    """Short-lived queue, never exported. The worker has no API listener."""
    __tablename__ = "sandbox_requests"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    expires_at: Mapped[datetime] = mapped_column(TZDateTime(), index=True)
    status: Mapped[str] = mapped_column(String(16), index=True)
    source: Mapped[str] = mapped_column(Text)
    timeout: Mapped[int]
    result: Mapped[dict | None] = mapped_column(JSONType, nullable=True)
