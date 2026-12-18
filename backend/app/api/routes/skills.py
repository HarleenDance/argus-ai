"""Skill center routes: CRUD, enable switching, feedback, and self-evolution."""

from __future__ import annotations

import logging
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.models.skill import Skill, SkillEvolutionLog
from app.schemas.skill import (
    SkillCreateRequest,
    SkillDeleteResponse,
    SkillEvolutionLogItem,
    SkillEvolutionLogListResponse,
    SkillEvolutionSummary,
    SkillExportItem,
    SkillExportResponse,
    SkillFeedbackRequest,
    SkillImportPayload,
    SkillImportResponse,
    SkillItem,
    SkillListResponse,
    SkillUpdateRequest,
)
from app.services import skill_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/skills", tags=["skills"])


async def _get_skill_or_404(db: AsyncSession, skill_id: UUID, scope: ViewScope) -> Skill:
    skill = (
        await db.execute(select(Skill).where(Skill.id == skill_id))
    ).scalar_one_or_none()
    if skill is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Skill not found")
    if not scope.is_admin_view and skill.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this skill",
        )
    return skill


@router.get("", response_model=SkillListResponse)
async def list_skills(
    category: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SkillListResponse:
    """List the caller's skills with optional category/keyword filters (presets seeded)."""
    await skill_service.ensure_preset_skills(db, scope.user.id)

    filters = []
    if scope.owner_filter_id is not None:
        filters.append(Skill.owner_id == scope.owner_filter_id)
    if category:
        filters.append(Skill.category == category)
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        filters.append(
            or_(
                Skill.name.ilike(pattern),
                Skill.description.ilike(pattern),
                Skill.category.ilike(pattern),
            )
        )

    total = int(
        (await db.execute(select(func.count(Skill.id)).where(*filters))).scalar_one() or 0
    )
    rows = list(
        (
            await db.execute(
                select(Skill).where(*filters).order_by(Skill.created_at.asc())
            )
        )
        .scalars()
        .all()
    )
    return SkillListResponse(items=[SkillItem.model_validate(r) for r in rows], total=total)


@router.post("", response_model=SkillItem, status_code=status.HTTP_201_CREATED)
async def create_skill(
    payload: SkillCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SkillItem:
    """Create a custom skill; name must be unique per user."""
    name = payload.name.strip()
    duplicate = (
        await db.execute(
            select(func.count(Skill.id)).where(Skill.owner_id == scope.user.id, Skill.name == name)
        )
    ).scalar_one()
    if duplicate:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="同名技能已存在",
        )
    skill = Skill(
        owner_id=scope.user.id,
        name=name,
        description=payload.description.strip(),
        category=payload.category,
        prompt=payload.prompt.strip(),
        is_enabled=True,
        source="manual",
    )
    db.add(skill)
    await db.commit()
    await db.refresh(skill)
    return SkillItem.model_validate(skill)


@router.patch("/{skill_id}", response_model=SkillItem)
async def update_skill(
    skill_id: UUID,
    payload: SkillUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SkillItem:
    """Update skill fields and/or toggle its enabled state."""
    skill = await _get_skill_or_404(db, skill_id, scope)
    if payload.name is not None and payload.name.strip() != skill.name:
        duplicate = (
            await db.execute(
                select(func.count(Skill.id)).where(
                    Skill.owner_id == skill.owner_id,
                    Skill.name == payload.name.strip(),
                    Skill.id != skill.id,
                )
            )
        ).scalar_one()
        if duplicate:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="同名技能已存在",
            )
        skill.name = payload.name.strip()
    if payload.description is not None:
        skill.description = payload.description.strip()
    if payload.category is not None:
        skill.category = payload.category
    if payload.prompt is not None:
        if skill.prompt != payload.prompt.strip():
            skill.version = (skill.version or 1) + 1
        skill.prompt = payload.prompt.strip()
    if payload.is_enabled is not None:
        skill.is_enabled = payload.is_enabled
    await db.commit()
    await db.refresh(skill)
    return SkillItem.model_validate(skill)


@router.delete("/{skill_id}", response_model=SkillDeleteResponse)
async def delete_skill(
    skill_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SkillDeleteResponse:
    """Delete a skill (preset skills can be deleted and will not be re-seeded)."""
    skill = await _get_skill_or_404(db, skill_id, scope)
    await db.delete(skill)
    await db.commit()
    return SkillDeleteResponse(deleted=True, id=skill_id)


@router.post("/{skill_id}/feedback", response_model=SkillItem)
async def feedback_skill(
    skill_id: UUID,
    payload: SkillFeedbackRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SkillItem:
    """Record a usefulness vote; feeds the self-evolution engine."""
    skill = await _get_skill_or_404(db, skill_id, scope)
    if payload.useful:
        skill.feedback_useful = (skill.feedback_useful or 0) + 1
    else:
        skill.feedback_not_useful = (skill.feedback_not_useful or 0) + 1
    await db.commit()
    await db.refresh(skill)
    return SkillItem.model_validate(skill)


@router.post("/evolve", response_model=SkillEvolutionSummary)
async def evolve_skills(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SkillEvolutionSummary:
    """Run one self-evolution pass (high-frequency command distillation + pruning)."""
    result = await skill_service.run_evolution(db, scope.user.id)
    return SkillEvolutionSummary(**result)


@router.get("/evolution-logs", response_model=SkillEvolutionLogListResponse)
async def list_evolution_logs(
    limit: int = Query(default=50, ge=1, le=200),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SkillEvolutionLogListResponse:
    """Recent self-evolution actions for the caller (skill name denormalized)."""
    filters = []
    if scope.owner_filter_id is not None:
        filters.append(SkillEvolutionLog.user_id == scope.owner_filter_id)
    total = int(
        (
            await db.execute(
                select(func.count(SkillEvolutionLog.id)).where(*filters)
            )
        ).scalar_one()
        or 0
    )
    rows = list(
        (
            await db.execute(
                select(SkillEvolutionLog, Skill.name)
                .outerjoin(Skill, SkillEvolutionLog.skill_id == Skill.id)
                .where(*filters)
                .order_by(SkillEvolutionLog.created_at.desc())
                .limit(limit)
            )
        ).all()
    )
    items = [
        SkillEvolutionLogItem(
            id=log.id,
            skill_id=log.skill_id,
            skill_name=(name or "")[:128],
            event=log.event,
            reason=log.reason,
            detail=log.detail,
            created_at=log.created_at,
        )
        for log, name in rows
    ]
    return SkillEvolutionLogListResponse(items=items, total=total)


@router.get("/export", response_model=SkillExportResponse)
async def export_skills(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SkillExportResponse:
    """Export the caller's skills as a portable JSON bundle (presets included)."""
    await skill_service.ensure_preset_skills(db, scope.user.id)

    filters = []
    if scope.owner_filter_id is not None:
        filters.append(Skill.owner_id == scope.owner_filter_id)
    rows = list(
        (
            await db.execute(
                select(Skill).where(*filters).order_by(Skill.created_at.asc())
            )
        )
        .scalars()
        .all()
    )
    return SkillExportResponse(
        version=1,
        exported_at=utcnow(),
        total=len(rows),
        skills=[
            SkillExportItem(
                name=row.name,
                description=row.description,
                category=row.category,  # type: ignore[arg-type]
                prompt=row.prompt,
                is_enabled=row.is_enabled,
            )
            for row in rows
        ],
    )


@router.post("/import", response_model=SkillImportResponse, status_code=status.HTTP_201_CREATED)
async def import_skills(
    payload: SkillImportPayload,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SkillImportResponse:
    """Bulk-import skills from an exported bundle; same-name skills are skipped."""
    existing = {
        name
        for (name,) in (
            await db.execute(select(Skill.name).where(Skill.owner_id == scope.user.id))
        ).all()
    }
    imported = 0
    skipped_names: list[str] = []
    for item in payload.skills:
        name = item.name.strip()
        if not name or name in existing:
            if name:
                skipped_names.append(name)
            continue
        db.add(
            Skill(
                owner_id=scope.user.id,
                name=name,
                description=item.description.strip(),
                category=item.category,
                prompt=item.prompt.strip(),
                is_enabled=item.is_enabled,
                source="import",
            )
        )
        existing.add(name)
        imported += 1
    if imported:
        await db.commit()
    return SkillImportResponse(
        imported=imported,
        skipped=len(skipped_names),
        skipped_names=skipped_names,
    )
