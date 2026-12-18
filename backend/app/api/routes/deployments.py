"""Deployment pipeline endpoints and the AIOps telemetry/insight surface."""

from __future__ import annotations

import logging
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import AfterValidator
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.llm.client import llm
from app.llm.fallback import fallback_ops_insight
from app.models.deployment import Deployment
from app.models.llm_usage import LLMUsageLog
from app.models.requirement import Requirement, RequirementTask
from app.models.review import Review, ReviewIssue
from app.models.terminal import TerminalCommand, TerminalHost, TerminalSession
from app.prompts.ops_insight import build_ops_insight_messages
from app.schemas.validators import reject_null_bytes
from app.schemas.workflow import (
    DeploymentCreateRequest,
    DeploymentEnv,
    DeploymentItem,
    DeploymentListResponse,
    DeploymentStatus,
    OpsInsightResponse,
    OpsOverviewData,
    RollbackResponse,
)
from app.services.deployment_runner import launch_deployment_task

logger = logging.getLogger(__name__)

router = APIRouter(tags=["deployments", "ops"])

_RUNNING_REVIEW_STATUSES = ("pending", "parsing", "llm_review", "persisting")
_RUNNING_DEPLOY_STATUSES = ("pending", "building", "testing", "deploying")


async def _get_deployment_or_404(
    db: AsyncSession,
    deployment_id: UUID,
    scope: ViewScope,
) -> Deployment:
    res = await db.execute(select(Deployment).where(Deployment.id == deployment_id))
    deployment = res.scalar_one_or_none()
    if deployment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Deployment not found")
    if not scope.is_admin_view and deployment.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this deployment",
        )
    return deployment


@router.post("/deployments", response_model=DeploymentItem, status_code=status.HTTP_201_CREATED)
async def create_deployment(
    payload: DeploymentCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> DeploymentItem:
    """Launch a deployment pipeline (optionally bound to a requirement + SSH host)."""
    if payload.requirement_id is not None:
        requirement = (
            await db.execute(select(Requirement).where(Requirement.id == payload.requirement_id))
        ).scalar_one_or_none()
        if requirement is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found"
            )
        if not scope.is_admin_view and requirement.owner_id != scope.user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to deploy this requirement",
            )
        title = (payload.title or "").strip() or f"部署：{requirement.title}"[:255]
    else:
        title = (payload.title or "").strip() or "独立部署"[:255]

    host_id = payload.host_id
    if host_id is not None:
        host = (
            await db.execute(select(TerminalHost).where(TerminalHost.id == host_id))
        ).scalar_one_or_none()
        if host is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SSH host not found")
        if not scope.is_admin_view and host.owner_id != scope.user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to deploy to this SSH host",
            )
        if not title or title == "独立部署":
            title = f"部署：{host.name}"[:255]

    deployment = Deployment(
        owner_id=scope.user.id,
        title=title,
        requirement_id=payload.requirement_id,
        host_id=host_id,
        environment=payload.environment,
        version=(payload.version or "").strip() or None,
        status="pending",
        steps=[],
    )
    db.add(deployment)
    await db.commit()
    await db.refresh(deployment)

    launch_deployment_task(deployment.id)
    return DeploymentItem.model_validate(deployment)


