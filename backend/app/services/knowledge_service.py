"""Team knowledge base service: CRUD, prompt context building, and auto-capture.

This is the "gets stronger with use" gear: enabled entries are injected into
SDD decomposition / TDD generation / code-review prompts, and human review
rejections are automatically captured as lessons.
"""

from __future__ import annotations

import logging
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.models.knowledge import TeamKnowledge
from app.models.review import Review
from app.services import rag_service

logger = logging.getLogger(__name__)

KNOWLEDGE_TYPES = ("standard", "lesson", "pattern")
KNOWLEDGE_SOURCES = ("human", "manual_review", "review_issue", "tdd_failure", "prompt_evolution")

MAX_CONTEXT_ENTRIES = 8
MAX_ENTRY_CHARS = 600


async def list_knowledge(
    db: AsyncSession,
    *,
    owner_id: UUID | None,
    k_type: str | None = None,
    include_disabled: bool = False,
    limit: int = 100,
    offset: int = 0,
) -> tuple[list[TeamKnowledge], int]:
    """List knowledge entries scoped to an owner (or all when admin view)."""
    filters = []
    if owner_id is not None:
        filters.append(TeamKnowledge.owner_id == owner_id)
    if k_type is not None:
        filters.append(TeamKnowledge.k_type == k_type)
    if not include_disabled:
        filters.append(TeamKnowledge.enabled.is_(True))

    total = int(
        (await db.execute(select(func.count(TeamKnowledge.id)).where(*filters))).scalar_one() or 0
    )
    rows = list(
        (
            await db.execute(
                select(TeamKnowledge)
                .where(*filters)
                .order_by(TeamKnowledge.created_at.desc())
                .offset(offset)
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return rows, total


async def create_knowledge(
    db: AsyncSession,
    *,
    owner_id: UUID,
    k_type: str,
    title: str,
    content: str,
    source: str = "human",
    source_ref: dict | None = None,
) -> TeamKnowledge:
    """Create a knowledge entry from human input or an automated capture."""
    entry = TeamKnowledge(
        owner_id=owner_id,
        k_type=k_type if k_type in KNOWLEDGE_TYPES else "lesson",
        title=title.strip()[:255],
        content=content,
        source=source if source in KNOWLEDGE_SOURCES else "human",
        source_ref=source_ref,
        enabled=True,
    )
    db.add(entry)
    await db.commit()
    await db.refresh(entry)
    # Index for RAG retrieval (best-effort; embedding optional).
    await rag_service.index_record(
        db,
        owner_id=owner_id,
        source_type="knowledge",
        source_id=str(entry.id),
        title=entry.title,
        content=entry.content or "",
    )
    return entry


async def update_knowledge(
    db: AsyncSession,
    *,
    entry: TeamKnowledge,
    k_type: str | None = None,
    title: str | None = None,
    content: str | None = None,
    enabled: bool | None = None,
) -> TeamKnowledge:
    """Update mutable fields of a knowledge entry."""
    if k_type is not None and k_type in KNOWLEDGE_TYPES:
        entry.k_type = k_type
    if title is not None:
        entry.title = title.strip()[:255]
    if content is not None:
        entry.content = content
    if enabled is not None:
        entry.enabled = enabled
    entry.updated_at = utcnow()
    await db.commit()
    await db.refresh(entry)
    # Keep the RAG index in sync with content / enabled changes.
    if entry.enabled:
        await rag_service.index_record(
            db,
            owner_id=entry.owner_id,
            source_type="knowledge",
            source_id=str(entry.id),
            title=entry.title,
            content=entry.content or "",
        )
    else:
        await rag_service.set_record_enabled(
            db,
            source_type="knowledge",
            source_id=str(entry.id),
            enabled=False,
        )
    return entry


async def build_knowledge_context(db: AsyncSession, owner_id: UUID | None) -> str:
    """Render the enabled knowledge entries as a prompt context block.

    Returns an empty string when nothing is enabled, so callers can pass the
    value straight into prompt builders without branching.
    """
    filters = [TeamKnowledge.enabled.is_(True)]
    if owner_id is not None:
        filters.append(TeamKnowledge.owner_id == owner_id)
    rows = list(
        (
            await db.execute(
                select(TeamKnowledge)
                .where(*filters)
                .order_by(TeamKnowledge.usage_count.desc(), TeamKnowledge.created_at.desc())
                .limit(MAX_CONTEXT_ENTRIES)
            )
        )
        .scalars()
        .all()
    )
    if not rows:
        return ""

    lines: list[str] = ["[团队知识库 · 历史沉淀（生成时必须遵守/吸取的条目）]"]
    for row in rows:
        label = {"standard": "规范", "lesson": "教训", "pattern": "模式"}.get(row.k_type, row.k_type)
        body = (row.content or "").strip().replace("\n", " ")[:MAX_ENTRY_CHARS]
        lines.append(f"- ({label}) {row.title.strip()[:120]}：{body}")
    return "\n".join(lines)


async def bump_knowledge_usage(db: AsyncSession, owner_id: UUID | None) -> int:
    """Increment usage counters for the entries that were injected this turn."""
    filters = [TeamKnowledge.enabled.is_(True)]
    if owner_id is not None:
        filters.append(TeamKnowledge.owner_id == owner_id)
    rows = list(
        (
            await db.execute(
                select(TeamKnowledge.id)
                .where(*filters)
                .order_by(TeamKnowledge.usage_count.desc(), TeamKnowledge.created_at.desc())
                .limit(MAX_CONTEXT_ENTRIES)
            )
        )
        .scalars()
        .all()
    )
    if not rows:
        return 0
    await db.execute(
        update(TeamKnowledge)
        .where(TeamKnowledge.id.in_(rows))
        .values(usage_count=TeamKnowledge.usage_count + 1, updated_at=utcnow())
    )
    await db.commit()
    return len(rows)


async def capture_from_manual_review(db: AsyncSession, review: Review) -> TeamKnowledge | None:
    """Persist a rejected manual review's comment as a reusable lesson.

    Returns the created entry, or None when the review was approved / carried
    no comment / a lesson with the same source reference already exists.
    """
    if review.manual_review_status != "rejected":
        return None
    comment = (review.manual_review_comment or "").strip()
    if not comment:
        return None
    if review.requirement_id is None and review.id is None:  # pragma: no cover - defensive
        return None

    source_ref = {
        "review_id": str(review.id),
        "requirement_id": str(review.requirement_id) if review.requirement_id else None,
    }
    same_source = list(
        (
            await db.execute(
                select(TeamKnowledge).where(
                    TeamKnowledge.owner_id == review.owner_id,
                    TeamKnowledge.source == "manual_review",
                )
            )
        )
        .scalars()
        .all()
    )
    for row in same_source:
        ref = row.source_ref or {}
        if ref.get("review_id") == str(review.id):
            return None

    title = f"人工驳回教训：{(review.title or '代码审查')[:80]}"
    entry = await create_knowledge(
        db,
        owner_id=review.owner_id,  # type: ignore[arg-type]
        k_type="lesson",
        title=title,
        content=(
            f"人工复核驳回了本次审查（AI 结论：{review.verdict or '-'}）。驳回原因：\n{comment[:4000]}"
        ),
        source="manual_review",
        source_ref=source_ref,
    )
    logger.info("Captured manual-review lesson %s from review %s", entry.id, review.id)
    return entry
