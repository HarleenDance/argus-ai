"""Quality engineering workspace. Request scope always stays with the caller."""

import asyncio
from uuid import UUID
from datetime import timedelta
from app.db.base import utcnow
from app.models.engineering import DefectMemory as Memory
from app.services.review_context import SECRET
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.session import get_db
from app.services.code_graph import graph, impact
from app.services.review_context import snapshot

router = APIRouter(prefix="/studio", tags=["studio"])


class Folder(BaseModel):
    folder: str = Field(min_length=1, max_length=256)


@router.post("/graph")
async def read_graph(
    payload: Folder, scope: ViewScope = Depends(resolve_view_scope), db: AsyncSession = Depends(get_db)
):
    files, digest = await snapshot(db, scope.user.id, payload.folder)
    return {"snapshot": digest, **await asyncio.to_thread(graph, files)}


class Changes(Folder):
    diff: str = Field(min_length=1, max_length=200000)
    snapshot: str = Field(min_length=64, max_length=64)


@router.post("/impact")
async def analyze(
    payload: Changes, scope: ViewScope = Depends(resolve_view_scope), db: AsyncSession = Depends(get_db)
):
    files, digest = await snapshot(db, scope.user.id, payload.folder)
    if digest != payload.snapshot:
        raise HTTPException(409, "工作区已变化，请重新构建图谱")
    return await asyncio.to_thread(impact, files, payload.diff)


class Defect(BaseModel):
    id: UUID | None = None
    repo: str = Field(min_length=1, max_length=255)
    path: str = Field(min_length=1, max_length=512)
    cause: str = Field(min_length=1, max_length=700)
    remedy: str = Field(min_length=1, max_length=700)
    days: int = Field(ge=1, le=365)
    active: bool = True


def as_defect(m):
    return {k: getattr(m, k) for k in ("id", "repo", "path", "cause", "remedy", "expires", "active")}


@router.get("/memories")
async def list_defects(scope: ViewScope = Depends(resolve_view_scope), db: AsyncSession = Depends(get_db)):
    rows = await db.scalars(
        select(Memory).where(Memory.owner_id == scope.user.id).order_by(Memory.updated.desc())
    )
    return [as_defect(m) for m in rows]


@router.post("/memories")
async def save_defect(
    payload: Defect, scope: ViewScope = Depends(resolve_view_scope), db: AsyncSession = Depends(get_db)
):
    owner = scope.user.id
    item = Memory(owner_id=owner)
    if payload.id:
        item = await db.get(Memory, payload.id)
        if not item or item.owner_id != owner:
            raise HTTPException(404, "未找到记录")
    for key in ("repo", "path", "cause", "remedy"):
        value = getattr(payload, key).strip()
        if not value or "\x00" in value or SECRET.search(value):
            raise HTTPException(422, "请填写完整并移除疑似密钥")
        setattr(item, key, value)
    item.active = payload.active
    item.expires = utcnow() + timedelta(days=payload.days)
    db.add(item)
    await db.commit()
    await db.refresh(item)
    return as_defect(item)


class Matrix(Folder):
    criteria: list[str] = Field(min_length=1, max_length=12)
    snapshot: str | None = None


@router.get("/requirements")
async def criteria_source(scope: ViewScope = Depends(resolve_view_scope), db: AsyncSession = Depends(get_db)):
    from app.models.requirement import RequirementTask as Task, Requirement

    rows = await db.execute(
        select(Requirement.title, Task.title, Task.acceptance_criteria)
        .join(Task, Task.requirement_id == Requirement.id)
        .where(Requirement.owner_id == scope.user.id, Task.owner_id == scope.user.id)
        .limit(300)
    )
    return [dict(title=f"{title} / {task}", criteria=items) for title, task, items in rows if items]


@router.post("/matrix")
async def matrix(
    payload: Matrix, scope: ViewScope = Depends(resolve_view_scope), db: AsyncSession = Depends(get_db)
):
    from app.services.requirements_matrix import candidates, evaluate

    if any(not s.strip() or len(s) > 500 or SECRET.search(s) for s in payload.criteria):
        raise HTTPException(422, "每条条件限 1–500 字，请移除疑似密钥")
    files, digest = await snapshot(db, scope.user.id, payload.folder)
    result = await asyncio.to_thread(candidates, files, payload.criteria)
    if payload.snapshot is not None:
        if digest != payload.snapshot:
            raise HTTPException(409, "快照已变更，请重新预览")
        await evaluate(db, scope.user.id, result)
    return dict(snapshot=digest, **result)
