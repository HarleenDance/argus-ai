"""Prompt self-evolution insight schemas (v0.25.0)."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, Field


class PromptInsightItem(BaseModel):
    """One prompt improvement suggestion with its failure telemetry summary."""

    id: UUID
    status: str
    suggestion_text: str
    model_used: str
    is_fallback: bool
    failure_digest: dict[str, Any] | None = None
    adopted_knowledge_id: UUID | None = None
    created_at: datetime


class PromptInsightListResponse(BaseModel):
    items: list[PromptInsightItem]
    total: int


class PromptInsightGenerateRequest(BaseModel):
    days: int = Field(default=14, ge=1, le=90)


class PromptInsightAdoptResponse(BaseModel):
    """Adoption result: the insight plus the created knowledge entry id."""

    insight: PromptInsightItem
    knowledge_id: UUID
    knowledge_title: str
