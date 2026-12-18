"""Full JSON backup + scheduled disk snapshots (v0.25.0).

Exports the platform's business data as one JSON document (safe for sharing
between friends / migrating installs) and periodically writes snapshots to
BACKUP_DIR, pruning beyond BACKUP_KEEP_COUNT. Secrets (password hashes,
provider API keys, terminal credentials) are never exported.
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import settings
from app.db.base import utcnow
from app.models import (
    Deployment,
    EvalCase,
    EvalRun,
    HandoffEvent,
    LLMUsageLog,
    ProjectMember,
    ProjectNote,
    Department,
    DepartmentUser,
    ProjectArchive,
    ProjectAudit,
    ProjectBuild,
    CIWatch,
    ProjectJob,
    QualityRun,
    QualitySchedule,
    NoteRevision,
    ProjectRequirement,
    PromptInsight,
    Requirement,
    RequirementTask,
    Review,
    ReviewIssue,
    SddDocument,
    SddTemplate,
    TeamKnowledge,
    TeamProject,
    User,
)

logger = logging.getLogger(__name__)

# (json section, model, excluded secret/derived columns)
_EXPORT_TABLES: list[tuple[str, type, tuple[str, ...]]] = [
    ("users", User, ("password_hash",)),
    ("requirements", Requirement, ()),
    ("requirement_tasks", RequirementTask, ()),
    ("handoff_events", HandoffEvent, ()),
    ("team_projects", TeamProject, ()),
    ("project_members", ProjectMember, ()),
    ("project_requirements", ProjectRequirement, ()),
    ("project_notes", ProjectNote, ()),
    ("departments", Department, ()),
    ("department_users", DepartmentUser, ()),
    ("project_archives", ProjectArchive, ()),
    ("project_audit", ProjectAudit, ()),
    ("project_builds", ProjectBuild, ()),
    ("project_ci_watches", CIWatch, ()),
    ("project_jobs", ProjectJob, ()),
    ("project_note_revisions", NoteRevision, ()),
    ("reviews", Review, ()),
    ("review_issues", ReviewIssue, ()),
    ("quality_runs", QualityRun, ("lease", "batches")),
    ("quality_schedules", QualitySchedule, ()),
    ("team_knowledge", TeamKnowledge, ()),
    ("sdd_templates", SddTemplate, ()),
    ("sdd_documents", SddDocument, ()),
    ("eval_cases", EvalCase, ()),
    ("eval_runs", EvalRun, ()),
    ("deployments", Deployment, ()),
    ("prompt_insights", PromptInsight, ()),
    ("llm_usage_logs", LLMUsageLog, ()),
]

BACKUP_FILE_PREFIX = "argus-backup-"
BACKUP_FILE_SUFFIX = ".json"


def _jsonify(value: Any) -> Any:
    """Convert ORM column values into JSON-safe primitives."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, (list, tuple)):
        return [_jsonify(v) for v in value]
    if isinstance(value, dict):
        return {str(k): _jsonify(v) for k, v in value.items()}
    return str(value)


def _row_to_dict(row: Any, exclude: tuple[str, ...]) -> dict[str, Any]:
    data = {c.key: getattr(row, c.key) for c in row.__table__.columns}
    for col in exclude:
        data.pop(col, None)
    return {key: _jsonify(value) for key, value in data.items()}


async def build_backup_payload(session_factory: async_sessionmaker[AsyncSession]) -> dict:
    """Dump all exportable tables into one JSON-able backup document."""
    counts: dict[str, int] = {}
    sections: dict[str, list[dict]] = {}
    async with session_factory() as session:
        for section, model, exclude in _EXPORT_TABLES:
            rows = list(
                (await session.execute(select(model).order_by(model.created_at))).scalars().all()
            )
            sections[section] = [_row_to_dict(row, exclude) for row in rows]
            counts[section] = len(rows)
    return {
        "meta": {
            "app": settings.APP_NAME,
            "version": settings.APP_VERSION,
            "exported_at": utcnow().isoformat(),
            "generated_at_unix": datetime.now(timezone.utc).timestamp(),
            "counts": counts,
            "excluded_tables": [
                "sandbox_requests",
                "llm_providers",
                "terminal_hosts",
                "chat_sessions",
                "chat_messages",
            ],
            "notes": "密钥与凭据（密码哈希、Provider API Key、终端凭据）永不导出。",
        },
        **sections,
    }


