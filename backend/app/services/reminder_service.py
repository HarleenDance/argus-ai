"""v0.26.0 due & milestone reminders (WorkBuddy parity).

Idempotent reminder scans piggybacked on the notification list poll:
- task due reminders (overdue / due today) for the assignee,
- requirement completion milestones for the owner,
- pipeline stage advancement notices (event hook from the workflow route).

Dedup key lives in ``Notification.source`` so a scan can be re-run safely.
"""

from __future__ import annotations

import logging
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.models.notification import Notification
from app.models.requirement import Requirement, RequirementTask
from app.services.notification_service import add_notification
from app.services.pipeline_service import stage_label

logger = logging.getLogger(__name__)

# 已结束的任务不再产生到期提醒
_TASK_CLOSED_STATUSES = ("completed", "failed")


def _task_due_source(task_id, due_date) -> str:
    # 含 due_date：改期后视为新提醒（旧提醒由 clear-read / delete 清理）
    return f"task_due:{task_id}:{due_date.isoformat()}"


def _milestone_source(requirement_id) -> str:
    return f"req_milestone:{requirement_id}"


def _stage_source(requirement_id, stage: str) -> str:
    return f"stage:{requirement_id}:{stage}"


async def _existing_sources(
    db: AsyncSession, owner_id: UUID, sources: set[str]
) -> set[str]:
    """Sources for which the owner already has a notification (dedup)."""
    if not sources:
        return set()
    rows = await db.execute(
        select(Notification.source).where(
            Notification.owner_id == owner_id,
            Notification.source.in_(sources),
        )
    )
    return set(rows.scalars().all())


async def scan_due_reminders(db: AsyncSession, *, user_id: UUID) -> int:
    """Scan due tasks + completion milestones for one user; create notifications.

    Idempotent: repeated calls never duplicate rows (source dedup). Returns
    the number of newly created notifications (caller-visible side effect:
    commits when anything was created).
    """
    today = utcnow().date()
    created = 0

    # -- 1) 任务到期提醒（assignee 视角）：未完成且 due_date <= today
    due_tasks = (
        (
            await db.execute(
                select(RequirementTask).where(
                    RequirementTask.assignee_id == user_id,
                    RequirementTask.due_date.is_not(None),
                    RequirementTask.status.notin_(_TASK_CLOSED_STATUSES),
                    RequirementTask.due_date <= today,
                )
            )
        )
        .scalars()
        .all()
    )

    if due_tasks:
        seen = await _existing_sources(
            db, user_id, {_task_due_source(t.id, t.due_date) for t in due_tasks}
        )
        for task in due_tasks:
            source = _task_due_source(task.id, task.due_date)
            if source in seen:
                continue
            overdue = task.due_date < today
            add_notification(
                db,
                owner_id=user_id,
                type="warning",
                title=f"任务{'已逾期' if overdue else '今日到期'}：{task.title}",
                body=f"截止 {task.due_date.isoformat()}，当前状态 {task.status}。到「我的待办」更新进度。",
                source=source,
            )
            created += 1

    # -- 2) 需求完成里程碑（owner 视角）：需求下全部任务 completed（且 >0）
    requirements = (
        (
            await db.execute(
                select(Requirement).where(Requirement.owner_id == user_id)
            )
        )
        .scalars()
        .all()
    )
    if requirements:
        all_tasks = (
            (
                await db.execute(
                    select(RequirementTask).where(
                        RequirementTask.requirement_id.in_([r.id for r in requirements])
                    )
                )
            )
            .scalars()
            .all()
        )
        by_req: dict = {}
        for task in all_tasks:
            by_req.setdefault(task.requirement_id, []).append(task)
        milestones = [
            req
            for req in requirements
            if by_req.get(req.id)
            and all(t.status == "completed" for t in by_req[req.id])
        ]
        if milestones:
            seen = await _existing_sources(
                db, user_id, {_milestone_source(r.id) for r in milestones}
            )
            for req in milestones:
                source = _milestone_source(req.id)
                if source in seen:
                    continue
                add_notification(
                    db,
                    owner_id=user_id,
                    type="success",
                    title=f"里程碑达成：{req.title}",
                    body=(
                        f"需求下 {len(by_req[req.id])} 个任务全部完成，"
                        "可提交 AI 审查推进管道。"
                    ),
                    source=source,
                )
                created += 1

    if created:
        await db.commit()
        logger.info("Reminder scan for user %s created %d notifications", user_id, created)
    return created


async def notify_stage_advanced(
    db: AsyncSession, requirement: Requirement
) -> bool:
    """Notify the owner that a requirement advanced to a new pipeline stage.

    Deduped per (requirement, stage): re-advancing to the same stage stays
    silent. Returns True when a notification was created.
    """
    owner_id = requirement.owner_id
    stage = requirement.pipeline_stage or "requirement"
    if owner_id is None:
        return False
    source = _stage_source(requirement.id, stage)
    seen = await _existing_sources(db, owner_id, {source})
    if seen:
        return False
    add_notification(
        db,
        owner_id=owner_id,
        type="info",
        title=f"管道推进：{requirement.title}",
        body=f"进入「{stage_label(stage)}」阶段，可在需求详情查看进度。",
        source=source,
    )
    await db.commit()
    return True
