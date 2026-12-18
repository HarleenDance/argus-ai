"""Agent platform schemas."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.validators import reject_null_bytes


class AgentItem(BaseModel):
    """A selectable agent in the chat dropdown."""

    key: str
    name: str
    icon: str = "🤖"
    description: str = ""
    system_prompt: str = ""
    tools: list[str] = Field(default_factory=list)
    source: str = "preset"  # preset / custom / market
    profile_id: UUID | None = None
    is_enabled: bool = True


class AgentListResponse(BaseModel):
    items: list[AgentItem]
    total: int


class AgentCreateRequest(BaseModel):
    """Create a custom agent persona."""

    name: str = Field(..., min_length=1, max_length=64)
    description: str = Field(default="", max_length=255)
    icon: str = Field(default="🤖", max_length=8)
    system_prompt: str = Field(..., min_length=1, max_length=8000)
    tools: list[str] = Field(default_factory=list)

    @field_validator("name", "description", "icon", "system_prompt")
    @classmethod
    def _reject_null_bytes_fields(cls, value: str) -> str:
        return reject_null_bytes(value)


class AgentToggleRequest(BaseModel):
    is_enabled: bool


class AgentProfileItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    description: str = ""
    icon: str = "🤖"
    system_prompt: str
    tools: list[str] = Field(default_factory=list)
    source: str = "custom"
    market_slug: str = ""
    is_enabled: bool = True
    created_at: datetime
    updated_at: datetime

    @field_validator("tools", mode="before")
    @classmethod
    def _split_tools_csv(cls, value: object) -> object:
        if isinstance(value, str):
            return [t.strip() for t in value.split(",") if t.strip()]
        return value


class AgentDeleteResponse(BaseModel):
    deleted: bool
    id: UUID
