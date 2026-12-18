"""SDD requirement factory endpoints: template library + keyword-driven document generation."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.deps import ViewScope, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.models.sdd import SddDocument, SddTemplate
from app.schemas.sdd import (
    SddDocumentConvertRequest,
    SddDocumentConvertResponse,
    SddDocumentGenerateRequest,
    SddDocumentItem,
    SddDocumentListResponse,
    SddDocumentSection,
    SddDocumentUpdateRequest,
    SddTemplateCreateRequest,
    SddTemplateItem,
    SddTemplateListResponse,
    SddTemplateSection,
    SddTemplateUpdateRequest,
)
from app.services import sdd_service

router = APIRouter(prefix="/sdd", tags=["sdd"])


def _template_to_item(template: SddTemplate) -> SddTemplateItem:
    return SddTemplateItem(
        id=template.id,
        name=template.name,
        description=template.description,
        sections=[SddTemplateSection.model_validate(s) for s in (template.sections or [])],
        is_system=template.is_system,
        created_at=template.created_at.isoformat(),
        updated_at=template.updated_at.isoformat(),
    )


def _document_to_item(document: SddDocument) -> SddDocumentItem:
    content = document.content or {}
    return SddDocumentItem(
        id=document.id,
        title=document.title,
        keywords=document.keywords,
        summary=str(content.get("summary") or ""),
        sections=[
            SddDocumentSection.model_validate(s) for s in (content.get("sections") or [])
        ],
        status=document.status,
        template_id=document.template_id,
        template_name=(document.template.name if document.template else None),
        requirement_id=document.requirement_id,
        created_at=document.created_at.isoformat(),
        updated_at=document.updated_at.isoformat(),
    )


async def _get_template_or_404(
    db: AsyncSession,
    template_id: UUID,
    scope: ViewScope,
) -> SddTemplate:
    template = (
        await db.execute(select(SddTemplate).where(SddTemplate.id == template_id))
    ).scalar_one_or_none()
    if template is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SDD template not found")
    if not scope.is_admin_view and template.owner_id not in (None, scope.user.id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this SDD template",
        )
    return template


async def _get_document_or_404(
    db: AsyncSession,
    document_id: UUID,
    scope: ViewScope,
) -> SddDocument:
    document = (
        await db.execute(
            select(SddDocument)
            .where(SddDocument.id == document_id)
            .options(selectinload(SddDocument.template))
        )
    ).scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SDD document not found")
    if not scope.is_admin_view and document.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this SDD document",
        )
    return document


# ---------------------------------------------------------------------------
# Template library
# ---------------------------------------------------------------------------


@router.get("/templates", response_model=SddTemplateListResponse)
async def list_sdd_templates(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SddTemplateListResponse:
    """List SDD templates: built-in system templates + the caller's custom ones."""
    if scope.is_admin_view:
        stmt = select(SddTemplate).order_by(
            SddTemplate.is_system.desc(), SddTemplate.created_at.asc()
        )
        rows = (await db.execute(stmt)).scalars().all()
    else:
        rows = await sdd_service.list_templates(db, owner_id=scope.user.id)
    items = [_template_to_item(t) for t in rows]
    return SddTemplateListResponse(items=items, total=len(items))


