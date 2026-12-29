"""AI workspace: virtual code files, TDD import, inline AI assist, and file review."""

from __future__ import annotations

import logging
import re
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import AfterValidator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.llm.client import llm, resolve_provider_by_id
from app.llm.fallback import _snake_case, fallback_workspace_analyze, fallback_workspace_assist
from app.models.requirement import Requirement, RequirementTask
from app.models.review import Review
from app.models.workspace import WorkspaceFile
from app.prompts.composer import LLMComposeOutput, build_compose_messages
from app.prompts.inline_complete import build_inline_complete_messages
from app.prompts.workspace_analyze import AnalyzeFile, build_workspace_analyze_messages
from app.prompts.workspace_assist import build_workspace_assist_messages
from app.schemas.validators import reject_null_bytes
from app.schemas.workspace import (
    CodebaseHitItem,
    CodebaseReindexResponse,
    CodebaseSearchRequest,
    CodebaseSearchResponse,
    BuilderWriteRequest,
    BuilderWriteResponse,
    ComposeFileItem,
    ComposeRequest,
    ComposeResponse,
    InlineCompleteRequest,
    InlineCompleteResponse,
    ProjectRulesResponse,
    WorkspaceActionType,
    WorkspaceAnalyzeRequest,
    WorkspaceAnalyzeResponse,
    WorkspaceAssistRequest,
    WorkspaceAssistResponse,
    WorkspaceBatchFileItem,
    WorkspaceFileBatchRequest,
    WorkspaceFileBatchResponse,
    WorkspaceFileCreateRequest,
    WorkspaceFileItem,
    WorkspaceFileListResponse,
    WorkspaceFileReviewResponse,
    WorkspaceFileUpdateRequest,
    WorkspaceTaskImportRequest,
    WorkspaceTaskImportResponse,
)
from app.services import project_rules as project_rules_service, rag_service
from app.services.review_runner import launch_review_task, session_factory_from_db

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/workspace", tags=["workspace"])

_LANGUAGE_EXTENSIONS = {
    "python": ".py",
    "typescript": ".ts",
    "javascript": ".js",
    "go": ".go",
    "java": ".java",
}

_CODE_BLOCK_RE = re.compile(r"```[^\n]*\n(.*?)```", re.DOTALL)


def _extension_for(language: str) -> str:
    return _LANGUAGE_EXTENSIONS.get((language or "").lower(), ".txt")


def _clean_path(raw: str) -> str:
    """Normalize a POSIX-style relative directory path ("" for root).

    Rejects traversal (``..``), absolute paths, and Windows drive prefixes.
    Backslashes are tolerated (normalized to ``/``) because folder imports
    may originate from Windows file pickers.
    """
    value = (raw or "").strip().replace("\\", "/")
    if not value:
        return ""
    parts = [seg for seg in value.split("/") if seg not in ("", ".")]
    if any(seg == ".." for seg in parts):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Path must not contain '..' segments",
        )
    if value.startswith("/") or re.match(r"^[A-Za-z]:", value):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Path must be relative, not absolute",
        )
    return "/".join(parts)[:512]


def _clean_filename(raw: str) -> str:
    clean_name = raw.strip()
    if "/" in clean_name or "\\" in clean_name or clean_name.startswith("."):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Filename must be a flat name without path separators",
        )
    return clean_name[:255]


async def _get_file_or_404(
    db: AsyncSession,
    file_id: UUID,
    scope: ViewScope,
    *,
    lock: bool = False,
) -> WorkspaceFile:
    query = select(WorkspaceFile).where(WorkspaceFile.id == file_id)
    res = await db.execute(query.with_for_update() if lock else query)
    file = res.scalar_one_or_none()
    if file is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace file not found")
    if not scope.is_admin_view and file.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this workspace file",
        )
    return file


