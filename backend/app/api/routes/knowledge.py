"""Team knowledge base endpoints (the platform's "gets stronger with use" gear)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import AfterValidator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.session import get_db
from app.models.knowledge import TeamKnowledge
from app.schemas.knowledge import (
    KnowledgeCreateRequest,
    KnowledgeItem,
    KnowledgeListResponse,
    KnowledgeUpdateRequest,
)
from app.schemas.validators import reject_null_bytes
from app.services import knowledge_service, rag_service

router = APIRouter(prefix="/knowledge", tags=["knowledge"])


async def _get_entry_or_404(
    db: AsyncSession,
    entry_id: UUID,
    scope: ViewScope,
) -> TeamKnowledge:
    res = await db.execute(select(TeamKnowledge).where(TeamKnowledge.id == entry_id))
    entry = res.scalar_one_or_none()
    if entry is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge entry not found")
    if not scope.is_admin_view and entry.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this knowledge entry",
        )
    return entry


@router.get("", response_model=KnowledgeListResponse)
async def list_knowledge_entries(
    k_type: str | None = Query(default=None, alias="type"),
    include_disabled: bool = Query(default=False, alias="include_disabled"),
    q: Annotated[str | None, Query(), AfterValidator(reject_null_bytes)] = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> KnowledgeListResponse:
    """List team knowledge entries (standards / lessons / patterns)."""
    rows, total = await knowledge_service.list_knowledge(
        db,
        owner_id=scope.owner_filter_id,
        k_type=k_type if k_type in ("standard", "lesson", "pattern") else None,
        include_disabled=include_disabled,
        limit=limit,
        offset=offset,
    )
    if q and q.strip():
        pattern = q.strip()
        rows = [r for r in rows if pattern in r.title or pattern in (r.content or "")]
        total = len(rows)
    return KnowledgeListResponse(items=[KnowledgeItem.model_validate(r) for r in rows], total=total)


@router.post("", response_model=KnowledgeItem, status_code=status.HTTP_201_CREATED)
async def create_knowledge_entry(
    payload: KnowledgeCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> KnowledgeItem:
    """Create a team knowledge entry manually."""
    entry = await knowledge_service.create_knowledge(
        db,
        owner_id=scope.user.id,
        k_type=payload.k_type,
        title=payload.title,
        content=payload.content,
        source="human",
    )
    if not payload.enabled:
        entry = await knowledge_service.update_knowledge(db, entry=entry, enabled=False)
    return KnowledgeItem.model_validate(entry)


@router.get("/{entry_id}", response_model=KnowledgeItem)
async def get_knowledge_entry(
    entry_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> KnowledgeItem:
    """Return a single knowledge entry."""
    entry = await _get_entry_or_404(db, entry_id, scope)
    return KnowledgeItem.model_validate(entry)


@router.patch("/{entry_id}", response_model=KnowledgeItem)
async def update_knowledge_entry(
    entry_id: UUID,
    payload: KnowledgeUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> KnowledgeItem:
    """Update a knowledge entry (type / title / content / enabled)."""
    entry = await _get_entry_or_404(db, entry_id, scope)
    entry = await knowledge_service.update_knowledge(
        db,
        entry=entry,
        k_type=payload.k_type,
        title=payload.title,
        content=payload.content,
        enabled=payload.enabled,
    )
    return KnowledgeItem.model_validate(entry)


@router.delete("/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_knowledge_entry(
    entry_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a knowledge entry."""
    entry = await _get_entry_or_404(db, entry_id, scope)
    await db.delete(entry)
    await db.commit()
    # Drop the mirrored RAG index row (best-effort).
    await rag_service.delete_record(db, source_type="knowledge", source_id=str(entry_id))
