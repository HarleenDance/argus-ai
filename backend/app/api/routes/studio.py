"""Quality engineering workspace. Request scope always stays with the caller."""
import asyncio
from uuid import UUID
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
async def read_graph(payload: Folder, scope: ViewScope = Depends(resolve_view_scope), db: AsyncSession = Depends(get_db)):
    files, digest = await snapshot(db, scope.user.id, payload.folder)
    return {"snapshot": digest, **await asyncio.to_thread(graph, files)}


class Changes(Folder):
    diff: str = Field(min_length=1, max_length=200000)
    snapshot: str = Field(min_length=64, max_length=64)


@router.post("/impact")
async def analyze(payload: Changes, scope: ViewScope = Depends(resolve_view_scope), db: AsyncSession = Depends(get_db)):
    files, digest = await snapshot(db, scope.user.id, payload.folder)
    if digest != payload.snapshot:
        raise HTTPException(409, "工作区已变化，请重新构建图谱")
    return await asyncio.to_thread(impact, files, payload.diff)
