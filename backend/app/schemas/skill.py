"""Pydantic schemas for the skill center and self-evolution APIs."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

SkillCategory = Literal["chat", "terminal", "universal"]


class SkillCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    description: str = Field(default="", max_length=500)
    category: SkillCategory = "universal"
    prompt: str = Field(min_length=1, max_length=4000)


class SkillUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=500)
    category: SkillCategory | None = None
    prompt: str | None = Field(default=None, min_length=1, max_length=4000)
    is_enabled: bool | None = None


class SkillFeedbackRequest(BaseModel):
    useful: bool


class SkillItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    description: str
    category: SkillCategory
    prompt: str
    is_enabled: bool
    source: str
    usage_count: int
    feedback_useful: int
    feedback_not_useful: int
    version: int
    created_at: datetime
    updated_at: datetime


class SkillListResponse(BaseModel):
    items: list[SkillItem]
    total: int


class SkillEvolutionLogItem(BaseModel):
    id: UUID
    skill_id: UUID | None
    skill_name: str = ""
    event: str
    reason: str
    detail: str
    created_at: datetime


class SkillEvolutionLogListResponse(BaseModel):
    items: list[SkillEvolutionLogItem]
    total: int


class SkillEvolutionSummary(BaseModel):
    created: int = 0
    disabled: int = 0
    scanned_commands: int = 0
    message: str = ""


class SkillDeleteResponse(BaseModel):
    deleted: bool
    id: UUID


class SkillImportItem(BaseModel):
    """One skill entry inside an import bundle."""

    name: str = Field(min_length=1, max_length=128)
    description: str = Field(default="", max_length=500)
    category: SkillCategory = "universal"
    prompt: str = Field(min_length=1, max_length=4000)
    is_enabled: bool = True


class SkillImportPayload(BaseModel):
    """A portable skill bundle produced by the export endpoint."""

    skills: list[SkillImportItem] = Field(..., min_length=1, max_length=100)


class SkillImportResponse(BaseModel):
    imported: int
    skipped: int
    skipped_names: list[str]


class SkillExportItem(BaseModel):
    name: str
    description: str
    category: SkillCategory
    prompt: str
    is_enabled: bool


class SkillExportResponse(BaseModel):
    version: int = 1
    exported_at: datetime
    total: int
    skills: list[SkillExportItem]