def render_backup_json(payload: dict) -> str:
    return json.dumps(payload, ensure_ascii=False, indent=2)


def backup_dir() -> Path:
    return Path(settings.BACKUP_DIR)


def _timestamped_name(now: datetime) -> str:
    return f"{BACKUP_FILE_PREFIX}{now.strftime('%Y%m%d-%H%M%S')}{BACKUP_FILE_SUFFIX}"


async def run_backup(session_factory: async_sessionmaker[AsyncSession]) -> Path:
    """Write one timestamped JSON snapshot into BACKUP_DIR and prune old ones."""
    target_dir = backup_dir()
    target_dir.mkdir(parents=True, exist_ok=True)
    payload = await build_backup_payload(session_factory)
    target = target_dir / _timestamped_name(utcnow())
    target.write_text(render_backup_json(payload), encoding="utf-8")
    pruned = prune_old_backups(target_dir, keep=int(settings.BACKUP_KEEP_COUNT))
    logger.info("Backup written to %s (%d bytes, pruned %d old files)", target, target.stat().st_size, pruned)
    return target


def prune_old_backups(target_dir: Path, *, keep: int) -> int:
    """Delete the oldest backups beyond ``keep``; returns number removed."""
    keep = max(0, keep)
    files = sorted(
        (p for p in target_dir.glob(f"{BACKUP_FILE_PREFIX}*{BACKUP_FILE_SUFFIX}") if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    removed = 0
    for stale in files[keep:]:
        try:
            stale.unlink()
            removed += 1
        except OSError:  # pragma: no cover - defensive fs guard
            logger.warning("Failed to prune backup %s", stale)
    return removed


def list_backups(target_dir: Path | None = None) -> list[dict]:
    """List existing backup snapshots (name, bytes, mtime) newest first."""
    directory = target_dir if target_dir is not None else backup_dir()
    if not directory.exists():
        return []
    entries: list[dict] = []
    for path in directory.glob(f"{BACKUP_FILE_PREFIX}*{BACKUP_FILE_SUFFIX}"):
        if not path.is_file():
            continue
        stat = path.stat()
        entries.append(
            {
                "filename": path.name,
                "size_bytes": stat.st_size,
                "created_at": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
            }
        )
    entries.sort(key=lambda e: e["created_at"], reverse=True)
    return entries


_backup_task: asyncio.Task | None = None


async def _backup_loop(session_factory: async_sessionmaker[AsyncSession]) -> None:
    """Periodically snapshot the database to disk (never crashes the app)."""
    interval_seconds = max(300, int(settings.BACKUP_INTERVAL_HOURS) * 3600)
    while True:
        await asyncio.sleep(interval_seconds)
        try:
            await run_backup(session_factory)
        except Exception:  # noqa: BLE001 - the scheduler must survive any failure
            logger.exception("Scheduled backup failed; will retry next cycle")


def start_backup_scheduler(session_factory: async_sessionmaker[AsyncSession]) -> asyncio.Task | None:
    """Launch the background backup loop unless disabled or already running."""
    global _backup_task
    if not settings.BACKUP_ENABLED:
        logger.info("Scheduled backups disabled (BACKUP_ENABLED=false)")
        return None
    if _backup_task is not None and not _backup_task.done():
        return _backup_task
    _backup_task = asyncio.create_task(_backup_loop(session_factory))
    logger.info(
        "Scheduled backups enabled: every %dh into %s (keep %d)",
        int(settings.BACKUP_INTERVAL_HOURS),
        settings.BACKUP_DIR,
        int(settings.BACKUP_KEEP_COUNT),
    )
    return _backup_task


def stop_backup_scheduler() -> None:
    """Cancel the background backup loop (app shutdown / tests)."""
    global _backup_task
    if _backup_task is not None and not _backup_task.done():
        _backup_task.cancel()
    _backup_task = None