@router.post(
    "/templates",
    response_model=SddTemplateItem,
    status_code=status.HTTP_201_CREATED,
)
async def create_sdd_template(
    payload: SddTemplateCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SddTemplateItem:
    """Create a custom SDD template."""
    template = await sdd_service.create_template(
        db,
        owner_id=scope.user.id,
        name=payload.name.strip(),
        description=payload.description.strip(),
        sections=[s.model_dump() for s in payload.sections],
    )
    return _template_to_item(template)


@router.get("/templates/{template_id}", response_model=SddTemplateItem)
async def get_sdd_template(
    template_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SddTemplateItem:
    """Return a single SDD template."""
    template = await _get_template_or_404(db, template_id, scope)
    return _template_to_item(template)


@router.patch("/templates/{template_id}", response_model=SddTemplateItem)
async def update_sdd_template(
    template_id: UUID,
    payload: SddTemplateUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SddTemplateItem:
    """Update a custom SDD template (built-in templates are read-only)."""
    template = await _get_template_or_404(db, template_id, scope)
    if template.is_system and not scope.is_admin_view:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Built-in SDD templates cannot be edited; create a custom template instead",
        )
    if payload.name is not None:
        template.name = payload.name.strip()
    if payload.description is not None:
        template.description = payload.description.strip()
    if payload.sections is not None:
        template.sections = [s.model_dump() for s in payload.sections]
    template.updated_at = utcnow()
    await db.commit()
    await db.refresh(template)
    return _template_to_item(template)


@router.delete("/templates/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_sdd_template(
    template_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a custom SDD template (built-in templates are protected)."""
    template = await _get_template_or_404(db, template_id, scope)
    if template.is_system:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Built-in SDD templates cannot be deleted",
        )
    await db.delete(template)
    await db.commit()


# ---------------------------------------------------------------------------
# Keyword-driven SDD documents
# ---------------------------------------------------------------------------


@router.get("/documents", response_model=SddDocumentListResponse)
async def list_sdd_documents(
    status_filter: str | None = Query(default=None, alias="status"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SddDocumentListResponse:
    """List the caller's SDD documents."""
    stmt = select(SddDocument).options(selectinload(SddDocument.template))
    if scope.is_admin_view:
        pass
    else:
        stmt = stmt.where(or_(SddDocument.owner_id == scope.user.id, SddDocument.owner_id.is_(None)))
    if status_filter in ("draft", "generated", "converted"):
        stmt = stmt.where(SddDocument.status == status_filter)
    stmt = stmt.order_by(SddDocument.created_at.desc()).limit(limit).offset(offset)
    rows = (await db.execute(stmt)).scalars().all()
    items = [_document_to_item(d) for d in rows]
    return SddDocumentListResponse(items=items, total=len(items))


@router.post("/documents/generate", response_model=SddDocumentItem, status_code=status.HTTP_201_CREATED)
async def generate_sdd_document(
    payload: SddDocumentGenerateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SddDocumentItem:
    """Generate a complete SDD document from keywords using the chosen template."""
    template = await _get_template_or_404(db, payload.template_id, scope)
    document = await sdd_service.generate_document(
        db,
        owner_id=scope.user.id,
        template=template,
        keywords=payload.keywords.strip(),
    )
    document.template = template
    return _document_to_item(document)


@router.get("/documents/{document_id}", response_model=SddDocumentItem)
async def get_sdd_document(
    document_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SddDocumentItem:
    """Return a single SDD document."""
    document = await _get_document_or_404(db, document_id, scope)
    return _document_to_item(document)


@router.patch("/documents/{document_id}", response_model=SddDocumentItem)
async def update_sdd_document(
    document_id: UUID,
    payload: SddDocumentUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SddDocumentItem:
    """Edit an SDD document's title or section contents."""
    document = await _get_document_or_404(db, document_id, scope)
    if document.status == "converted":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="文档已转换为需求，如需修改请编辑对应需求",
        )
    if payload.title is not None:
        document.title = payload.title.strip()[:255]
    if payload.sections is not None:
        content = dict(document.content or {})
        content["sections"] = [s.model_dump() for s in payload.sections]
        document.content = content
        if document.status == "draft":
            document.status = "generated"
    document.updated_at = utcnow()
    await db.commit()
    return _document_to_item(document)


@router.post(
    "/documents/{document_id}/convert",
    response_model=SddDocumentConvertResponse,
    status_code=status.HTTP_201_CREATED,
)
async def convert_sdd_document(
    document_id: UUID,
    payload: SddDocumentConvertRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> SddDocumentConvertResponse:
    """Convert an SDD document into a requirement and enter the SDD pipeline."""
    document = await _get_document_or_404(db, document_id, scope)
    if document.status == "converted" and document.requirement_id is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="文档已转换为需求，不能重复转换",
        )
    requirement = await sdd_service.convert_document(
        db,
        document,
        user_id=scope.user.id,
        priority=payload.priority,
        language=payload.language,
    )
    return SddDocumentConvertResponse(
        document_id=document.id,
        requirement_id=requirement.id,
        title=requirement.title,
        status=document.status,
    )
