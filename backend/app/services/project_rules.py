"""v0.26.0 project rules (AGENTS.md, Cursor parity).

The owner's root-level ``AGENTS.md`` workspace file acts as the project
rulebook: its content is automatically injected into every code-generation
surface (chat, SDD decomposition, TDD test/impl generation, Tab inline
completion) so all generated content follows the same team conventions.
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.workspace import WorkspaceFile

PROJECT_RULES_FILENAME = "AGENTS.md"
# 注入上限：防止超长规则文件撑爆 prompt（管理面板可写全文，注入时截断）
PROJECT_RULES_MAX_CHARS = 4000


@dataclass(frozen=True)
class ProjectRules:
    """Resolved root AGENTS.md rulebook (already stripped + truncated)."""

    file_id: str
    content: str


async def get_project_rules(db: AsyncSession, *, owner_id) -> ProjectRules | None:
    """Return the owner's root AGENTS.md rulebook, or None when absent/blank.

    Best-effort: any lookup error degrades to "no rules" instead of failing
    the calling generation flow.
    """
    if owner_id is None:
        return None
    try:
        stmt = select(WorkspaceFile).where(
            WorkspaceFile.owner_id == owner_id,
            WorkspaceFile.path == "",
            WorkspaceFile.filename == PROJECT_RULES_FILENAME,
        )
        row = (await db.execute(stmt)).scalar_one_or_none()
    except Exception:  # pragma: no cover - defense-in-depth
        return None
    if row is None:
        return None
    content = (row.content or "").strip()
    if not content:
        return None
    return ProjectRules(file_id=str(row.id), content=content[:PROJECT_RULES_MAX_CHARS])
