"""SDD requirement decomposition and TDD task lifecycle endpoints."""

from __future__ import annotations

import json
import logging
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import AfterValidator
from sqlalchemy import case, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.llm.client import llm
from app.llm.fallback import (
    fallback_decompose_requirement,
    fallback_generate_code,
    fallback_generate_tests,
)
from app.models.deployment import Deployment
from app.models.requirement import HandoffEvent, Requirement, RequirementTask
from app.models.review import Review, ReviewIssue
from app.models.user import User
from app.models.workspace import WorkspaceFile
from app.prompts.sdd_decompose import LLMDecomposeOutput, build_decompose_messages
from app.prompts.tdd_generate import (
    LLMCodeGenOutput,
    LLMTestGenOutput,
    build_code_gen_messages,
    build_test_gen_messages,
)
from app.schemas.validators import reject_null_bytes
from app.schemas.workflow import (
    AdvanceStageResponse,
    DecomposeResponse,
    DeploymentItem,
    GateReport,
    MyTaskItem,
    MyTaskListResponse,
    NextStepItem,
    NextStepListResponse,
    PipelineAutoFlowResponse,
    PipelineReleaseRequest,
    PipelineSubmitPRRequest,
    PipelineSubmitPRResponse,
    PipelineSubmitReviewResponse,
    RequirementCreateRequest,
    RequirementDetail,
    RequirementListResponse,
    RequirementStatus,
    RequirementSummary,
    RequirementUpdateRequest,
    TaskAutoHealResponse,
    TaskItem,
    TaskStatus,
    TaskUpdateRequest,
)
from app.core.config import settings
from app.services import eval_service, knowledge_service, next_step_service, pipeline_service, project_rules as project_rules_service, rag_service, reminder_service
from app.services.deployment_runner import launch_deployment_task
from app.services.notification_service import add_notification
from app.services.pipeline_service import GateBlockedError
from app.services.sandbox_service import run_tdd_suite
from app.services.tdd_runner import run_static_tests

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/requirements", tags=["sdd", "tdd", "pipeline"])


async def _get_requirement_or_404(
    db: AsyncSession,
    requirement_id: UUID,
    scope: ViewScope,
) -> Requirement:
    res = await db.execute(select(Requirement).where(Requirement.id == requirement_id))
    requirement = res.scalar_one_or_none()
    if requirement is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found")
    if not scope.is_admin_view and requirement.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this requirement",
        )
    return requirement


async def _get_task_or_404(
    db: AsyncSession,
    task_id: UUID,
    scope: ViewScope,
) -> tuple[RequirementTask, Requirement]:
    res = await db.execute(select(RequirementTask).where(RequirementTask.id == task_id))
    task = res.scalar_one_or_none()
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    # v0.26.0: the assignee may also access the task (cross-user collaboration)
    if (
        not scope.is_admin_view
        and task.owner_id != scope.user.id
        and task.assignee_id != scope.user.id
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this task",
        )
    requirement = (
        await db.execute(select(Requirement).where(Requirement.id == task.requirement_id))
    ).scalar_one_or_none()
    if requirement is None:  # pragma: no cover - defensive consistency guard
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Parent requirement missing")
    return task, requirement


async def _requirement_detail(
    db: AsyncSession,
    requirement: Requirement,
    tasks: list[RequirementTask],
) -> RequirementDetail:
    # v0.26.0: fill assignee usernames for the task cards in one batched query.
    assignee_ids = {t.assignee_id for t in tasks if t.assignee_id is not None}
    username_map: dict[UUID, str] = {}
    if assignee_ids:
        rows = (
            await db.execute(select(User.id, User.username).where(User.id.in_(assignee_ids)))
        ).all()
        username_map = {row.id: row.username for row in rows}
    items: list[TaskItem] = []
    for t in tasks:
        item = TaskItem.model_validate(t)
        if t.assignee_id is not None:
            item.assignee_username = username_map.get(t.assignee_id)
        items.append(item)
    return RequirementDetail(
        **{c.name: getattr(requirement, c.name) for c in Requirement.__table__.columns},
        tasks=items,
    )


async def _refresh_requirement_progress(db: AsyncSession, requirement: Requirement) -> None:
    """Bump requirement to in_progress/completed based on its task statuses."""
    await db.flush()
    rows = (
        await db.execute(
            select(RequirementTask.status).where(RequirementTask.requirement_id == requirement.id)
        )
    ).scalars().all()
    statuses = list(rows)
    if not statuses:
        return
    if requirement.status not in ("archived",):
        if all(s == "completed" for s in statuses):
            requirement.status = "completed"
        elif requirement.status in ("decomposed", "completed"):
            requirement.status = "in_progress"


