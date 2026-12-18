"""Pydantic schemas for the plugin marketplace APIs."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.agent import AgentItem
from app.schemas.skill import SkillItem

MarketSort = Literal["popular", "newest", "name"]


class MarketCategoryItem(BaseModel):
    key: str
    label: str


class MarketSkillSpec(BaseModel):
    """A skill prompt bundled inside a catalog plugin, shown before install."""

    name: str
    description: str
    category: str
    prompt: str


class MarketAgentSpec(BaseModel):
    """An agent persona bundled inside a type=agent plugin, shown before install."""

    system_prompt: str
    tools: list[str] = Field(default_factory=list)


class MarketPluginItem(BaseModel):
    slug: str
    name: str
    description: str
    category: str
    category_label: str
    author: str
    version: str
    icon: str
    tags: list[str]
    featured: bool
    install_count: int
    skill_count: int
    type: str = "skill"  # skill / agent
    installed: bool = False
    enabled: bool | None = None
    installed_version: str | None = None
    update_available: bool = False
    agent_id: UUID | None = None


class MarketPluginDetail(MarketPluginItem):
    skills: list[MarketSkillSpec]
    agent: MarketAgentSpec | None = None


class MarketListResponse(BaseModel):
    items: list[MarketPluginItem]
    total: int
    categories: list[MarketCategoryItem]


class MarketPluginDetailResponse(MarketPluginDetail):
    pass


class MarketInstallToggleRequest(BaseModel):
    is_enabled: bool


class MarketInstallItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    plugin_slug: str
    plugin_name: str
    plugin_version: str
    is_enabled: bool
    skill_count: int = 0
    update_available: bool = False
    type: str = "skill"
    agent_id: UUID | None = None
    created_at: datetime
    updated_at: datetime


class MarketInstallListResponse(BaseModel):
    items: list[MarketInstallItem]
    total: int


class MarketInstallResponse(BaseModel):
    install: MarketInstallItem
    created_skills: list[SkillItem]
    created_agent: AgentItem | None = None
    replaced: bool = False


class MarketUninstallResponse(BaseModel):
    deleted: bool
    id: UUID
    removed_skills: int = 0


class MarketSearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=200)


class MarketSearchResponse(BaseModel):
    items: list[MarketPluginItem]
    used_ai: bool
    message: str = ""