def _synthesize_new_file_diff(filename: str, content: str) -> str:
    """Wrap file content as an all-added new-file diff for the review pipeline."""
    lines = content.splitlines()
    body = "\n".join(f"+{line}" for line in lines)
    return (
        f"diff --git a/{filename} b/{filename}\n"
        "new file mode 100644\n"
        "--- /dev/null\n"
        f"+++ b/{filename}\n"
        f"@@ -0,0 +1,{len(lines)} @@\n"
        f"{body}\n"
    )


@router.get("/files", response_model=WorkspaceFileListResponse)
async def list_workspace_files(
    q: Annotated[str | None, Query(), AfterValidator(reject_null_bytes)] = None,
    limit: int = Query(default=200, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceFileListResponse:
    """List workspace files (metadata + content) for the file tree."""
    filters = []
    if scope.owner_filter_id is not None:
        filters.append(WorkspaceFile.owner_id == scope.owner_filter_id)
    if q and q.strip():
        needle = f"%{q.strip()}%"
        filters.append(
            (WorkspaceFile.filename.ilike(needle)) | (WorkspaceFile.path.ilike(needle))
        )

    total = int(
        (
            await db.execute(select(func.count(WorkspaceFile.id)).where(*filters))
        ).scalar_one()
        or 0
    )
    rows = list(
        (
            await db.execute(
                select(WorkspaceFile)
                .where(*filters)
                .order_by(WorkspaceFile.updated_at.desc())
                .offset(offset)
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    items = [WorkspaceFileItem.model_validate(row) for row in rows]
    return WorkspaceFileListResponse(items=items, total=total)


@router.post("/files", response_model=WorkspaceFileItem, status_code=status.HTTP_201_CREATED)
async def create_workspace_file(
    payload: WorkspaceFileCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceFileItem:
    """Create a standalone workspace file."""
    clean_name = _clean_filename(payload.filename)
    if payload.require_new:
        match = await db.scalar(select(WorkspaceFile.id).where(
            WorkspaceFile.owner_id == scope.user.id,
            WorkspaceFile.path == _clean_path(payload.path),
            WorkspaceFile.filename == clean_name,
        ).limit(1))
        if match:
            raise HTTPException(409, "同路径已有文件，请刷新并重新生成提案。")
    file = WorkspaceFile(
        owner_id=scope.user.id,
        path=_clean_path(payload.path),
        filename=clean_name,
        language=payload.language.strip().lower() or "python",
        content=payload.content,
        source_type="general",
    )
    db.add(file)
    await db.commit()
    await db.refresh(file)
    # v0.26.0 @codebase: keep the RAG index in sync (best-effort).
    await rag_service.index_workspace_file(db, owner_id=file.owner_id, file=file)
    return WorkspaceFileItem.model_validate(file)


@router.post(
    "/files/batch",
    response_model=WorkspaceFileBatchResponse,
    status_code=status.HTTP_201_CREATED,
)
async def batch_import_workspace_files(
    payload: WorkspaceFileBatchRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceFileBatchResponse:
    """Import a whole project folder in one call.

    Upsert semantics: a file already existing under the same
    (owner, path, filename) has its content/language refreshed in place,
    so re-importing a folder keeps the tree stable instead of duplicating.
    """
    owner_id = scope.user.id
    entries: list[WorkspaceBatchFileItem] = payload.files

    # Normalize and validate everything before touching the DB.
    normalized: list[tuple[str, str, str, str]] = []
    seen: set[tuple[str, str]] = set()
    for item in entries:
        filename = _clean_filename(item.filename)
        path = _clean_path(item.path)
        key = (path, filename)
        if key in seen:
            continue
        seen.add(key)
        normalized.append((path, filename, item.language.strip().lower() or "python", item.content))

    res = await db.execute(
        select(WorkspaceFile).where(
            WorkspaceFile.owner_id == owner_id,
            WorkspaceFile.source_type == "general",
            WorkspaceFile.filename.in_([name for _, name, _, _ in normalized]),
        )
    )
    existing_by_key = {
        (f.path, f.filename): f for f in res.scalars().all() if (f.path, f.filename) in seen
    }

    created = 0
    updated = 0
    touched: list[WorkspaceFile] = []
    for path, filename, language, content in normalized:
        existing = existing_by_key.get((path, filename))
        if existing is not None:
            existing.content = content
            existing.language = language
            existing.updated_at = utcnow()
            updated += 1
            touched.append(existing)
        else:
            file = WorkspaceFile(
                owner_id=owner_id,
                path=path,
                filename=filename,
                language=language,
                content=content,
                source_type="general",
            )
            db.add(file)
            created += 1
            touched.append(file)

    await db.commit()
    # v0.26.0 @codebase: batch-index the imported folder in one embedding call.
    await rag_service.index_workspace_files(db, owner_id=owner_id, files=touched)
    return WorkspaceFileBatchResponse(
        created=created,
        updated=updated,
        total=created + updated,
    )


@router.post(
    "/files/import-task/{task_id}",
    response_model=WorkspaceTaskImportResponse,
    status_code=status.HTTP_201_CREATED,
)
async def import_task_into_workspace(
    task_id: UUID,
    payload: WorkspaceTaskImportRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceTaskImportResponse:
    """Import a TDD task's implementation and/or tests as workspace files.

    Re-importing updates content in place (one file per slot per task).
    """
    res = await db.execute(select(RequirementTask).where(RequirementTask.id == task_id))
    task = res.scalar_one_or_none()
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    if not scope.is_admin_view and task.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to import this task",
        )

    ext = _extension_for(task.language)
    snake = _snake_case(task.title)

    created: list[WorkspaceFile] = []

    async def _upsert(slot: str, filename: str, content: str) -> None:
        existing_res = await db.execute(
            select(WorkspaceFile).where(
                WorkspaceFile.owner_id == scope.user.id,
                WorkspaceFile.task_id == task.id,
                WorkspaceFile.source_type == slot,
            )
        )
        existing = existing_res.scalar_one_or_none()
        if existing is not None:
            existing.filename = filename
            existing.content = content
            existing.language = task.language
            existing.requirement_id = task.requirement_id
            existing.updated_at = utcnow()
            created.append(existing)
        else:
            file = WorkspaceFile(
                owner_id=scope.user.id,
                filename=filename,
                language=task.language,
                content=content,
                source_type=slot,
                task_id=task.id,
                requirement_id=task.requirement_id,
            )
            db.add(file)
            created.append(file)

    if payload.slot in ("implementation", "both"):
        impl_content = (task.implementation_code or "").strip()
        if not impl_content:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Task has no generated implementation yet (run TDD green phase first)",
            )
        await _upsert("tdd_impl", f"task{task.order_index}_{snake}{ext}", impl_content)

    if payload.slot in ("test", "both"):
        test_content = (task.test_code or "").strip()
        if not test_content:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Task has no generated tests yet (run TDD red phase first)",
            )
        await _upsert("tdd_test", f"test_task{task.order_index}_{snake}{ext}", test_content)

    await db.commit()
    for file in created:
        await db.refresh(file)
    # v0.26.0 @codebase: imported TDD artifacts join the retrieval index too.
    await rag_service.index_workspace_files(db, owner_id=scope.user.id, files=created)

    return WorkspaceTaskImportResponse(
        files=[WorkspaceFileItem.model_validate(f) for f in created],
        requirement_id=task.requirement_id,
    )


@router.post(
    "/builder/write",
    response_model=BuilderWriteResponse,
    status_code=status.HTTP_201_CREATED,
)
async def builder_write_requirement(
    payload: BuilderWriteRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> BuilderWriteResponse:
    """v0.26.0 Trae-style Builder: write a requirement's whole TDD tree at once.

    Unlike the flat single-task import, files land in a real directory tree:
    ``{requirement}/src`` for implementations and ``{requirement}/tests`` for
    tests. Re-running upserts content in place and also migrates paths from
    earlier flat imports. Requested-but-empty slots are skipped (counted, not
    fatal — batch partial output is a normal state).
    """
    res = await db.execute(select(Requirement).where(Requirement.id == payload.requirement_id))
    requirement = res.scalar_one_or_none()
    if requirement is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found")
    if not scope.is_admin_view and requirement.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to build this requirement",
        )

    tasks = list(
        (
            await db.execute(
                select(RequirementTask)
                .where(RequirementTask.requirement_id == requirement.id)
                .order_by(RequirementTask.order_index.asc())
            )
        )
        .scalars()
        .all()
    )
    if not tasks:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Requirement has no decomposed tasks yet (run decomposition first)",
        )

    root = _snake_case(requirement.title)
    written: list[WorkspaceFile] = []
    skipped = 0

    async def _upsert(task: RequirementTask, slot: str, path: str, filename: str, content: str) -> None:
        existing_res = await db.execute(
            select(WorkspaceFile).where(
                WorkspaceFile.owner_id == scope.user.id,
                WorkspaceFile.task_id == task.id,
                WorkspaceFile.source_type == slot,
            )
        )
        existing = existing_res.scalar_one_or_none()
        if existing is not None:
            existing.path = path
            existing.filename = filename
            existing.content = content
            existing.language = task.language
            existing.requirement_id = task.requirement_id
            existing.updated_at = utcnow()
            written.append(existing)
        else:
            file = WorkspaceFile(
                owner_id=scope.user.id,
                path=path,
                filename=filename,
                language=task.language,
                content=content,
                source_type=slot,
                task_id=task.id,
                requirement_id=task.requirement_id,
            )
            db.add(file)
            written.append(file)

    for task in tasks:
        ext = _extension_for(task.language)
        snake = _snake_case(task.title)
        if payload.slot in ("implementation", "both"):
            impl_content = (task.implementation_code or "").strip()
            if impl_content:
                await _upsert(
                    task,
                    "tdd_impl",
                    f"{root}/src",
                    f"task{task.order_index}_{snake}{ext}",
                    impl_content,
                )
            else:
                skipped += 1
        if payload.slot in ("test", "both"):
            test_content = (task.test_code or "").strip()
            if test_content:
                await _upsert(
                    task,
                    "tdd_test",
                    f"{root}/tests",
                    f"test_task{task.order_index}_{snake}{ext}",
                    test_content,
                )
            else:
                skipped += 1

    await db.commit()
    for file in written:
        await db.refresh(file)
    # v0.26.0 @codebase: builder output joins the retrieval index too.
    if written:
        await rag_service.index_workspace_files(db, owner_id=scope.user.id, files=written)

    return BuilderWriteResponse(
        files=[WorkspaceFileItem.model_validate(f) for f in written],
        requirement_id=requirement.id,
        written=len(written),
        skipped=skipped,
    )


@router.get("/files/{file_id}", response_model=WorkspaceFileItem)
async def get_workspace_file(
    file_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceFileItem:
    """Return a single workspace file."""
    file = await _get_file_or_404(db, file_id, scope)
    return WorkspaceFileItem.model_validate(file)


@router.put("/files/{file_id}", response_model=WorkspaceFileItem)
async def save_workspace_file(
    file_id: UUID,
    payload: WorkspaceFileUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceFileItem:
    """Save editor content; linked TDD files sync back into the task lifecycle."""
    file = await _get_file_or_404(db, file_id, scope, lock=True)
    if payload.expected_updated_at is not None and file.updated_at != payload.expected_updated_at:
        raise HTTPException(409, "文件在生成提案后已更新，请重新生成并比较差异。")

    if payload.filename is not None:
        file.filename = _clean_filename(payload.filename)
    if payload.path is not None:
        file.path = _clean_path(payload.path)

    file.content = payload.content
    file.updated_at = utcnow()

    if file.task_id is not None:
        task_res = await db.execute(
            select(RequirementTask).where(RequirementTask.id == file.task_id)
        )
        task = task_res.scalar_one_or_none()
        if task is not None:
            if file.source_type == "tdd_impl" and task.implementation_code != payload.content:
                task.implementation_code = payload.content
                task.invalidate_tests()
                task.status = "code_generated"
                task.updated_at = utcnow()
            elif file.source_type == "tdd_test" and task.test_code != payload.content:
                task.test_code = payload.content
                task.invalidate_tests()
                task.status = "tests_generated"
                task.updated_at = utcnow()

    await db.commit()
    await db.refresh(file)
    # v0.26.0 @codebase: reindex on save (content may have drifted).
    await rag_service.index_workspace_file(db, owner_id=file.owner_id, file=file)
    return WorkspaceFileItem.model_validate(file)


@router.delete("/files/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_workspace_file(
    file_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a workspace file (the linked task keeps its own artifacts)."""
    file = await _get_file_or_404(db, file_id, scope)
    owner_id = file.owner_id
    await db.delete(file)
    await db.commit()
    # v0.26.0 @codebase: drop the file's indexed chunks.
    await rag_service.delete_workspace_file_index(db, owner_id=owner_id, file_id=file_id)


# ---------------------------------------------------------------------------
# v0.26.0 @codebase retrieval (Cursor parity)
# ---------------------------------------------------------------------------


@router.post("/codebase/reindex", response_model=CodebaseReindexResponse)
async def reindex_codebase(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> CodebaseReindexResponse:
    """Rebuild the @codebase RAG index for the current user's workspace files.

    Call this after configuring an embedding-capable provider so existing
    files gain semantic vectors (previously keyword-only rows).
    """
    files, chunks = await rag_service.reindex_workspace_files(db, owner_id=scope.user.id)
    return CodebaseReindexResponse(files=files, chunks=chunks)


@router.post("/codebase/search", response_model=CodebaseSearchResponse)
async def search_codebase(
    payload: CodebaseSearchRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> CodebaseSearchResponse:
    """Semantic (embedding) or keyword search over the user's indexed workspace files."""
    hits = await rag_service.search_codebase(
        db,
        owner_id=scope.user.id,
        query=payload.query,
        limit=payload.limit,
    )
    return CodebaseSearchResponse(
        items=[
            CodebaseHitItem(
                file_id=hit.file_id,
                path=hit.path,
                filename=hit.filename,
                snippet=hit.snippet,
                score=hit.score,
                mode=hit.mode,
            )
            for hit in hits
        ],
        total=len(hits),
    )


@router.post("/files/{file_id}/review", response_model=WorkspaceFileReviewResponse)
async def submit_file_for_review(
    file_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceFileReviewResponse:
    """Submit the current file content for an AI code review (new-file diff)."""
    file = await _get_file_or_404(db, file_id, scope)

    if not (file.content or "").strip():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="File is empty; write or generate some code first",
        )

    diff = _synthesize_new_file_diff(file.filename, file.content)
    review = Review(
        owner_id=scope.user.id,
        title=f"工作区审查：{file.filename}"[:255],
        source="manual",
        repo_name="ai-workspace",
        branch=None,
        idempotency_key=None,
        raw_diff=diff,
        original_diff_chars=len(diff),
        status="pending",
    )
    db.add(review)
    await db.commit()
    await db.refresh(review)

    launch_review_task(review.id, session_factory=session_factory_from_db(db))
    return WorkspaceFileReviewResponse(
        review_id=review.id,
        file_id=file.id,
        filename=file.filename,
    )


@router.post("/assist", response_model=WorkspaceAssistResponse)
async def workspace_assist(
    payload: WorkspaceAssistRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceAssistResponse:
    """Run an inline AI action on the editor selection (or whole file).

    LLM failures always fall back to deterministic static analysis.
    """
    messages = build_workspace_assist_messages(
        action=payload.action,
        code=payload.code,
        language=payload.language,
        filename=payload.filename,
        instruction=payload.instruction,
        has_selection=payload.has_selection,
    )
    provider_override = None
    if payload.provider_id is not None:
        provider_override = await resolve_provider_by_id(db, scope.user.id, payload.provider_id)
        if provider_override is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Selected model provider not found",
            )
    try:
        llm_kwargs: dict = {
            "messages": messages,
            "fallback_fn": lambda: fallback_workspace_assist(
                action=payload.action,
                code=payload.code,
                language=payload.language,
                filename=payload.filename,
            ),
            "operation": "workspace_assist",
            "db": db,
            "user_id": scope.user.id,
            "temperature": 0.2,
        }
        if provider_override is not None:
            llm_kwargs["provider_override"] = provider_override
        llm_res = await llm.chat_text(**llm_kwargs)
        content = llm_res.content
        model_used = llm_res.model
        is_fallback = llm_res.is_fallback
        latency_ms = llm_res.latency_ms
    except Exception as exc:  # pragma: no cover - double defense-in-depth
        logger.warning("Unexpected workspace assist failure: %s", exc)
        content = fallback_workspace_assist(
            action=payload.action,
            code=payload.code,
            language=payload.language,
            filename=payload.filename,
        )
        model_used = "deterministic-fallback"
        is_fallback = True
        latency_ms = 0

    code_blocks = [match.strip("\n") for match in _CODE_BLOCK_RE.findall(content)]
    action: WorkspaceActionType = payload.action
    return WorkspaceAssistResponse(
        action=action,
        content=content,
        code_blocks=code_blocks,
        model=model_used or "deterministic-fallback",
        is_fallback=is_fallback,
        latency_ms=latency_ms,
    )


_COMPLETION_LIMIT = 800


def _sanitize_completion(raw: str) -> str:
    """Strip code fences / chatter and cap the ghost-text length.

    Leading indentation of the first line is preserved (it belongs to the
    completion itself), only newlines are trimmed.
    """
    text = (raw or "").strip()
    if not text:
        return ""
    if "```" in text:
        # 模型偶尔无视「禁止围栏」约束：剥掉围栏只留内部
        lines = text.split("\n")
        inner = [ln for ln in lines if not ln.strip().startswith("```")]
        text = "\n".join(inner)
    text = text.strip("\n").rstrip()
    if text.startswith("<光标前") or text.startswith("语言:"):
        # 模型把输入复读了一遍：视为无效补全
        return ""
    return text[:_COMPLETION_LIMIT]


@router.post("/complete", response_model=InlineCompleteResponse)
async def inline_complete(
    payload: InlineCompleteRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> InlineCompleteResponse:
    """v0.26.0 Cursor-style Tab inline completion (ghost text).

    LLM failures / no BYOK key fall back to an empty completion so the editor
    silently degrades instead of erroring.
    """
    # v0.26.0 AGENTS.md 项目规则注入行内补全
    rules = await project_rules_service.get_project_rules(db, owner_id=scope.user.id)
    messages = build_inline_complete_messages(
        language=payload.language,
        filename=payload.filename,
        path=payload.path,
        prefix=payload.prefix,
        suffix=payload.suffix,
        project_rules=rules.content if rules else "",
    )
    try:
        llm_res = await llm.chat_text(
            messages=messages,
            fallback_fn=lambda: "",
            operation="inline_complete",
            db=db,
            user_id=scope.user.id,
            temperature=0.2,
        )
        completion = _sanitize_completion(llm_res.content)
        model_used = llm_res.model
        is_fallback = llm_res.is_fallback
        latency_ms = llm_res.latency_ms
    except Exception as exc:  # pragma: no cover - defense-in-depth
        logger.warning("Unexpected inline completion failure: %s", exc)
        completion = ""
        model_used = "deterministic-fallback"
        is_fallback = True
        latency_ms = 0
    return InlineCompleteResponse(
        completion=completion,
        model=model_used or "deterministic-fallback",
        is_fallback=is_fallback,
        latency_ms=latency_ms,
    )


@router.get("/project-rules", response_model=ProjectRulesResponse)
async def get_project_rules(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ProjectRulesResponse:
    """v0.26.0 read the owner's root AGENTS.md rulebook (Cursor parity).

    Returns ``content=None`` when the file is absent or blank; the content
    is what gets auto-injected into chat / SDD / TDD / Tab completion.
    """
    rules = await project_rules_service.get_project_rules(db, owner_id=scope.user.id)
    if rules is None:
        return ProjectRulesResponse(content=None, injected_chars=None, file_id=None)
    return ProjectRulesResponse(
        content=rules.content,
        injected_chars=len(rules.content),
        file_id=rules.file_id,
    )


_COMPOSER_CONTEXT_FILE_CHARS = 4000
_COMPOSER_MAX_FILES = 8


@router.post("/compose", response_model=ComposeResponse)
async def compose_multi_file_edits(
    payload: ComposeRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ComposeResponse:
    """v0.26.0 Cursor-style Composer: one instruction, multi-file proposals.

    The LLM proposes complete new contents for every file it wants to touch;
    nothing is persisted here — the frontend shows one card per file and the
    user accepts (writes through the regular save/create API) or rejects each.
    LLM failures degrade to an empty proposal instead of erroring.
    """
    existing = list(
        (
            await db.execute(
                select(WorkspaceFile).where(
                    WorkspaceFile.owner_id == scope.user.id,
                    WorkspaceFile.source_type == "general",
                )
            )
        )
        .scalars()
        .all()
    )
    by_id = {str(f.id): f for f in existing}
    by_path_name = {(f.path or "", f.filename): f for f in existing}

    project_tree = "\n".join(
        f"{f.path or ''}/{f.filename} — {f.language}" for f in existing
    )
    context_parts: list[str] = []
    for file_id in payload.context_file_ids[:10]:
        file = by_id.get(str(file_id))
        if file is None:
            continue
        context_parts.append(
            f"=== {file.path or ''}/{file.filename} ===\n"
            + (file.content or "")[:_COMPOSER_CONTEXT_FILE_CHARS]
        )

    rules = await project_rules_service.get_project_rules(db, owner_id=scope.user.id)
    messages = build_compose_messages(
        instruction=payload.instruction,
        project_tree=project_tree,
        files_context="\n\n".join(context_parts),
        project_rules=rules.content if rules else "",
    )

    try:
        llm_res = await llm.chat_structured(
            messages=messages,
            response_model=LLMComposeOutput,
            fallback_fn=lambda: LLMComposeOutput(files=[]),
            operation="composer",
            db=db,
            user_id=scope.user.id,
            temperature=0.2,
            fallback_on_error=True,
        )
        proposal = llm_res.data
        model_used = llm_res.model
        is_fallback = llm_res.is_fallback
    except Exception as exc:  # pragma: no cover - defense-in-depth
        logger.warning("Unexpected composer failure: %s", exc)
        proposal = LLMComposeOutput(files=[])
        model_used = "deterministic-fallback"
        is_fallback = True

    items: list[ComposeFileItem] = []
    seen: set[tuple[str, str]] = set()
    for spec in proposal.files or []:
        if len(items) >= _COMPOSER_MAX_FILES:
            break
        filename = (spec.filename or "").strip()
        if not filename or len(filename) > 255:
            continue
        path = (spec.path or "").strip()
        key = (path, filename)
        if key in seen:
            continue
        seen.add(key)
        matched = by_path_name.get(key)
        action = "update" if matched is not None else "create"
        language = spec.language or (matched.language if matched else "python")
        items.append(
            ComposeFileItem(
                path=path,
                filename=filename,
                language=language,
                action=action,
                content=spec.content or "",
                reason=(spec.reason or "").strip()[:500],
                file_id=str(matched.id) if matched is not None else None,
                original_content=matched.content if matched else "",
                original_updated_at=matched.updated_at if matched else None,
            )
        )
    return ComposeResponse(
        instruction=payload.instruction,
        files=items,
        model=model_used or "deterministic-fallback",
        is_fallback=is_fallback,
    )


@router.post("/analyze", response_model=WorkspaceAnalyzeResponse)
async def analyze_workspace(
    payload: WorkspaceAnalyzeRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceAnalyzeResponse:
    """Project-level analysis report over the whole cloud workspace (v0.20.0).

    Collects the owner's project files, asks the LLM for a structured Markdown
    report (tech stack / module structure / business logic / dependencies /
    risks) and optionally persists it as ``analysis/PROJECT_ANALYSIS.md``.
    LLM failures always fall back to a deterministic directory-tree report.
    """
    stmt = (
        select(WorkspaceFile)
        .where(
            WorkspaceFile.owner_id == scope.user.id,
            WorkspaceFile.source_type == "general",
        )
        .order_by(WorkspaceFile.path, WorkspaceFile.filename)
        .limit(200)
    )
    rows = (await db.execute(stmt)).scalars().all()
    files = [
        AnalyzeFile(
            path=(f"{f.path}/{f.filename}" if f.path else f.filename),
            language=f.language,
            content=f.content or "",
        )
        for f in rows
        # The generated analysis file itself is excluded from its own analysis.
        if not (f.path == "analysis" and f.filename == "PROJECT_ANALYSIS.md")
    ]
    if not files:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="云端工作区还没有项目文件，请先导入项目文件夹或新建文件",
        )

    messages = build_workspace_analyze_messages(files)
    try:
        llm_res = await llm.chat_text(
            messages=messages,
            fallback_fn=lambda: fallback_workspace_analyze(files),
            operation="workspace_analyze",
            db=db,
            user_id=scope.user.id,
            temperature=0.2,
        )
        content = llm_res.content
        model_used = llm_res.model
        is_fallback = llm_res.is_fallback
        latency_ms = llm_res.latency_ms
    except Exception as exc:  # pragma: no cover - double defense-in-depth
        logger.warning("Unexpected workspace analyze failure: %s", exc)
        content = fallback_workspace_analyze(files)
        model_used = "deterministic-fallback"
        is_fallback = True
        latency_ms = 0

    saved_file_id: UUID | None = None
    saved_file_path: str | None = None
    if payload.save_to_workspace:
        header = (
            f"# 项目分析报告\n\n"
            f"- 生成时间：{utcnow().strftime('%Y-%m-%d %H:%M:%S')} UTC\n"
            f"- 分析文件数：{len(files)}\n"
            f"- 模型：{model_used or 'deterministic-fallback'}"
            f"{'（降级引擎）' if is_fallback else ''}\n\n"
        )
        markdown = header + content
        existing = next(
            (
                f
                for f in rows
                if f.path == "analysis" and f.filename == "PROJECT_ANALYSIS.md"
            ),
            None,
        )
        if existing is not None:
            existing.content = markdown
            existing.updated_at = utcnow()
            saved_file_id = existing.id
        else:
            new_file = WorkspaceFile(
                owner_id=scope.user.id,
                path="analysis",
                filename="PROJECT_ANALYSIS.md",
                language="markdown",
                content=markdown,
                source_type="general",
            )
            db.add(new_file)
            await db.flush()
            saved_file_id = new_file.id
        saved_file_path = "analysis/PROJECT_ANALYSIS.md"
        await db.commit()

    return WorkspaceAnalyzeResponse(
        content=content,
        model=model_used or "deterministic-fallback",
        is_fallback=is_fallback,
        latency_ms=latency_ms,
        file_count=len(files),
        saved_file_id=saved_file_id,
        saved_file_path=saved_file_path,
    )