@router.post("", response_model=RequirementDetail, status_code=status.HTTP_201_CREATED)
async def create_requirement(
    payload: RequirementCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> RequirementDetail:
    """Create a requirement document (SDD entry point)."""
    requirement = Requirement(
        owner_id=scope.user.id,
        title=payload.title.strip()[:255],
        description=payload.description,
        priority=payload.priority,
        language=payload.language.strip().lower() or "python",
        status="draft",
    )
    db.add(requirement)
    await db.commit()
    await db.refresh(requirement)
    return await _requirement_detail(db, requirement, [])


@router.get("", response_model=RequirementListResponse)
async def list_requirements(
    q: Annotated[str | None, Query(), AfterValidator(reject_null_bytes)] = None,
    req_status: Annotated[RequirementStatus | None, Query(alias="status")] = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> RequirementListResponse:
    """List requirements with aggregated task counters."""
    filters = []
    if scope.owner_filter_id is not None:
        filters.append(Requirement.owner_id == scope.owner_filter_id)
    if req_status is not None:
        filters.append(Requirement.status == req_status)
    if q and q.strip():
        filters.append(Requirement.title.ilike(f"%{q.strip()}%"))

    total = int(
        (await db.execute(select(func.count(Requirement.id)).where(*filters))).scalar_one() or 0
    )
    rows = list(
        (
            await db.execute(
                select(Requirement)
                .where(*filters)
                .order_by(Requirement.created_at.desc())
                .offset(offset)
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )

    counts: dict[UUID, tuple[int, int, int]] = {}
    if rows:
        counts_rows = (
            await db.execute(
                select(
                    RequirementTask.requirement_id,
                    func.count(RequirementTask.id).label("total"),
                    func.sum(case((RequirementTask.status == "completed", 1), else_=0)).label("completed"),
                    func.sum(
                        case((RequirementTask.status.in_(("test_failed", "failed")), 1), else_=0)
                    ).label("failed"),
                ).where(RequirementTask.requirement_id.in_([row.id for row in rows]))
                .group_by(RequirementTask.requirement_id)
            )
        ).all()
        counts = {
            row.requirement_id: (int(row.total or 0), int(row.completed or 0), int(row.failed or 0))
            for row in counts_rows
        }

    items: list[RequirementSummary] = []
    for row in rows:
        total_tasks, completed, failed = counts.get(row.id, (0, 0, 0))
        items.append(
            RequirementSummary(
                **{c.name: getattr(row, c.name) for c in Requirement.__table__.columns},
                task_count=total_tasks,
                completed_task_count=completed,
                failed_task_count=failed,
            )
        )
    return RequirementListResponse(items=items, total=total)


@router.get("/my-tasks", response_model=MyTaskListResponse)
async def list_my_tasks(
    include_done: bool = Query(False, description="包含已完成任务"),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> MyTaskListResponse:
    """v0.26.0 WorkBuddy-style「我的待办」: tasks assigned to the current user.

    Registered BEFORE ``/{requirement_id}`` so "my-tasks" is never parsed as a
    UUID. Cross-owner by design (assignment IS collaboration); ordered by due
    date (overdue first), then most recently updated.
    """
    stmt = (
        select(RequirementTask, Requirement.title, User.username)
        .join(Requirement, RequirementTask.requirement_id == Requirement.id)
        .join(User, RequirementTask.owner_id == User.id, isouter=True)
        .where(RequirementTask.assignee_id == scope.user.id)
    )
    if not include_done:
        stmt = stmt.where(RequirementTask.status != "completed")
    stmt = stmt.order_by(
        RequirementTask.due_date.asc().nulls_last(),
        RequirementTask.updated_at.desc(),
    ).limit(200)
    rows = (await db.execute(stmt)).all()
    today = utcnow().date()
    items = [
        MyTaskItem(
            id=task.id,
            requirement_id=task.requirement_id,
            requirement_title=req_title or "",
            owner_username=owner_name or "",
            title=task.title,
            status=task.status,
            priority=task.priority,
            due_date=task.due_date,
            is_overdue=task.due_date is not None and task.due_date < today,
            updated_at=task.updated_at,
        )
        for (task, req_title, owner_name) in rows
    ]
    return MyTaskListResponse(items=items, total=len(items))


@router.get("/{requirement_id}", response_model=RequirementDetail)
async def get_requirement_detail(
    requirement_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> RequirementDetail:
    """Return a requirement with its ordered TDD tasks."""
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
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
    return await _requirement_detail(db, requirement, tasks)


@router.patch("/{requirement_id}", response_model=RequirementDetail)
async def update_requirement(
    requirement_id: UUID,
    payload: RequirementUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> RequirementDetail:
    """Update requirement fields or lifecycle status."""
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
    if payload.title is not None:
        requirement.title = payload.title.strip()[:255]
    if payload.description is not None:
        requirement.description = payload.description
    if payload.priority is not None:
        requirement.priority = payload.priority
    if payload.status is not None:
        requirement.status = payload.status
    requirement.updated_at = utcnow()
    await db.commit()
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
    return await _requirement_detail(db, requirement, tasks)


@router.delete("/{requirement_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_requirement(
    requirement_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a requirement and its tasks (cascades)."""
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
    await db.delete(requirement)
    await db.commit()


async def _decompose_core(
    db: AsyncSession,
    requirement: Requirement,
    user_id,
) -> tuple[str, bool]:
    """Run SDD decomposition (LLM with deterministic fallback) and persist tasks.

    Re-running decomposition replaces the existing task list. Returns the
    model name and whether the deterministic fallback was used.
    """
    req_title = requirement.title
    req_description = requirement.description
    req_language = requirement.language
    req_priority = requirement.priority

    requirement.status = "decomposing"
    requirement.updated_at = utcnow()
    await db.commit()

    knowledge_context = await knowledge_service.build_knowledge_context(db, user_id)
    if knowledge_context:
        await knowledge_service.bump_knowledge_usage(db, user_id)

    # RAG retrieval: similar historical requirements/tasks/knowledge, excluding
    # this requirement's own indexed record, appended to the prompt context.
    rag_context = await rag_service.build_rag_context(
        db,
        owner_id=user_id,
        query=f"{req_title}\n{req_description or ''}",
        exclude_source_ids=[str(requirement.id)],
    )
    if rag_context:
        knowledge_context = f"{knowledge_context}\n{rag_context}" if knowledge_context else rag_context

    # v0.26.0 AGENTS.md 项目规则注入分解
    rules = await project_rules_service.get_project_rules(db, owner_id=user_id)
    messages = build_decompose_messages(
        title=req_title,
        description=req_description,
        language=req_language,
        priority=req_priority,
        knowledge_context=knowledge_context,
        project_rules=rules.content if rules else "",
    )
    try:
        llm_res = await llm.chat_structured(
            messages=messages,
            response_model=LLMDecomposeOutput,
            fallback_fn=lambda: fallback_decompose_requirement(
                title=req_title,
                description=req_description,
                language=req_language,
                priority=req_priority,
            ),
            operation="sdd_decompose",
            db=db,
            user_id=user_id,
            temperature=0.2,
            fallback_on_error=True,
        )
        decomposed = llm_res.data
        model_used = llm_res.model
        is_fallback = llm_res.is_fallback
    except Exception as exc:  # pragma: no cover - double defense-in-depth
        logger.warning("Unexpected decompose failure for %s: %s", requirement.id, exc)
        decomposed = fallback_decompose_requirement(
            title=req_title,
            description=req_description,
            language=req_language,
            priority=req_priority,
        )
        model_used = "deterministic-fallback"
        is_fallback = True

    # Replace previous tasks.
    await db.execute(
        delete(RequirementTask).where(RequirementTask.requirement_id == requirement.id)
    )
    for index, item in enumerate(decomposed.tasks, start=1):
        db.add(
            RequirementTask(
                requirement_id=requirement.id,
                owner_id=user_id,
                order_index=index,
                title=(item.title or f"任务 {index}")[:255],
                description=item.description or "",
                acceptance_criteria=[str(c) for c in (item.acceptance_criteria or [])][:20],
                priority=item.priority if item.priority in ("high", "medium", "low") else "medium",
                language=req_language,
                status="pending",
            )
        )

    requirement.status = "decomposed"
    requirement.decomposed_at = utcnow()
    requirement.updated_at = utcnow()
    await db.commit()

    # Index the requirement and its tasks for future RAG retrieval (best-effort).
    await rag_service.index_record(
        db,
        owner_id=user_id,
        source_type="requirement",
        source_id=str(requirement.id),
        title=req_title,
        content=req_description or "",
    )
    tasks_created = list(
        (
            await db.execute(
                select(RequirementTask).where(RequirementTask.requirement_id == requirement.id)
            )
        )
        .scalars()
        .all()
    )
    for task_row in tasks_created:
        criteria_text = "；".join(str(c) for c in (task_row.acceptance_criteria or [])[:10])
        await rag_service.index_record(
            db,
            owner_id=user_id,
            source_type="task",
            source_id=str(task_row.id),
            title=task_row.title,
            content=f"{task_row.description or ''}；验收标准：{criteria_text}",
        )

    # v0.25.0 golden harvest: real LLM decompositions sediment a golden case
    # for the arena (deterministic fallback outputs are not golden material).
    if not is_fallback:
        try:
            await eval_service.harvest_case(
                db,
                owner_id=user_id,
                pipeline="sdd",
                name=f"需求拆解：{req_title}",
                input_text=json.dumps(
                    {
                        "title": req_title,
                        "description": req_description or "",
                        "language": req_language,
                        "priority": req_priority,
                    },
                    ensure_ascii=False,
                ),
                expected_text=decomposed.model_dump_json(),
                source_type="requirement_decompose",
                source_id=str(requirement.id),
            )
        except Exception as exc:  # pragma: no cover - best-effort harvest
            logger.warning("golden harvest failed for requirement %s: %s", requirement.id, exc)
    return model_used, is_fallback


@router.post("/{requirement_id}/decompose", response_model=DecomposeResponse)
async def decompose_requirement(
    requirement_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> DecomposeResponse:
    """AI-decompose the requirement document into an ordered SDD task list.

    Re-running decomposition replaces the existing task list.
    LLM failures always fall back to deterministic decomposition.
    """
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
    model_used, is_fallback = await _decompose_core(db, requirement, scope.user.id)

    tasks = list(
        (
            await db.execute(
                select(RequirementTask)
                .where(RequirementTask.requirement_id == requirement_id)
                .order_by(RequirementTask.order_index.asc())
            )
        )
        .scalars()
        .all()
    )
    await pipeline_service.recalculate_stage(db, requirement)
    return DecomposeResponse(
        requirement=await _requirement_detail(db, requirement, tasks),
        model=model_used,
        is_fallback=is_fallback,
        generated_at=utcnow(),
    )


@router.get("/tasks/{task_id}", response_model=TaskItem)
async def get_task_detail(
    task_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TaskItem:
    """Return a single TDD task with its artifacts and last test run."""
    task, _requirement = await _get_task_or_404(db, task_id, scope)
    item = TaskItem.model_validate(task)
    if task.assignee_id is not None:
        assignee = (
            await db.execute(select(User).where(User.id == task.assignee_id))
        ).scalar_one_or_none()
        item.assignee_username = assignee.username if assignee else None
    return item


@router.patch("/tasks/{task_id}", response_model=TaskItem)
async def update_task_status(
    task_id: UUID,
    payload: TaskUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TaskItem:
    """Update a task: lifecycle status, assignee and/or due date.

    v0.26.0 WorkBuddy semantics: omitted fields are untouched, explicit
    ``null`` clears assignment/due date, and a non-empty ``assignee_id`` must
    reference an existing user. The task owner and the current assignee may
    both call this endpoint.
    """
    task, requirement = await _get_task_or_404(db, task_id, scope)
    update_data = payload.model_dump(exclude_unset=True)
    if not scope.is_admin_view and task.owner_id != scope.user.id and set(update_data) - {"status"}:
        raise HTTPException(status_code=403, detail="仅任务负责人可调整分配与截止日")
    status_changed = False

    # v0.26.0: assignee can be referenced by id or username (regular users
    # cannot list accounts, so the prompt-based UI sends usernames).
    if "assignee_username" in update_data and update_data["assignee_username"]:
        username = str(update_data["assignee_username"]).strip()
        if username:
            assignee = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            if assignee is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="用户不存在",
                )
            update_data["assignee_id"] = assignee.id
    if "assignee_id" in update_data and update_data["assignee_id"] is not None:
        assignee = (
            await db.execute(select(User).where(User.id == update_data["assignee_id"]))
        ).scalar_one_or_none()
        if assignee is None or not assignee.is_active:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Assignee user not found",
            )

    if update_data.get("status") is not None:
        if task.status != update_data["status"]:
            status_changed = True
            if update_data["status"] != "completed":
                task.evidence_version = uuid4().hex
        task.status = update_data["status"]
    if "assignee_id" in update_data and task.assignee_id != update_data["assignee_id"]:
        task.assignee_id = update_data["assignee_id"]
        task.assignment_round += 1
        task.evidence_version = uuid4().hex
        if task.assignee_id and task.assignee_id != task.owner_id:
            add_notification(db, owner_id=task.assignee_id, type="info", source="handoff",
                             title=f"收到任务 · {task.title}", body="请在「交付验收」查看任务与验收标准。")
    if "due_date" in update_data:
        task.due_date = update_data["due_date"]

    if update_data:
        task.updated_at = utcnow()
    if status_changed:
        await _refresh_requirement_progress(db, requirement)
    await db.commit()
    await db.refresh(task)

    item = TaskItem.model_validate(task)
    if task.assignee_id is not None:
        assignee = (
            await db.execute(select(User).where(User.id == task.assignee_id))
        ).scalar_one_or_none()
        item.assignee_username = assignee.username if assignee else None
    return item


async def _generate_task_tests_core(
    db: AsyncSession,
    task: RequirementTask,
    requirement: Requirement,
    user_id,
) -> None:
    """TDD red phase core: generate and persist the failing pytest suite."""
    criteria = [c for c in (task.acceptance_criteria or []) if c and c.strip()]
    knowledge_context = await knowledge_service.build_knowledge_context(db, user_id)
    # RAG retrieval: similar historical tasks (own record excluded).
    rag_context = await rag_service.build_rag_context(
        db,
        owner_id=user_id,
        query=f"{task.title}\n{task.description or ''}",
        source_types=["task"],
        exclude_source_ids=[str(task.id)],
    )
    if rag_context:
        knowledge_context = f"{knowledge_context}\n{rag_context}" if knowledge_context else rag_context
    # v0.26.0 AGENTS.md 项目规则注入测试生成
    rules = await project_rules_service.get_project_rules(db, owner_id=user_id)
    messages = build_test_gen_messages(
        task_title=task.title,
        task_description=task.description,
        acceptance_criteria=criteria,
        language=task.language,
        requirement_title=requirement.title,
        knowledge_context=knowledge_context,
        project_rules=rules.content if rules else "",
    )
    try:
        llm_res = await llm.chat_structured(
            messages=messages,
            response_model=LLMTestGenOutput,
            fallback_fn=lambda: fallback_generate_tests(
                task_title=task.title,
                task_description=task.description,
                acceptance_criteria=criteria,
                language=task.language,
                requirement_title=requirement.title,
            ),
            operation="tdd_generate",
            db=db,
            user_id=user_id,
            temperature=0.2,
            fallback_on_error=True,
        )
        test_code = llm_res.data.test_code
    except Exception as exc:  # pragma: no cover - double defense-in-depth
        logger.warning("Unexpected test generation failure for task %s: %s", task.id, exc)
        test_code = fallback_generate_tests(
            task_title=task.title,
            task_description=task.description,
            acceptance_criteria=criteria,
            language=task.language,
            requirement_title=requirement.title,
        ).test_code

    task.test_code = test_code
    task.invalidate_tests()
    task.status = "tests_generated"
    task.updated_at = utcnow()
    await db.commit()


@router.post("/tasks/{task_id}/generate-tests", response_model=TaskItem)
async def generate_task_tests(
    task_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TaskItem:
    """TDD red phase: generate the failing pytest suite for a task."""
    task, _requirement = await _get_task_or_404(db, task_id, scope)
    await _generate_task_tests_core(db, task, _requirement, scope.user.id)
    await db.refresh(task)
    return TaskItem.model_validate(task)


async def _generate_task_code_core(
    db: AsyncSession,
    task: RequirementTask,
    requirement: Requirement,
    user_id,
    *,
    failure_output: str | None = None,
) -> None:
    """TDD green phase core: generate the implementation against existing tests.

    ``failure_output`` (auto-heal path) injects the last failing test run so
    the model (or fallback) can target the concrete errors instead of guessing.
    """
    criteria = [c for c in (task.acceptance_criteria or []) if c and c.strip()]
    knowledge_context = await knowledge_service.build_knowledge_context(db, user_id)
    # RAG retrieval: similar historical tasks + past failure lessons (own
    # record excluded so a task never retrieves itself).
    rag_context = await rag_service.build_rag_context(
        db,
        owner_id=user_id,
        query=f"{task.title}\n{task.description or ''}",
        source_types=["task", "tdd_failure"],
        exclude_source_ids=[str(task.id)],
    )
    if rag_context:
        knowledge_context = f"{knowledge_context}\n{rag_context}" if knowledge_context else rag_context
    if failure_output and failure_output.strip():
        failure_block = (
            "[最近一次测试失败输出（修复目标：让以下失败用例全部转绿，针对性消除这些错误）]\n"
            + failure_output.strip()[:1600]
        )
        knowledge_context = (
            f"{knowledge_context}\n{failure_block}" if knowledge_context else failure_block
        )
    # v0.26.0 AGENTS.md 项目规则注入实现生成
    rules = await project_rules_service.get_project_rules(db, owner_id=user_id)
    messages = build_code_gen_messages(
        task_title=task.title,
        task_description=task.description,
        acceptance_criteria=criteria,
        language=task.language,
        requirement_title=requirement.title,
        test_code=task.test_code or "",
        knowledge_context=knowledge_context,
        project_rules=rules.content if rules else "",
    )
    try:
        llm_res = await llm.chat_structured(
            messages=messages,
            response_model=LLMCodeGenOutput,
            fallback_fn=lambda: fallback_generate_code(
                task_title=task.title,
                task_description=task.description,
                acceptance_criteria=criteria,
                language=task.language,
                requirement_title=requirement.title,
                test_code=task.test_code or "",
            ),
            operation="tdd_generate",
            db=db,
            user_id=user_id,
            temperature=0.2,
            fallback_on_error=True,
        )
        implementation_code = llm_res.data.implementation_code
    except Exception as exc:  # pragma: no cover - double defense-in-depth
        logger.warning("Unexpected code generation failure for task %s: %s", task.id, exc)
        implementation_code = fallback_generate_code(
            task_title=task.title,
            task_description=task.description,
            acceptance_criteria=criteria,
            language=task.language,
            requirement_title=requirement.title,
            test_code=task.test_code or "",
        ).implementation_code

    task.implementation_code = implementation_code
    task.invalidate_tests()
    task.status = "code_generated"
    task.updated_at = utcnow()
    await db.commit()


@router.post("/tasks/{task_id}/generate-code", response_model=TaskItem)
async def generate_task_code(
    task_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TaskItem:
    """TDD green phase: generate the implementation against existing tests."""
    task, _requirement = await _get_task_or_404(db, task_id, scope)
    if not (task.test_code or "").strip():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Generate tests first (TDD red phase) before generating code",
        )
    await _generate_task_code_core(db, task, _requirement, scope.user.id)
    await db.refresh(task)
    return TaskItem.model_validate(task)


async def _run_task_tests_core(
    db: AsyncSession,
    task: RequirementTask,
    requirement: Requirement,
    user_id,
) -> dict:
    """Run the task's TDD pair: real sandbox execution, static fallback.

    Returns a summary dict describing the execution mode, status, and output.
    """
    if task.language.lower() in ("python", "py"):
        # Invalidate the previous success before dispatch, including if the API
        # process stops while waiting. Reject late results for edited inputs.
        run_version = uuid4().hex
        started = await db.execute(update(RequirementTask).where(
            RequirementTask.id == task.id, RequirementTask.evidence_version == task.evidence_version,
        ).values(evidence_version=run_version, last_test_status="not_run", last_test_mode="blocked",
                 last_coverage_percent=None, last_test_output="等待当前版本的运行结果，若运行中断请重试。",
                 status="code_generated" if task.implementation_code else "pending", updated_at=utcnow()))
        if not started.rowcount:
            raise HTTPException(409, "任务发生变化，请刷新后再运行")
        await _refresh_requirement_progress(db, requirement)
        await db.commit()
        sandbox_res = await run_tdd_suite(
            task.test_code or "",
            task.implementation_code or "",
            user_id=user_id,
        )
        current = await db.execute(update(RequirementTask).where(
            RequirementTask.id == task.id, RequirementTask.evidence_version == run_version,
        ).values(updated_at=utcnow()))
        if not current.rowcount:
            raise HTTPException(409, "运行期间任务或 CI 已更新，已丢弃旧结果，请重新运行")
        if sandbox_res.mode == "blocked":
            task.last_test_output = ("运行未完成：" + sandbox_res.reason)[:1000]
            await db.commit()
            raise HTTPException(503, detail="运行未完成：" + sandbox_res.reason)
        if sandbox_res.mode == "executed":
            status_value = sandbox_res.status
            output = sandbox_res.output
            mode = "sandbox"
            coverage_percent = sandbox_res.coverage_percent
        else:
            static = run_static_tests(
                test_code=task.test_code or "",
                implementation_code=task.implementation_code or "",
                language=task.language,
            )
            status_value = static.status
            output = (
                f"沙盒真实执行不可用（{sandbox_res.reason}），已降级为静态契约校验。\n"
                f"--- 降级原因 ---\n{sandbox_res.output}\n--- 静态契约校验 ---\n{static.output}"
            )
            mode = "static_fallback"
            coverage_percent = None
    else:
        static = run_static_tests(
            test_code=task.test_code or "",
            implementation_code=task.implementation_code or "",
            language=task.language,
        )
        status_value = static.status
        output = static.output
        mode = "static"
        coverage_percent = None

    task.last_test_status = status_value
    task.last_test_mode = mode
    task.evidence_version = uuid4().hex
    task.last_test_output = output[:20000]
    # Only trust coverage numbers from genuine sandbox executions; static
    # fallback cannot measure line coverage, so clear any stale value.
    task.last_coverage_percent = coverage_percent
    if status_value == "passed":
        task.status = "completed"
    else:
        task.status = "test_failed"
    task.updated_at = utcnow()
    await _refresh_requirement_progress(db, requirement)
    await db.commit()

    # v0.24.0 auto-heal sedimentation: every real failure is upserted into the
    # RAG index as a "tdd_failure" lesson so future generation/repair prompts
    # retrieve similar past failures. Runs after the main commit (best-effort;
    # a rollback inside index_record must never discard task state).
    if status_value != "passed":
        try:
            criteria_text = "；".join(task.acceptance_criteria or [])
            await rag_service.index_record(
                db,
                owner_id=user_id,
                source_type="tdd_failure",
                source_id=str(task.id),
                title=f"TDD 失败案例：{task.title}",
                content=(
                    f"任务：{task.title}\n"
                    f"验收标准：{criteria_text}\n"
                    f"执行模式：{mode}\n"
                    f"失败输出：\n{(task.last_test_output or '')[:1200]}"
                ),
            )
        except Exception as exc:  # pragma: no cover - best-effort indexing
            logger.warning("tdd_failure indexing failed for task %s: %s", task.id, exc)

    # v0.25.0 golden harvest: sandbox tests all green with coverage met
    # sediment a golden eval pair (tests + impl) for the model arena.
    # Best-effort: a harvest failure must never disturb task state.
    if (
        status_value == "passed"
        and mode == "sandbox"
        and coverage_percent is not None
        and coverage_percent >= settings.GATE_COVERAGE_MIN
        and (task.test_code or "").strip()
        and (task.implementation_code or "").strip()
    ):
        try:
            base_input = {
                "task_title": task.title,
                "task_description": task.description or "",
                "acceptance_criteria": [
                    c for c in (task.acceptance_criteria or []) if c and str(c).strip()
                ],
                "language": task.language,
                "requirement_title": requirement.title,
            }
            await eval_service.harvest_case(
                db,
                owner_id=user_id,
                pipeline="tests",
                name=f"测试生成：{task.title}",
                input_text=json.dumps(base_input, ensure_ascii=False),
                expected_text=task.test_code or "",
                source_type="task_tests",
                source_id=str(task.id),
            )
            await eval_service.harvest_case(
                db,
                owner_id=user_id,
                pipeline="impl",
                name=f"代码实现：{task.title}",
                input_text=json.dumps(
                    {**base_input, "test_code": task.test_code or ""}, ensure_ascii=False
                ),
                expected_text=task.implementation_code or "",
                source_type="task_impl",
                source_id=str(task.id),
            )
        except Exception as exc:  # pragma: no cover - best-effort harvest
            logger.warning("golden harvest failed for task %s: %s", task.id, exc)

    return {
        "task_id": str(task.id),
        "task_title": task.title,
        "mode": mode,
        "status": status_value,
        "coverage_percent": (
            round(coverage_percent, 1) if coverage_percent is not None else None
        ),
        "output": (task.last_test_output or "")[:600],
    }


@router.post("/tasks/{task_id}/run-tests", response_model=TaskItem)
async def run_task_tests(
    task_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TaskItem:
    """Run the task's TDD pair: real sandbox execution with static fallback."""
    task, requirement = await _get_task_or_404(db, task_id, scope)
    await _run_task_tests_core(db, task, requirement, scope.user.id)
    await db.refresh(task)
    return TaskItem.model_validate(task)


@router.post("/tasks/{task_id}/auto-heal", response_model=TaskAutoHealResponse)
async def auto_heal_task(
    task_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TaskAutoHealResponse:
    """Self-healing loop for a failed TDD task: sediment the failure lesson,
    regenerate the implementation against the failing output, re-run the
    sandbox tests, and resubmit the requirement for AI review when the heal
    succeeds and the requirement had been reviewed before."""
    task, requirement = await _get_task_or_404(db, task_id, scope)
    if not (task.test_code or "").strip() or not (task.implementation_code or "").strip():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="自愈需要已有测试与实现代码（先生成 TDD 产物再触发自愈）",
        )
    if task.last_test_status != "failed" and task.status != "test_failed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="任务当前没有失败记录（last_test_status 不是 failed），无需自愈",
        )

    notes: list[str] = []
    failure_output = task.last_test_output or ""

    # 1) Failure-aware regeneration (the failing output is injected into the
    #    prompt; tdd_failure lessons are retrieved via RAG inside the core).
    await _generate_task_code_core(
        db, task, requirement, scope.user.id, failure_output=failure_output
    )
    notes.append("已基于最近失败输出重新生成实现（失败感知重试）")

    # 2) Re-run the sandbox test suite.
    run_summary = await _run_task_tests_core(db, task, requirement, scope.user.id)
    healed = run_summary["status"] == "passed"

    # 3) Resubmit for AI review when healed and the requirement was reviewed
    #    before (pipeline continuity: fix -> retest -> re-review).
    review_id: str | None = None
    resubmitted = False
    if healed:
        prior_review = (
            await db.execute(
                select(Review.id).where(Review.requirement_id == requirement.id).limit(1)
            )
        ).scalar_one_or_none()
        if prior_review is not None:
            try:
                review = await pipeline_service.submit_requirement_to_review(
                    db, requirement, user_id=scope.user.id
                )
                review_id = str(review.id)
                resubmitted = True
                notes.append("修复成功，已重新送审（AI 审查后台执行中）")
            except ValueError as exc:
                notes.append(f"重送审跳过：{exc}")
        else:
            notes.append("修复成功（需求此前未送审，跳过重送审）")
    else:
        notes.append(
            "自愈后测试仍未通过：建议查看失败输出、在 AI 工作区人工修复，"
            "或配置更强的模型后重试"
        )

    await pipeline_service.recalculate_stage(db, requirement)
    return TaskAutoHealResponse(
        task_id=str(task.id),
        healed=healed,
        mode=run_summary.get("mode", ""),
        status=run_summary.get("status", ""),
        coverage_percent=run_summary.get("coverage_percent"),
        output=run_summary.get("output", ""),
        review_id=review_id,
        resubmitted=resubmitted,
        notes=notes,
    )


@router.get("/{requirement_id}/next-steps", response_model=NextStepListResponse)
async def get_requirement_next_steps(
    requirement_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> NextStepListResponse:
    """v0.26.0 Trae-style「智能下一步」：确定性规则引擎给出的推进建议链."""
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
    items = await next_step_service.build_requirement_next_steps(db, requirement)
    return NextStepListResponse(
        items=[NextStepItem(**item) for item in items],
        pipeline_stage=requirement.pipeline_stage or "requirement",
    )


@router.get("/{requirement_id}/pipeline/gate", response_model=GateReport)
async def get_pipeline_gate(
    requirement_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> GateReport:
    """Evaluate the release quality gate (tasks + AI review + human gate + issues)."""
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
    report = await pipeline_service.evaluate_gate(db, requirement)
    return GateReport(**report)


@router.post("/{requirement_id}/pipeline/advance", response_model=AdvanceStageResponse)
async def advance_pipeline_stage(
    requirement_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> AdvanceStageResponse:
    """Advance the requirement to the next pipeline stage when conditions hold."""
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
    result = await pipeline_service.advance_stage(db, requirement)
    # v0.26.0 里程碑通知：管道推进成功时提醒 owner（同阶段去重）
    if result.get("advanced"):
        try:
            await reminder_service.notify_stage_advanced(db, requirement)
        except Exception:  # pragma: no cover - notification must not block advance
            logger.warning("Stage notification failed for %s", requirement_id, exc_info=True)
            await db.rollback()
    return AdvanceStageResponse(**result)


@router.post("/{requirement_id}/pipeline/submit-review", response_model=PipelineSubmitReviewResponse)
async def submit_pipeline_review(
    requirement_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> PipelineSubmitReviewResponse:
    """Assemble TDD artifacts into a diff and launch a linked AI review."""
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
    try:
        review = await pipeline_service.submit_requirement_to_review(
            db, requirement, user_id=scope.user.id
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    return PipelineSubmitReviewResponse(
        review_id=review.id,
        title=review.title,
        status=review.status,  # type: ignore[arg-type]
        stage=requirement.pipeline_stage,  # type: ignore[arg-type]
    )


@router.post("/{requirement_id}/pipeline/submit-pr", response_model=PipelineSubmitPRResponse)
async def submit_pipeline_pr(
    requirement_id: UUID,
    payload: PipelineSubmitPRRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> PipelineSubmitPRResponse:
    """Push TDD artifacts to a GitHub branch, open a PR, and launch AI review with PR write-back."""
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
    import httpx

    try:
        review, pr_info = await pipeline_service.submit_requirement_to_github_pr(
            db,
            requirement,
            user_id=scope.user.id,
            repo_full_name=payload.repo.strip(),
            token=payload.token,
            base_branch=(payload.base_branch or None),
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"GitHub API 调用失败：{exc}",
        ) from exc
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from exc
    return PipelineSubmitPRResponse(
        review_id=review.id,
        repo=review.repo_name or payload.repo.strip(),
        branch=review.branch or "",
        pr_number=review.pr_number or 0,
        pr_url=str(pr_info.get("html_url") or ""),
        files_committed=int(pr_info.get("files_committed") or 0),
        title=review.title,
        stage=requirement.pipeline_stage,  # type: ignore[arg-type]
    )


@router.post(
    "/{requirement_id}/pipeline/release",
    response_model=DeploymentItem,
    status_code=status.HTTP_201_CREATED,
)
async def release_pipeline_requirement(
    requirement_id: UUID,
    payload: PipelineReleaseRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> DeploymentItem:
    """Gate-checked, versioned release of a requirement (v1.0, v1.1, ...)."""
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
    host_id = payload.host_id
    if host_id is not None:
        from app.models.terminal import TerminalHost

        host = (
            await db.execute(select(TerminalHost).where(TerminalHost.id == host_id))
        ).scalar_one_or_none()
        if host is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SSH host not found")
        if not scope.is_admin_view and host.owner_id != scope.user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to release to this SSH host",
            )
    try:
        deployment = await pipeline_service.release_requirement(
            db,
            requirement,
            user_id=scope.user.id,
            environment=payload.environment,
            host_id=host_id,
        )
    except GateBlockedError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    return DeploymentItem.model_validate(deployment)


@router.post("/{requirement_id}/pipeline/auto", response_model=PipelineAutoFlowResponse)
async def run_pipeline_auto(
    requirement_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> PipelineAutoFlowResponse:
    """Run the full 0->1 flow: decompose -> TDD per task -> sandbox tests -> AI review submit.

    The background review runs asynchronously after submission; use the gate
    endpoint to poll its outcome and the manual-review flow to clear the gate.
    """
    requirement = await _get_requirement_or_404(db, requirement_id, scope)
    notes: list[str] = []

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
    decomposed = False
    if not tasks:
        await _decompose_core(db, requirement, scope.user.id)
        decomposed = True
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
        notes.append(f"SDD 拆解完成：{len(tasks)} 个任务")

    test_runs: list[dict] = []
    completed = 0
    failed = 0
    for task in tasks:
        if not (task.test_code or "").strip():
            await _generate_task_tests_core(db, task, requirement, scope.user.id)
        if not (task.implementation_code or "").strip():
            await _generate_task_code_core(db, task, requirement, scope.user.id)
        run_summary = await _run_task_tests_core(db, task, requirement, scope.user.id)
        test_runs.append(run_summary)
        if run_summary["status"] == "passed":
            completed += 1
        else:
            failed += 1
            notes.append(f"任务「{task.title}」测试未通过（{run_summary['mode']}）")

    review = None
    if failed == 0 and tasks:
        try:
            review = await pipeline_service.submit_requirement_to_review(
                db, requirement, user_id=scope.user.id
            )
            notes.append("TDD 产物已送审（AI 审查后台执行中）")
        except ValueError as exc:
            notes.append(f"送审跳过：{exc}")
    elif tasks:
        notes.append("存在测试未通过的任务，未送审（先修复失败任务）")

    await pipeline_service.recalculate_stage(db, requirement)
    refreshed = list(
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
    return PipelineAutoFlowResponse(
        stage=requirement.pipeline_stage,  # type: ignore[arg-type]
        requirement=await _requirement_detail(db, requirement, refreshed),
        decomposed=decomposed,
        tasks_processed=len(tasks),
        tasks_completed=completed,
        tasks_failed=failed,
        test_runs=test_runs,
        review_id=review.id if review is not None else None,
        review_status=review.status if review is not None else None,
        notes=notes,
    )


@router.get("/{requirement_id}/traceability")
async def get_requirement_traceability(
    requirement_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    """Return full end-to-end traceability graph & chronological timeline for one requirement.

    Links Requirement -> Tasks (TDD) -> Handoffs -> Workspace Files -> AI Reviews
    -> Review Issues -> Deployments with explicit stage verdicts (pass/fail/in_progress/not_run).
    """
    requirement = await _get_requirement_or_404(db, requirement_id, scope)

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
    task_ids = [t.id for t in tasks]

    handoffs: list[HandoffEvent] = []
    if task_ids:
        handoffs = list(
            (
                await db.execute(
                    select(HandoffEvent)
                    .where(HandoffEvent.task_id.in_(task_ids))
                    .order_by(HandoffEvent.created_at.asc())
                )
            )
            .scalars()
            .all()
        )

    ws_filters = [WorkspaceFile.requirement_id == requirement.id]
    if task_ids:
        from sqlalchemy import or_

        ws_filters = [or_(WorkspaceFile.requirement_id == requirement.id, WorkspaceFile.task_id.in_(task_ids))]
    workspace_files = list(
        (
            await db.execute(
                select(WorkspaceFile)
                .where(*ws_filters)
                .order_by(WorkspaceFile.updated_at.desc())
            )
        )
        .scalars()
        .all()
    )

    reviews = list(
        (
            await db.execute(
                select(Review)
                .where(Review.requirement_id == requirement.id)
                .order_by(Review.created_at.asc())
            )
        )
        .scalars()
        .all()
    )
    review_ids = [r.id for r in reviews]

    issues: list[ReviewIssue] = []
    if review_ids:
        issues = list(
            (
                await db.execute(
                    select(ReviewIssue)
                    .where(ReviewIssue.review_id.in_(review_ids))
                    .order_by(ReviewIssue.created_at.asc())
                )
            )
            .scalars()
            .all()
        )

    dep_filters = [Deployment.requirement_id == requirement.id]
    if review_ids:
        from sqlalchemy import or_

        dep_filters = [or_(Deployment.requirement_id == requirement.id, Deployment.review_id.in_(review_ids))]
    deployments = list(
        (
            await db.execute(
                select(Deployment)
                .where(*dep_filters)
                .order_by(Deployment.created_at.asc())
            )
        )
        .scalars()
        .all()
    )

    # Compute explicit per-stage status (never masquerade NOT_RUN as PASS)
    if not tasks:
        tdd_status = "not_run"
    elif any(t.last_test_status == "failed" or t.status in ("failed", "test_failed") for t in tasks):
        tdd_status = "fail"
    elif all(t.status == "completed" for t in tasks):
        tdd_status = "pass"
    else:
        tdd_status = "in_progress"

    ws_status = "pass" if workspace_files else "not_run"

    if not reviews:
        review_status = "not_run"
    elif any(r.status == "failed" or r.verdict == "request_changes" for r in reviews):
        review_status = "fail"
    elif any(r.status == "completed" for r in reviews):
        review_status = "pass"
    else:
        review_status = "in_progress"

    open_issues = [i for i in issues if i.status == "open"]
    if not reviews:
        issues_status = "not_run"
    elif any(i.severity in ("critical", "high") for i in open_issues):
        issues_status = "fail"
    elif open_issues:
        issues_status = "in_progress"
    else:
        issues_status = "pass"

    if not deployments:
        deploy_status = "not_run"
    elif deployments[-1].status == "succeeded":
        deploy_status = "pass"
    elif deployments[-1].status == "failed":
        deploy_status = "fail"
    else:
        deploy_status = "in_progress"

    stages = [
        {
            "key": "requirement",
            "label": "需求定义",
            "status": "pass",
            "count": 1,
            "summary": f"{requirement.priority.upper()} · {requirement.status}",
        },
        {
            "key": "tasks_tdd",
            "label": "SDD 任务与 TDD",
            "status": tdd_status,
            "count": len(tasks),
            "summary": (
                f"已完成 {sum(1 for t in tasks if t.status == 'completed')}/{len(tasks)}"
                if tasks
                else "尚未拆解任务"
            ),
        },
        {
            "key": "workspace",
            "label": "工作区源码产物",
            "status": ws_status,
            "count": len(workspace_files),
            "summary": f"{len(workspace_files)} 个关联源码文件" if workspace_files else "尚未导入工作区",
        },
        {
            "key": "review",
            "label": "AI 代码审查",
            "status": review_status,
            "count": len(reviews),
            "summary": (
                f"最新结论: {reviews[-1].verdict or reviews[-1].status}"
                + (f" ({reviews[-1].score}分)" if reviews[-1].score is not None else "")
                if reviews
                else "尚未提交审查"
            ),
        },
        {
            "key": "issues",
            "label": "缺陷与修复",
            "status": issues_status,
            "count": len(issues),
            "summary": (
                f"未解决 {len(open_issues)} / 总计 {len(issues)}"
                if issues
                else ("审查零缺陷" if reviews else "未进入审查阶段")
            ),
        },
        {
            "key": "deployment",
            "label": "发布部署与线上状态",
            "status": deploy_status,
            "count": len(deployments),
            "summary": (
                f"最新 {deployments[-1].environment} · {deployments[-1].status}"
                + (f" ({deployments[-1].version})" if deployments[-1].version else "")
                if deployments
                else "尚未触发部署"
            ),
        },
    ]

    timeline: list[dict[str, object]] = [
        {
            "id": f"req-{requirement.id}",
            "stage": "requirement",
            "kind": "requirement",
            "title": f"创建需求：{requirement.title}",
            "status": requirement.status,
            "detail": f"语言 {requirement.language} · 优先级 {requirement.priority}",
            "timestamp": requirement.created_at.isoformat(),
            "route": f"/requirements/{requirement.id}",
        }
    ]
    for t in tasks:
        cov = f" · 覆盖率 {round(t.last_coverage_percent, 1)}%" if t.last_coverage_percent is not None else ""
        timeline.append(
            {
                "id": f"task-{t.id}",
                "stage": "tasks_tdd",
                "kind": "task",
                "title": f"任务 #{t.order_index + 1}：{t.title}",
                "status": t.status,
                "detail": f"测试状态: {t.last_test_status}{cov}",
                "timestamp": t.updated_at.isoformat(),
                "route": f"/workspace?task={t.id}",
            }
        )
    for h in handoffs:
        timeline.append(
            {
                "id": f"handoff-{h.id}",
                "stage": "tasks_tdd",
                "kind": "handoff",
                "title": f"交付交接（{h.action}）",
                "status": h.test_status,
                "detail": (h.note or "")[:160],
                "timestamp": h.created_at.isoformat(),
                "route": "/handoffs",
            }
        )
    for wf in workspace_files:
        rel = f"{wf.path}/{wf.filename}" if wf.path else wf.filename
        timeline.append(
            {
                "id": f"wf-{wf.id}",
                "stage": "workspace",
                "kind": "workspace_file",
                "title": f"代码产物：{rel}",
                "status": wf.source_type,
                "detail": f"{wf.language} · {len(wf.content or '')} 字符",
                "timestamp": wf.updated_at.isoformat(),
                "route": "/workspace",
            }
        )
    for r in reviews:
        timeline.append(
            {
                "id": f"rev-{r.id}",
                "stage": "review",
                "kind": "review",
                "title": f"AI 代码审查：{r.title}",
                "status": r.verdict or r.status,
                "detail": (
                    f"评分 {r.score if r.score is not None else '--'} · 模型 {r.model_used or 'fallback'}"
                    + (f" · 人工门禁 {r.manual_review_status}" if r.manual_review_status else "")
                ),
                "timestamp": r.created_at.isoformat(),
                "route": f"/reports/{r.id}",
            }
        )
    for issue in issues:
        timeline.append(
            {
                "id": f"iss-{issue.id}",
                "stage": "issues",
                "kind": "issue",
                "title": f"[{issue.severity.upper()}] {issue.title}",
                "status": issue.status,
                "detail": f"{issue.file_path}" + (f":{issue.line_number}" if issue.line_number else ""),
                "timestamp": issue.created_at.isoformat(),
                "route": "/issues",
            }
        )
    for dep in deployments:
        timeline.append(
            {
                "id": f"dep-{dep.id}",
                "stage": "deployment",
                "kind": "deployment",
                "title": f"部署至 {dep.environment}：{dep.title}",
                "status": dep.status,
                "detail": (dep.error_message or dep.summary or dep.version or "部署记录")[:180],
                "timestamp": dep.created_at.isoformat(),
                "route": f"/deployments/{dep.id}",
            }
        )

    timeline.sort(key=lambda item: str(item["timestamp"]))

    return {
        "requirement_id": str(requirement.id),
        "requirement_title": requirement.title,
        "pipeline_stage": requirement.pipeline_stage,
        "stages": stages,
        "timeline": timeline,
        "counts": {
            "tasks": len(tasks),
            "handoffs": len(handoffs),
            "workspace_files": len(workspace_files),
            "reviews": len(reviews),
            "issues_total": len(issues),
            "issues_open": len(open_issues),
            "deployments": len(deployments),
        },
    }
