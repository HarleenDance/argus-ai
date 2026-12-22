"""Background AI auto-fix runner (v0.18.0): patch generation, workspace apply, and lifecycle."""

from __future__ import annotations

import hashlib
import asyncio
from fastapi import HTTPException
import logging
import time
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.base import utcnow
from app.db.session import async_session_factory
from app.llm.client import LLMStructuredResult, llm, resolve_active_provider
from app.models.autofix import IssueAutoFix
from app.models.llm_usage import LLMUsageLog
from app.models.review import ReviewIssue
from app.models.workspace import WorkspaceFile
from app.services.notification_service import add_notification

logger = logging.getLogger(__name__)

_active_tasks: dict[UUID, asyncio.Task[None]] = {}

_CONTEXT_SIZE_LIMIT = 24_000

_LANGUAGE_BY_EXTENSION = {
    ".py": "python",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".js": "javascript",
    ".jsx": "javascript",
    ".go": "go",
    ".java": "java",
}

_AUTO_FIX_DIR = "autofix"


def _language_from_path(file_path: str) -> str:
    posix = (file_path or "").replace("\\", "/")
    for ext, language in _LANGUAGE_BY_EXTENSION.items():
        if posix.lower().endswith(ext):
            return language
    return "python"


def _basename(file_path: str) -> str:
    posix = (file_path or "").replace("\\", "/").strip("/")
    return posix.split("/")[-1] if posix else "patch.py"


async def find_workspace_file(
    db: AsyncSession, owner_id: UUID | None, file_path: str
) -> WorkspaceFile | None:
    """Match an issue's file_path against the owner's workspace files.

    Exact ``path/filename`` match wins; a bare ``filename`` match is the
    fallback so review issues raised on root-level files still resolve.
    """
    if owner_id is None:
        return None
    posix = (file_path or "").replace("\\", "/").strip("/")
    basename = posix.split("/")[-1] if posix else ""
    if not basename:
        return None

    rows = list(
        (
            await db.execute(
                select(WorkspaceFile).where(
                    WorkspaceFile.owner_id == owner_id,
                    WorkspaceFile.filename == basename,
                )
            )
        )
        .scalars()
        .all()
    )
    if not rows:
        return None
    for row in rows:
        full = f"{row.path}/{row.filename}" if row.path else row.filename
        if full == posix:
            return row
    return rows[0] if len(rows) == 1 and not rows[0].path else None


def fingerprint(value):
    return hashlib.sha256(value.encode()).hexdigest()


def check_source(fix, target):
    meta = fix.validation or {}
    if (not target or meta.get("source_id") != str(target.id)
            or meta.get("source_hash") != fingerprint(target.content)):
        raise HTTPException(409, "原文件已变更或缺少版本记录，请重新生成补丁")


