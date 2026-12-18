"""Read-only team projections with explicit column lists and deterministic stand-up signals."""

import json
from collections import Counter
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.llm.client import llm
from app.models import (
    HandoffEvent, ProjectRequirement, Requirement, RequirementTask, Review, ReviewIssue, User,
)
from app.services.pipeline_service import stage_label

# Order is also the triage order for the local meeting agenda.
ACTIONS = {
    "高危问题未关闭": "审查人确认修复范围并安排复查",
    "审查需修改": "开发处理审查意见后重新送审",
    "测试失败": "开发复现失败并补回归用例",
    "运行未完成": "检查执行节点和任务状态，等待结果或重试",
    "交接阻塞": "需求负责人协调依赖并明确恢复时间",
    "已退回": "开发按退回意见修改并重提",
    "需复验": "开发更新证据并重新提交验收",
    "已逾期": "负责人确认剩余工作并调整排期",
    "待验收": "需求负责人核对验收项和提交证据",
    "缺少实测": "测试补充沙盒实测或核对外部 CI 结果",
    "待拆解": "产品补齐边界并拆解任务",
    "未分配": "需求负责人指定执行人",
    "未测试": "开发补齐实现并运行测试",
    "待提交": "执行人提交验收证据",
    "审查失败": "负责人排查审查失败原因并重试",
    "降级审查": "审查人检查降级结果并安排人工复核",
    "待送审": "需求负责人发起代码审查",
    "待人工复核": "审查人核对最新结果并给出结论",
}


async def project_snapshot(db: AsyncSession, project_id: UUID, user_id: UUID, members: dict[UUID, str]):
    """Only live, intentionally shared requirements. Never load private code, logs or notes."""
    link, r = ProjectRequirement, Requirement
    roots = (await db.execute(
        select(r.id, r.title, r.description, r.priority, r.pipeline_stage, r.owner_id, User.username)
        .join(link, (link.requirement_id == r.id) & (link.shared_by == r.owner_id))
        .join(User, User.id == r.owner_id)
        .where(link.project_id == project_id)
        .order_by(link.created_at.desc(), r.id)
    )).all()
    items = {
        row.id: dict(id=row.id, title=row.title, description=row.description, priority=row.priority,
                     stage=stage_label(row.pipeline_stage), owner=row.username, own=row.owner_id == user_id,
                     tasks=[], review=None, signals=[])
        for row in roots
    }
    t, e = RequirementTask, HandoffEvent
    latest = (select(func.max(e.id)).where(e.task_id == t.id, e.assignment_round == t.assignment_round)
              .correlate(t).scalar_subquery())
    tasks = (await db.execute(
        select(t.requirement_id, t.id, t.title, t.status, t.assignee_id, t.owner_id, t.due_date,
               t.last_test_mode, t.last_test_status, t.acceptance_criteria, t.evidence_version,
               e.evidence_version.label("submitted_version"), e.action)
        .join(link, (link.requirement_id == t.requirement_id) & (link.shared_by == t.owner_id))
        .outerjoin(e, e.id == latest).where(link.project_id == project_id)
        .order_by(t.order_index, t.id)
    )).all()
    today = utcnow().date()
    counts = Counter()
    measured = accepted = paired = 0
    for task in tasks:
        if task.requirement_id not in items:
            continue
        signals = []
        state = "self"
        if not task.assignee_id:
            state = "unassigned"
            if task.status != "completed":
                signals.append("未分配")
        elif task.assignee_id != task.owner_id:
            paired += 1
            state = task.action or "pending"
            if task.action and task.submitted_version != task.evidence_version:
                state = "stale"
            if state == "accept":
                accepted += 1
            elif state == "pending":
                if task.status == "completed":
                    signals.append("待提交")
            else:
                signals.append({"return": "已退回", "blocked": "交接阻塞",
                                "submit": "待验收", "stale": "需复验"}[state])
        if task.due_date and task.due_date < today and (
            task.status != "completed" or state not in ("self", "accept", "unassigned")
        ):
            signals.append("已逾期")
        if task.last_test_mode == "blocked":
            signals.append("运行未完成")
        elif task.last_test_status == "failed":
            signals.append("测试失败")
        elif task.last_test_status != "passed":
            signals.append("未测试")
        elif task.last_test_mode != "sandbox":
            signals.append("缺少实测")
        else:
            measured += 1
        counts.update(signals)
        items[task.requirement_id]["tasks"].append(dict(
            id=task.id, title=task.title, criteria=task.acceptance_criteria, due=task.due_date,
            assignee=members.get(task.assignee_id, "项目外成员") if task.assignee_id else None,
            handoff=state, participant=bool(task.assignee_id and user_id in (task.owner_id, task.assignee_id)),
            mode=task.last_test_mode, test=task.last_test_status, completed=task.status == "completed",
            signals=signals,
        ))

    v, issue = Review, ReviewIssue
    ranked = (
        select(v.id, v.requirement_id, v.status, v.verdict, v.manual_review_status, v.is_fallback,
               func.row_number().over(partition_by=v.requirement_id,
                                      order_by=(v.created_at.desc(), v.id.desc())).label("rank"))
        .join(link, (link.requirement_id == v.requirement_id) & (link.shared_by == v.owner_id))
        .where(link.project_id == project_id).subquery()
    )
    opened = (select(func.count(issue.id)).where(
        issue.review_id == ranked.c.id, issue.status == "open", issue.severity.in_(("high", "critical")),
    ).correlate(ranked).scalar_subquery())
    for review in await db.execute(select(ranked, opened.label("high")).where(ranked.c.rank == 1)):
        if review.requirement_id in items:
            items[review.requirement_id]["review"] = dict(
                status=review.status, verdict=review.verdict, manual=review.manual_review_status,
                fallback=review.is_fallback, high=review.high,
            )
    for item in items.values():
        signals, review = item["signals"], item["review"]
        if not item["tasks"]:
            signals.append("待拆解")
        if review:
            if review["high"]:
                signals.append("高危问题未关闭")
            if review["status"] == "failed":
                signals.append("审查失败")
            if review["fallback"]:
                signals.append("降级审查")
            if review["verdict"] == "request_changes" or review["manual"] == "rejected":
                signals.append("审查需修改")
            elif review["status"] == "completed" and review["manual"] != "approved":
                signals.append("待人工复核")
        elif item["tasks"] and all(task["completed"] for task in item["tasks"]):
            signals.append("待送审")
        counts.update(signals)
        combined = set(signals).union(*(task["signals"] for task in item["tasks"]))
        item["labels"] = [key for key in ACTIONS if key in combined]
    stats = dict(requirements=len(items), tasks=sum(len(i["tasks"]) for i in items.values()),
                 measured=measured, paired=paired, accepted=accepted)
    agenda = [dict(label=k, count=counts[k], action=action) for k, action in ACTIONS.items() if counts[k]]
    return dict(items=list(items.values()), stats=stats, agenda=agenda, as_of=utcnow())


