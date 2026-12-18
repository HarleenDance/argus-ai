"""Task-scoped handoffs. Assignment grants no access to sibling tasks or raw reports."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, defer

from app.api.deps import get_current_user
from app.db.session import get_db
from app.models import HandoffEvent, Requirement, RequirementTask, User
from app.schemas.validators import reject_null_bytes
from app.services.notification_service import add_notification
from app.services import team_ci

router = APIRouter(prefix="/handoffs", tags=["handoffs"])
Action = Literal["submit", "blocked", "accept", "return"]
State = Literal["pending", "submit", "blocked", "accept", "return", "stale", "self"]
LABELS = {"submit": "待验收", "blocked": "遇到阻塞", "accept": "已验收", "return": "需修改"}


class HandoffWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    action: Action
    version: str = Field(min_length=1, max_length=32)
    sequence: int = Field(ge=0)
    note: str = Field(min_length=1, max_length=1600)
    reference: str = Field(default="", max_length=500)
    checked: list[int] = Field(default_factory=list)

    @field_validator("note", "reference")
    @classmethod
    def validate_text(cls, value: str) -> str:
        return reject_null_bytes(value)


class EventItem(BaseModel):
    sequence: int
    actor: str
    action: Action
    note: str
    reference: str
    criteria: list[str]
    test_mode: str | None
    test_status: str
    created_at: datetime
    current: bool


class HandoffItem(BaseModel):
    id: UUID
    title: str
    requirement_id: UUID
    requirement_title: str
    owner: str
    assignee: str
    role: Literal["owner", "assignee", "self"]
    status: State
    due_date: date | None
    updated_at: datetime
    test_mode: str | None
    test_status: str
    coverage: float | None


class HandoffList(BaseModel):
    items: list[HandoffItem]
    counts: dict[str, int]
    total: int


class HandoffDetail(HandoffItem):
    ci: dict | None = None
    version: str
    sequence: int
    description: str
    criteria: list[str]
    events: list[EventItem]


def _participants(user: User):
    t = RequirementTask
    return and_(t.owner_id.is_not(None), t.assignee_id.is_not(None),
                or_(t.owner_id == user.id, t.assignee_id == user.id))


def _query(user: User):
    t, e = RequirementTask, HandoffEvent
    owner, assignee = aliased(User), aliased(User)
    latest = (select(func.max(e.id)).where(e.task_id == t.id, e.assignment_round == t.assignment_round)
              .correlate(t).scalar_subquery())
    state = case((t.owner_id == t.assignee_id, "self"), (e.id.is_(None), "pending"),
                 (e.evidence_version != t.evidence_version, "stale"), else_=e.action)
    stmt = (
        select(t, Requirement.title, owner.username, assignee.username, state, e.sequence, e.created_at)
        .join(Requirement, Requirement.id == t.requirement_id)
        .join(owner, owner.id == t.owner_id)
        .join(assignee, assignee.id == t.assignee_id)
        .outerjoin(e, e.id == latest)
        .where(_participants(user))
        .options(defer(t.test_code), defer(t.implementation_code), defer(t.last_test_output))
    )
    return stmt, state


def _item(row, user: User) -> HandoffItem:
    task, parent, owner, assignee, state, _, last_event = row
    return HandoffItem(
        id=task.id, title=task.title, requirement_id=task.requirement_id, requirement_title=parent,
        owner=owner, assignee=assignee,
        role="self" if task.owner_id == task.assignee_id else "owner" if task.owner_id == user.id else "assignee",
        status=state, due_date=task.due_date, updated_at=max(task.updated_at, last_event or task.updated_at),
        test_mode=task.last_test_mode, test_status=task.last_test_status, coverage=task.last_coverage_percent,
    )


@router.get("", response_model=HandoffList)
async def board(
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
    role: Literal["all", "owner", "assignee"] = "all",
    state: State | None = None, q: str = Query("", max_length=120),
    offset: int = Query(0, ge=0), limit: int = Query(30, ge=1, le=100),
):
    t = RequirementTask
    stmt, current = _query(user)
    if role != "all":
        stmt = stmt.where((t.owner_id if role == "owner" else t.assignee_id) == user.id)
    if q.strip():
        if "\x00" in q:
            raise HTTPException(422, "搜索条件不能包含空字符")
        term = q.strip()
        stmt = stmt.where(or_(t.title.icontains(term, autoescape=True),
                              Requirement.title.icontains(term, autoescape=True)))
    grouped = stmt.with_only_columns(current.label("current_state"), func.count(),
                                     maintain_column_froms=True).group_by("current_state")
    counts = dict((await db.execute(grouped)).all())
    if state:
        stmt = stmt.where(current == state)
    recent = case((HandoffEvent.created_at > t.updated_at, HandoffEvent.created_at), else_=t.updated_at)
    rows = (await db.execute(stmt.order_by(recent.desc(), t.id).offset(offset).limit(limit))).all()
    return HandoffList(items=[_item(row, user) for row in rows], counts=counts,
                       total=counts.get(state, 0) if state else sum(counts.values()))


async def _row(db, user, task_id, lock=False):
    stmt, _ = _query(user)
    stmt = stmt.where(RequirementTask.id == task_id)
    if lock:
        stmt = stmt.with_for_update(of=RequirementTask)
    row = (await db.execute(stmt)).one_or_none()
    if row is None:
        raise HTTPException(404, "没有可访问的交接任务，请确认当前分配。")
    return row


async def _detail(db, row, user):
    task = row[0]
    events = (await db.execute(
        select(HandoffEvent, User.username).outerjoin(User, User.id == HandoffEvent.actor_id)
        .where(HandoffEvent.task_id == task.id, HandoffEvent.assignment_round == task.assignment_round)
        .order_by(HandoffEvent.sequence.desc())
    )).all()
    return HandoffDetail(
        ci=await team_ci.evidence(db, task.requirement_id),
        **_item(row, user).model_dump(), version=task.evidence_version, sequence=row[5] or 0,
        description=task.description, criteria=task.acceptance_criteria,
        events=[EventItem(sequence=e.sequence, actor=name or "已注销", action=e.action, note=e.note,
                          reference=e.reference, criteria=e.criteria, test_mode=e.test_mode,
                          test_status=e.test_status, created_at=e.created_at,
                          current=e.evidence_version == task.evidence_version) for e, name in events],
    )


@router.get("/{task_id}", response_model=HandoffDetail)
async def detail(task_id: UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    return await _detail(db, await _row(db, user, task_id), user)


@router.post("/{task_id}/events", response_model=HandoffDetail, status_code=201)
async def record(task_id: UUID, body: HandoffWrite, user: User = Depends(get_current_user),
                 db: AsyncSession = Depends(get_db)):
    row = await _row(db, user, task_id, lock=True)
    task, _, _, _, state, sequence, _ = row
    if task.owner_id == task.assignee_id:
        raise HTTPException(409, "自领任务请在我的待办处理，双人验收需分配给其他成员。")
    deciding = body.action in ("accept", "return")
    if user.id != (task.owner_id if deciding else task.assignee_id):
        raise HTTPException(403, "当前角色不能执行此操作。")
    if body.version != task.evidence_version or body.sequence != (sequence or 0):
        raise HTTPException(409, "任务或交接记录有更新，请刷新后重新核对。")
    if deciding and state != "submit":
        raise HTTPException(409, "仅可复核当前版本待验收的提交。")
    if not deciding and state in ("submit", "accept"):
        raise HTTPException(409, "当前版本已经提交或通过验收。")
    if task.last_test_mode == "blocked" and body.action in ("submit", "accept"):
        raise HTTPException(409, "本次测试尚无有效结果，请先完成执行。")
    ci = await team_ci.evidence(db, task.requirement_id, verify=body.action in ("submit", "accept"))
    if ci and body.action in ("submit", "accept") and ci["state"] != "success":
        raise HTTPException(409, ci.get("reason") or "该需求已绑定 CI，请等待指定工作流成功后再提交或验收。")
    if body.action == "submit":
        if task.last_test_status == "failed":
            raise HTTPException(409, "最近一次校验失败，请先修复或报告阻塞。")
        if (not ci and not body.reference) or sorted(body.checked) != list(range(len(task.acceptance_criteria))):
            raise HTTPException(422, "请逐项核对验收标准并填写可追溯的凭证。")
    elif body.reference or body.checked:
        raise HTTPException(422, "仅提交验收时可附加凭证和确认项。")
    db.add(HandoffEvent(
        task_id=task.id, actor_id=user.id, assignment_round=task.assignment_round,
        sequence=body.sequence + 1, evidence_version=task.evidence_version, action=body.action,
        note=body.note, reference=" · ".join(filter(None, [
            ci["stamp"] if ci and body.action in ("submit", "accept") else "", body.reference,
        ])),
        criteria=task.acceptance_criteria if body.action == "submit" else [],
        test_mode=task.last_test_mode, test_status=task.last_test_status,
    ))
    add_notification(db, owner_id=task.assignee_id if deciding else task.owner_id,
                     type="success" if body.action == "accept" else "warning" if body.action != "submit" else "info",
                     source="handoff", title=f"{LABELS[body.action]} · {task.title}",
                     body=f"{user.username} 更新了任务，请在「交付验收」查看。")
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "此任务已有更新，请刷新后重试。") from exc
    result = await _detail(db, await _row(db, user, task_id), user)
    await db.commit()
    return result