async def run_autofix_task(
    issue_id: UUID,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> None:
    """Execute pending -> running -> completed/failed for one issue auto-fix."""
    factory = session_factory or async_session_factory
    t0 = time.perf_counter()

    try:
        # Step 1: load issue + fix row + workspace context in a short session.
        async with factory() as session:
            issue = (
                await session.execute(select(ReviewIssue).where(ReviewIssue.id == issue_id))
            ).scalar_one_or_none()
            if issue is None:
                logger.warning("Auto-fix: issue %s not found", issue_id)
                return
            fix = (
                await session.execute(
                    select(IssueAutoFix).where(IssueAutoFix.issue_id == issue_id)
                )
            ).scalar_one_or_none()
            if fix is None:
                logger.warning("Auto-fix: record for issue %s disappeared", issue_id)
                return

            owner_id = issue.owner_id
            review_id = issue.review_id
            issue_title = issue.title
            severity = issue.severity
            category = issue.category
            file_path = issue.file_path
            line_number = issue.line_number
            description = issue.description
            suggestion = issue.suggestion

            workspace_file = await find_workspace_file(session, owner_id, file_path)
            if workspace_file is not None and (workspace_file.content or "").strip() and len(workspace_file.content) <= _CONTEXT_SIZE_LIMIT:
                context_mode = "full_file"
                context_code = workspace_file.content[:_CONTEXT_SIZE_LIMIT]
                language = workspace_file.language
            else:
                context_mode = "snippet"
                context_code = issue.evidence_snippet or ""
                language = _language_from_path(file_path)

            fix.status = "running"
            fix.context_mode = context_mode
            fix.validation = ({"state": "unverified", "source_id": str(workspace_file.id),
                               "source_hash": fingerprint(context_code)} if context_mode == "full_file" else None)
            fix.error_message = None
            await session.commit()

        # Step 2: LLM patch generation (no DB session held across the HTTP call).
        provider_override = (
            await resolve_active_provider(factory, owner_id) if owner_id is not None else None
        )
        llm_res: LLMStructuredResult = await llm.fix_code(
            title=issue_title,
            severity=severity,
            category=category,
            file_path=file_path,
            line_number=line_number,
            description=description,
            suggestion=suggestion,
            language=language,
            full_file_mode=context_mode == "full_file",
            context_code=context_code,
            db=None,
            user_id=owner_id,
            review_id=review_id,
            issue_id=issue_id,
            provider_override=provider_override,
        )
        fix_output = llm_res.data

        # Step 3: persist result, usage log, and completion notification.
        async with factory() as session:
            fix = (
                await session.execute(
                    select(IssueAutoFix).where(IssueAutoFix.issue_id == issue_id)
                )
            ).scalar_one_or_none()
            if fix is None:
                return
            fix.status = "completed"
            fix.patch_code = fix_output.patch_code
            fix.explanation = fix_output.explanation
            fix.confidence = (fix_output.confidence or "medium")[:16]
            fix.model_used = (llm_res.model or "")[:128]
            fix.is_fallback = llm_res.is_fallback
            fix.error_message = None
            fix.completed_at = utcnow()

            session.add(
                LLMUsageLog(
                    user_id=owner_id,
                    review_id=review_id,
                    issue_id=issue_id,
                    operation="auto_fix",
                    model=(llm_res.model or "unknown")[:128],
                    prompt_tokens=llm_res.prompt_tokens,
                    completion_tokens=llm_res.completion_tokens,
                    total_tokens=llm_res.total_tokens,
                    estimated_cost_usd=llm_res.estimated_cost_usd,
                    latency_ms=llm_res.latency_ms,
                    status=llm_res.status,
                    is_fallback=llm_res.is_fallback,
                    error_message=(
                        llm_res.error_message[:1000] if llm_res.error_message else None
                    ),
                )
            )
            add_notification(
                session,
                owner_id=owner_id,
                type="success" if not llm_res.is_fallback else "warning",
                title=f"AI 修复已生成：{issue_title}"[:255],
                body=(
                    f"位置 {file_path}"
                    + (f":{line_number}" if line_number is not None else "")
                    + f" · 置信度 {fix_output.confidence or 'medium'}"
                    + f" · 模型 {llm_res.model}"
                    + (f"\n{fix_output.explanation[:400]}" if fix_output.explanation else "")
                ),
                source="autofix",
            )
            await session.commit()

        duration_ms = max(0, int((time.perf_counter() - t0) * 1000))
        logger.info(
            "Auto-fix for issue %s completed in %dms (model=%s fallback=%s)",
            issue_id,
            duration_ms,
            llm_res.model,
            llm_res.is_fallback,
        )

    except Exception as exc:
        logger.exception("Auto-fix task for issue %s failed: %s", issue_id, exc)
        err_text = str(exc) or type(exc).__name__
        try:
            async with factory() as session:
                issue = (
                    await session.execute(
                        select(ReviewIssue).where(ReviewIssue.id == issue_id)
                    )
                ).scalar_one_or_none()
                fix = (
                    await session.execute(
                        select(IssueAutoFix).where(IssueAutoFix.issue_id == issue_id)
                    )
                ).scalar_one_or_none()
                if fix is not None:
                    fix.status = "failed"
                    fix.error_message = err_text[:2000]
                    fix.completed_at = utcnow()
                if issue is not None:
                    add_notification(
                        session,
                        owner_id=issue.owner_id,
                        type="critical",
                        title=f"AI 修复失败：{issue.title}"[:255],
                        body=f"错误：{err_text[:800]}",
                        source="autofix",
                    )
                await session.commit()
        except Exception:
            logger.exception("Failed to persist failure status for auto-fix %s", issue_id)


def launch_autofix_task(
    issue_id: UUID,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> asyncio.Task[None]:
    """Launch and track an async background auto-fix task."""
    existing = _active_tasks.get(issue_id)
    if existing is not None and not existing.done():
        return existing

    task = asyncio.create_task(run_autofix_task(issue_id, session_factory=session_factory))
    _active_tasks[issue_id] = task

    def _cleanup(done_task: asyncio.Task[None]) -> None:
        if _active_tasks.get(issue_id) is done_task:
            _active_tasks.pop(issue_id, None)

    task.add_done_callback(_cleanup)
    return task


async def drain_autofix_tasks(timeout: float = 30.0) -> None:
    """Await all currently active background auto-fix tasks (test teardown)."""
    pending = [task for task in list(_active_tasks.values()) if not task.done()]
    if pending:
        await asyncio.wait_for(asyncio.gather(*pending, return_exceptions=True), timeout=timeout)


async def apply_autofix_patch(
    db: AsyncSession, fix: IssueAutoFix, issue: ReviewIssue
) -> tuple[WorkspaceFile, bool]:
    """Write the generated patch into the owner's AI workspace.

    full_file context with a matching workspace file updates that file in
    place; every other case creates a new file under ``autofix/``.
    Returns (file, created).
    """
    patch = fix.patch_code or ""
    basename = _basename(issue.file_path)
    language = _language_from_path(issue.file_path)
    created = False

    target = await find_workspace_file(db, issue.owner_id, issue.file_path)
    if fix.context_mode == "full_file":
        if target is not None:
            await db.refresh(target, with_for_update=True)
        check_source(fix, target)
        target.content = patch
        target.updated_at = utcnow()
    else:
        target = WorkspaceFile(
            owner_id=issue.owner_id,
            path=_AUTO_FIX_DIR,
            filename=basename[:255],
            language=language,
            content=patch,
            source_type="autofix",
        )
        db.add(target)
        created = True

    await db.flush()  # materialize target.id for applied_file_id
    fix.applied_at = utcnow()
    fix.applied_file_id = target.id
    meta = fix.validation or {}
    verified = (not created and meta.get("state") == "verified"
                and meta.get("patch_hash") == fingerprint(patch))
    if verified:
        issue.status = "resolved"
        issue.resolved_at = utcnow()

    add_notification(
        db,
        owner_id=issue.owner_id,
        type="success",
        title=f"AI 修复已应用：{issue.title}"[:255],
        body=(
            f"已写入工作区文件 {'autofix/' + basename if created else issue.file_path}"
            + ("（回归测试通过，已处理）" if verified else "（仅写入，问题状态不变）")
        ),
        source="autofix",
    )
    return target, created
