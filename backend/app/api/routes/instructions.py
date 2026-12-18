"""v0.26.0 custom instruction library routes (Trae parity)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.models.instruction import Instruction
from app.schemas.instruction import (
    InstructionCreateRequest,
    InstructionItem,
    InstructionListResponse,
    InstructionUpdateRequest,
    InstructionUseResponse,
)

router = APIRouter(prefix="/instructions", tags=["instructions"])


def _to_item(row: Instruction) -> InstructionItem:
    return InstructionItem(
        id=str(row.id),
        name=row.name,
        description=row.description or "",
        content=row.content or "",
        usage_count=row.usage_count or 0,
        created_at=(row.created_at or utcnow()).isoformat(),
        updated_at=(row.updated_at or utcnow()).isoformat(),
    )


async def _get_owned_or_404(
    db: AsyncSession,
    instruction_id: UUID,
    scope: ViewScope,
) -> Instruction:
    row = (
        await db.execute(
            select(Instruction).where(
                Instruction.id == instruction_id,
                Instruction.owner_id == scope.user.id,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Instruction not found")
    return row


@router.get("", response_model=InstructionListResponse)
async def list_instructions(
    limit: int = Query(default=100, ge=1, le=200),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> InstructionListResponse:
    """List the owner's saved instructions, most recently used / created first."""
    rows = (
        (
            await db.execute(
                select(Instruction)
                .where(Instruction.owner_id == scope.user.id)
                .order_by(Instruction.updated_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return InstructionListResponse(
        items=[_to_item(r) for r in rows],
        total=len(rows),
    )


@router.post("", response_model=InstructionItem, status_code=status.HTTP_201_CREATED)
async def create_instruction(
    payload: InstructionCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> InstructionItem:
    """Save a new reusable instruction (name must be unique per user)."""
    dup = (
        await db.execute(
            select(Instruction.id).where(
                Instruction.owner_id == scope.user.id,
                Instruction.name == payload.name,
            )
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An instruction with this name already exists (update it instead)",
        )
    row = Instruction(
        owner_id=scope.user.id,
        name=payload.name,
        description=payload.description or "",
        content=payload.content,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _to_item(row)


@router.put("/{instruction_id}", response_model=InstructionItem)
async def update_instruction(
    instruction_id: UUID,
    payload: InstructionUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> InstructionItem:
    """Update name / description / content of an owned instruction."""
    row = await _get_owned_or_404(db, instruction_id, scope)
    if payload.name is not None and payload.name != row.name:
        dup = (
            await db.execute(
                select(Instruction.id).where(
                    Instruction.owner_id == scope.user.id,
                    Instruction.name == payload.name,
                )
            )
        ).scalar_one_or_none()
        if dup is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="An instruction with this name already exists (update it instead)",
            )
        row.name = payload.name
    if payload.description is not None:
        row.description = payload.description
    if payload.content is not None:
        row.content = payload.content
    row.updated_at = utcnow()
    await db.commit()
    await db.refresh(row)
    return _to_item(row)


@router.post("/{instruction_id}/use", response_model=InstructionUseResponse)
async def use_instruction(
    instruction_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> InstructionUseResponse:
    """Record one use (fired when the frontend inserts it into a chat input)."""
    row = await _get_owned_or_404(db, instruction_id, scope)
    row.usage_count = (row.usage_count or 0) + 1
    await db.commit()
    await db.refresh(row)
    return InstructionUseResponse(usage_count=row.usage_count)


@router.delete("/{instruction_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_instruction(
    instruction_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Remove an owned instruction from the library."""
    row = await _get_owned_or_404(db, instruction_id, scope)
    await db.delete(row)
    await db.commit()
