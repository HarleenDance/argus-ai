"""Team knowledge base schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.validators import reject_null_bytes

KnowledgeType = Literal["standard", "lesson", "pattern"]
KnowledgeSource = Literal["human", "manual_review", "review_issue", "tdd_failure"]


class KnowledgeCreateRequest(BaseModel):
    """Payload to create a knowledge entry."""

    k_type: KnowledgeType = "lesson"
    title: str = Field(..., min_length=2, max_length=255)
    content: str = Field(..., min_length=1, max_length=8000)
    enabled: bool = True

    @field_validator("title", "content")
    @classmethod
    def _reject_null_bytes(cls, value: str) -> str:
        return reject_null_bytes(value)


class KnowledgeUpdateRequest(BaseModel):
    """Payload to update a knowledge entry."""

    k_type: KnowledgeType | None = None
    title: str | None = Field(default=None, min_length=2, max_length=255)
    content: str | None = Field(default=None, min_length=1, max_length=8000)
    enabled: bool | None = None

    @field_validator("title", "content")
    @classmethod
    def _reject_null_bytes(cls, value: str | None) -> str | None:
        return reject_null_bytes(value)


class KnowledgeItem(BaseModel):
    """Serialized knowledge entry."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    owner_id: UUID | None = None
    k_type: KnowledgeType
    title: str
    content: str
    source: KnowledgeSource
    source_ref: dict | None = None
    usage_count: int = 0
    enabled: bool = True
    created_at: datetime
    updated_at: datetime


class KnowledgeListResponse(BaseModel):
    items: list[KnowledgeItem]
    total: int
