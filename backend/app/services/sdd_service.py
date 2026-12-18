"""SDD requirement factory: templates, keyword-driven document generation, and conversion."""

from __future__ import annotations

import logging
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.llm.client import llm
from app.llm.fallback import fallback_generate_sdd_document
from app.models.requirement import Requirement
from app.models.sdd import SddDocument, SddTemplate
from app.prompts.sdd_generate import LLMSddDocumentOutput, build_sdd_generate_messages
from app.services import rag_service

logger = logging.getLogger(__name__)


async def list_templates(
    db: AsyncSession,
    *,
    owner_id: UUID | None,
) -> list[SddTemplate]:
    """List templates visible to the caller: built-in system ones + own custom."""
    stmt = (
        select(SddTemplate)
        .where(or_(SddTemplate.owner_id == owner_id, SddTemplate.owner_id.is_(None)))
        .order_by(SddTemplate.is_system.desc(), SddTemplate.created_at.asc())
    )
    rows = (await db.execute(stmt)).scalars().all()
    return list(rows)


async def create_template(
    db: AsyncSession,
    *,
    owner_id: UUID,
    name: str,
    description: str,
    sections: list[dict],
) -> SddTemplate:
    """Create a custom SDD template owned by the caller."""
    template = SddTemplate(
        owner_id=owner_id,
        name=name,
        description=description,
        sections=sections,
        is_system=False,
    )
    db.add(template)
    await db.commit()
    await db.refresh(template)
    return template


async def generate_document(
    db: AsyncSession,
    *,
    owner_id: UUID,
    template: SddTemplate,
    keywords: str,
) -> SddDocument:
    """AI-generate a full SDD document from keywords following the template's sections.

    Falls back to a deterministic skeleton when the LLM is unavailable.
    """
    sections = [dict(s) for s in (template.sections or [])]
    rag_context = await rag_service.build_rag_context(
        db,
        owner_id=owner_id,
        query=keywords,
        limit=4,
    )
    messages = build_sdd_generate_messages(
        keywords=keywords,
        template_name=template.name,
        sections=sections,
        knowledge_context=rag_context,
    )
    generated: LLMSddDocumentOutput
    try:
        llm_res = await llm.chat_structured(
            messages=messages,
            response_model=LLMSddDocumentOutput,
            fallback_fn=lambda: fallback_generate_sdd_document(
                keywords=keywords, sections=sections
            ),
            operation="sdd_generate",
            db=db,
            user_id=owner_id,
        )
        generated = llm_res.data
    except Exception as exc:  # pragma: no cover - double defense-in-depth
        logger.warning("SDD generation failed for keywords %r: %s", keywords[:60], exc)
        generated = fallback_generate_sdd_document(keywords=keywords, sections=sections)

    content = {
        "summary": generated.summary,
        "sections": [s.model_dump() for s in generated.sections],
    }
    document = SddDocument(
        owner_id=owner_id,
        template_id=template.id,
        title=generated.title or keywords[:120],
        keywords=keywords.strip(),
        content=content,
        status="generated",
    )
    db.add(document)
    await db.commit()
    await db.refresh(document)
    return document


def serialize_document_markdown(document: SddDocument) -> str:
    """Serialize an SDD document into requirement description Markdown."""
    content = document.content or {}
    sections = content.get("sections") or []
    lines: list[str] = [f"# {document.title}", ""]
    summary = str(content.get("summary") or "").strip()
    if summary:
        lines += [f"> {summary}", ""]
    for section in sections:
        title = str(section.get("title") or section.get("key") or "").strip()
        body = str(section.get("content") or "").strip()
        if not title:
            continue
        lines += [f"## {title}", ""]
        if body:
            lines += [body, ""]
    return "\n".join(lines).strip()


async def convert_document(
    db: AsyncSession,
    document: SddDocument,
    *,
    user_id: UUID,
    priority: str = "medium",
    language: str = "python",
) -> Requirement:
    """Convert an SDD document into a pipeline requirement (serialized Markdown)."""
    markdown = serialize_document_markdown(document)
    requirement = Requirement(
        title=document.title[:255],
        description=markdown,
        priority=priority,
        language=language,
        owner_id=user_id,
    )
    db.add(requirement)
    await db.flush()
    document.status = "converted"
    document.requirement_id = requirement.id
    document.updated_at = utcnow()
    await db.commit()

    # Index the converted document for future RAG retrieval (best-effort).
    try:
        await rag_service.index_record(
            db,
            owner_id=user_id,
            source_type="sdd_document",
            source_id=str(document.id),
            title=document.title,
            content=markdown[:4000],
        )
    except Exception as exc:  # pragma: no cover - best-effort indexing
        logger.warning("SDD document RAG indexing failed for %s: %s", document.id, exc)
    return requirement