@router.get("/deployments", response_model=DeploymentListResponse)
async def list_deployments(
    q: Annotated[str | None, Query(), AfterValidator(reject_null_bytes)] = None,
    env: DeploymentEnv | None = Query(default=None, alias="environment"),
    deploy_status: Annotated[DeploymentStatus | None, Query(alias="status")] = None,
    requirement_id: UUID | None = Query(default=None, alias="requirement_id"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> DeploymentListResponse:
    """List deployment pipeline runs."""
    filters = []
    if scope.owner_filter_id is not None:
        filters.append(Deployment.owner_id == scope.owner_filter_id)
    if env is not None:
        filters.append(Deployment.environment == env)
    if deploy_status is not None:
        filters.append(Deployment.status == deploy_status)
    if requirement_id is not None:
        filters.append(Deployment.requirement_id == requirement_id)
    if q and q.strip():
        filters.append(Deployment.title.ilike(f"%{q.strip()}%"))

    total = int(
        (await db.execute(select(func.count(Deployment.id)).where(*filters))).scalar_one() or 0
    )
    rows = list(
        (
            await db.execute(
                select(Deployment)
                .where(*filters)
                .order_by(Deployment.created_at.desc())
                .offset(offset)
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    items = [DeploymentItem.model_validate(row) for row in rows]
    return DeploymentListResponse(items=items, total=total)


@router.get("/deployments/{deployment_id}", response_model=DeploymentItem)
async def get_deployment_detail(
    deployment_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> DeploymentItem:
    """Return a deployment with its step-by-step pipeline execution record."""
    deployment = await _get_deployment_or_404(db, deployment_id, scope)
    return DeploymentItem.model_validate(deployment)


async def _build_overview_payload(db: AsyncSession, scope: ViewScope) -> dict:
    """Aggregate platform telemetry across reviews, issues, SDD, deployments, and LLM usage."""
    owner_filter = scope.owner_filter_id

    review_filters = [Review.owner_id == owner_filter] if owner_filter else []
    total_reviews = int(
        (
            await db.execute(select(func.count(Review.id)).where(*review_filters))
        ).scalar_one()
        or 0
    )
    review_status_rows = (
        await db.execute(
            select(Review.status, func.count(Review.id))
            .where(*review_filters)
            .group_by(Review.status)
        )
    ).all()
    review_status_map = {row[0]: int(row[1] or 0) for row in review_status_rows}

    issue_filters = [ReviewIssue.owner_id == owner_filter] if owner_filter else []
    total_issues = int(
        (
            await db.execute(select(func.count(ReviewIssue.id)).where(*issue_filters))
        ).scalar_one()
        or 0
    )
    open_issues = int(
        (
            await db.execute(
                select(func.count(ReviewIssue.id)).where(
                    *issue_filters,
                    ReviewIssue.status == "open",
                )
            )
        ).scalar_one()
        or 0
    )

    requirement_filters = [Requirement.owner_id == owner_filter] if owner_filter else []
    total_requirements = int(
        (
            await db.execute(select(func.count(Requirement.id)).where(*requirement_filters))
        ).scalar_one()
        or 0
    )
    requirement_status_rows = (
        await db.execute(
            select(Requirement.status, func.count(Requirement.id))
            .where(*requirement_filters)
            .group_by(Requirement.status)
        )
    ).all()
    requirement_status_map = {row[0]: int(row[1] or 0) for row in requirement_status_rows}

    task_filters = [RequirementTask.owner_id == owner_filter] if owner_filter else []
    total_tasks = int(
        (
            await db.execute(select(func.count(RequirementTask.id)).where(*task_filters))
        ).scalar_one()
        or 0
    )
    completed_tasks = int(
        (
            await db.execute(
                select(func.count(RequirementTask.id)).where(
                    *task_filters,
                    RequirementTask.status == "completed",
                )
            )
        ).scalar_one()
        or 0
    )
    failed_tasks = int(
        (
            await db.execute(
                select(func.count(RequirementTask.id)).where(
                    *task_filters,
                    RequirementTask.status.in_(("test_failed", "failed")),
                )
            )
        ).scalar_one()
        or 0
    )
    pending_tasks = max(0, total_tasks - completed_tasks - failed_tasks)

    deploy_filters = [Deployment.owner_id == owner_filter] if owner_filter else []
    total_deploys = int(
        (
            await db.execute(select(func.count(Deployment.id)).where(*deploy_filters))
        ).scalar_one()
        or 0
    )
    deploy_status_rows = (
        await db.execute(
            select(Deployment.status, func.count(Deployment.id))
            .where(*deploy_filters)
            .group_by(Deployment.status)
        )
    ).all()
    deploy_status_map = {row[0]: int(row[1] or 0) for row in deploy_status_rows}
    running_deploys = sum(deploy_status_map.get(s, 0) for s in _RUNNING_DEPLOY_STATUSES)

    # Terminal (SSH workspace) telemetry.
    host_filters = [TerminalHost.owner_id == owner_filter] if owner_filter else []
    total_hosts = int(
        (await db.execute(select(func.count(TerminalHost.id)).where(*host_filters))).scalar_one()
        or 0
    )
    online_hosts = int(
        (
            await db.execute(
                select(func.count(TerminalHost.id)).where(*host_filters, TerminalHost.status == "online")
            )
        ).scalar_one()
        or 0
    )
    session_filters = [TerminalSession.owner_id == owner_filter] if owner_filter else []
    total_sessions = int(
        (
            await db.execute(select(func.count(TerminalSession.id)).where(*session_filters))
        ).scalar_one()
        or 0
    )
    active_sessions = int(
        (
            await db.execute(
                select(func.count(TerminalSession.id)).where(
                    *session_filters, TerminalSession.status == "active"
                )
            )
        ).scalar_one()
        or 0
    )
    command_filters = [TerminalCommand.owner_id == owner_filter] if owner_filter else []
    cmd_agg = (
        await db.execute(
            select(
                func.count(TerminalCommand.id),
                func.sum(case((TerminalCommand.result_action == "blocked", 1), else_=0)),
            ).where(*command_filters)
        )
    ).one()
    total_commands = int(cmd_agg[0] or 0)
    blocked_commands = int(cmd_agg[1] or 0)

    llm_filters = [LLMUsageLog.user_id == owner_filter] if owner_filter else []
    llm_agg = (
        await db.execute(
            select(
                func.count(LLMUsageLog.id),
                func.coalesce(func.sum(LLMUsageLog.total_tokens), 0),
                func.coalesce(func.sum(LLMUsageLog.estimated_cost_usd), 0),
                func.sum(case((LLMUsageLog.is_fallback.is_(True), 1), else_=0)),
            ).where(*llm_filters)
        )
    ).one()
    total_llm_calls = int(llm_agg[0] or 0)
    total_tokens = int(llm_agg[1] or 0)
    total_cost = float(llm_agg[2] or 0)
    fallback_calls = int(llm_agg[3] or 0)
    fallback_ratio = (fallback_calls / total_llm_calls) if total_llm_calls else 0.0

    recent_rows = list(
        (
            await db.execute(
                select(Deployment)
                .where(*deploy_filters)
                .order_by(Deployment.created_at.desc())
                .limit(5)
            )
        )
        .scalars()
        .all()
    )

    return {
        "reviews": {
            "total": total_reviews,
            "completed": review_status_map.get("completed", 0),
            "failed": review_status_map.get("failed", 0),
            "running": sum(review_status_map.get(s, 0) for s in _RUNNING_REVIEW_STATUSES),
        },
        "issues": {"total": total_issues, "open": open_issues},
        "sdd": {
            "total_requirements": total_requirements,
            "decomposed": requirement_status_map.get("decomposed", 0)
            + requirement_status_map.get("in_progress", 0)
            + requirement_status_map.get("completed", 0),
            "total_tasks": total_tasks,
            "completed_tasks": completed_tasks,
            "failed_tasks": failed_tasks,
            "pending_tasks": pending_tasks,
        },
        "deployments": {
            "total": total_deploys,
            "running": running_deploys,
            "succeeded": deploy_status_map.get("succeeded", 0),
            "failed": deploy_status_map.get("failed", 0),
        },
        "terminal": {
            "hosts": total_hosts,
            "online_hosts": online_hosts,
            "sessions": total_sessions,
            "active_sessions": active_sessions,
            "commands": total_commands,
            "blocked_commands": blocked_commands,
        },
        "llm": {
            "total_calls": total_llm_calls,
            "total_tokens": total_tokens,
            "total_cost_usd": round(total_cost, 6),
            "fallback_calls": fallback_calls,
            "is_fallback_ratio": round(fallback_ratio, 4),
        },
        "recent_deployments": [
            DeploymentItem.model_validate(row).model_dump(mode="json") for row in recent_rows
        ],
    }


@router.post("/deployments/{deployment_id}/retry", response_model=DeploymentItem)
async def retry_deployment(
    deployment_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> DeploymentItem:
    """Relaunch a failed (or rolled-back) deployment pipeline from scratch."""
    deployment = await _get_deployment_or_404(db, deployment_id, scope)
    if deployment.status in _RUNNING_DEPLOY_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Deployment is already running",
        )
    if deployment.status == "succeeded":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Deployment already succeeded; create a new one instead",
        )

    deployment.status = "pending"
    deployment.steps = []
    deployment.summary = None
    deployment.error_message = None
    deployment.completed_at = None
    await db.commit()
    await db.refresh(deployment)

    launch_deployment_task(deployment.id)
    return DeploymentItem.model_validate(deployment)


@router.post("/deployments/{deployment_id}/rollback", response_model=RollbackResponse)
async def rollback_deployment(
    deployment_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> RollbackResponse:
    """Roll a deployment back to the previous successful release of its requirement.

    Marks the current deployment ``rolled_back`` and launches a fresh pipeline
    carrying the target version, so the rollback itself is fully audited in
    the deployment history.
    """
    deployment = await _get_deployment_or_404(db, deployment_id, scope)
    if deployment.status in _RUNNING_DEPLOY_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Deployment is still running; wait for it to finish before rolling back",
        )
    if deployment.requirement_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only requirement-bound deployments can be rolled back",
        )

    previous = (
        await db.execute(
            select(Deployment)
            .where(
                Deployment.requirement_id == deployment.requirement_id,
                Deployment.id != deployment.id,
                Deployment.environment == deployment.environment,
                Deployment.status == "succeeded",
                Deployment.created_at < deployment.created_at,
            )
            .order_by(Deployment.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if previous is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="没有可回滚的历史版本（需存在更早的同环境成功发布）",
        )

    target_version = previous.version or f"v0-{str(previous.id)[:8]}"
    deployment.status = "rolled_back"
    deployment.summary = (deployment.summary or "") + f" | 已回滚至 {target_version}"
    await db.commit()

    rollback = Deployment(
        owner_id=scope.user.id,
        title=f"回滚至 {target_version}：{deployment.title}"[:255],
        requirement_id=deployment.requirement_id,
        review_id=previous.review_id,
        host_id=deployment.host_id,
        environment=deployment.environment,
        version=target_version,
        status="pending",
        steps=[],
        gate_summary={
            "gate": "rollback",
            "source_deployment_id": str(deployment.id),
            "target_deployment_id": str(previous.id),
            "target_version": target_version,
        },
    )
    db.add(rollback)
    await db.commit()
    await db.refresh(rollback)

    launch_deployment_task(rollback.id)
    return RollbackResponse(
        rolled_back_id=deployment.id,
        new_deployment_id=rollback.id,
        target_version=target_version,
        new_status=rollback.status,  # type: ignore[arg-type]
    )


@router.get("/ops/overview", response_model=OpsOverviewData)
async def get_ops_overview(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> OpsOverviewData:
    """Return aggregated platform telemetry for the ops dashboard."""
    payload = await _build_overview_payload(db, scope)
    return OpsOverviewData(
        reviews=payload["reviews"],
        issues=payload["issues"],
        sdd=payload["sdd"],
        deployments=payload["deployments"],
        terminal=payload["terminal"],
        llm=payload["llm"],
        recent_deployments=[DeploymentItem.model_validate(item) for item in payload["recent_deployments"]],
    )


@router.post("/ops/insight", response_model=OpsInsightResponse)
async def generate_ops_insight(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> OpsInsightResponse:
    """Generate an AI (or deterministic fallback) operational insight report."""
    overview_payload = await _build_overview_payload(db, scope)

    messages = build_ops_insight_messages(overview_payload=overview_payload)
    try:
        llm_res = await llm.chat_text(
            messages=messages,
            fallback_fn=lambda: fallback_ops_insight(overview_payload),
            operation="ops_insight",
            db=db,
            user_id=scope.user.id,
            temperature=0.3,
        )
        report_markdown = llm_res.content
        model_used = llm_res.model
        is_fallback = llm_res.is_fallback
    except Exception as exc:  # pragma: no cover - double defense-in-depth
        logger.warning("Unexpected ops insight failure: %s", exc)
        report_markdown = fallback_ops_insight(overview_payload)
        model_used = "deterministic-fallback"
        is_fallback = True

    return OpsInsightResponse(
        report_markdown=report_markdown,
        model=model_used or "deterministic-fallback",
        is_fallback=is_fallback,
        generated_at=utcnow(),
    )