class Advice(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    suggestions: list[str] = Field(min_length=1, max_length=3)


async def meeting_advice(db: AsyncSession, user_id: UUID, snapshot: dict) -> dict:
    # Only pre-defined counter names and numbers may cross the model boundary.
    metrics = {**snapshot["stats"], **{a["label"]: a["count"] for a in snapshot["agenda"]}}
    local = [a["action"] for a in snapshot["agenda"][:3]] or ["核对版本、外部 CI 和发布门禁，再决定下一步"]
    if not metrics["requirements"]:
        return dict(suggestions=["请先共享一条需求，明确验收条件。"], fallback=True)
    result = await llm.chat_structured(
        messages=[
            {"role": "system", "content": (
                '为研发团队安排晨会议程，仅返回 JSON {"suggestions":["建议"]}，至多三条简短中文建议。'
                '按紧急性排序，分别说明角色、应追问的问题及需要的证据。'
                'requirements 是需求数，tasks 是任务数，measured 是沙盒通过数，paired 是双人任务数，'
                'accepted 是验收数。各类提醒可能重叠。不得虚构人名、数字、项目背景或给出发布批准。'
            )},
            {"role": "user", "content": json.dumps(metrics, ensure_ascii=False)},
        ],
        operation="project_brief", db=db, user_id=user_id, response_model=Advice,
        fallback_fn=lambda: Advice(suggestions=local), fallback_on_error=True,
    )
    valid = all(0 < len(s.strip()) <= 240 for s in result.data.suggestions)
    return dict(suggestions=result.data.suggestions if valid else local, fallback=result.is_fallback or not valid)
