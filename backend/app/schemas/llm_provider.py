"""Pydantic schemas for the BYOK LLM provider APIs."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class LLMProviderCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    base_url: str = Field(min_length=1, max_length=255)
    api_key: str = Field(default="", max_length=1024)
    model: str = Field(min_length=1, max_length=128)
    input_cost_per_1m: float = Field(default=0.0, ge=0.0)
    output_cost_per_1m: float = Field(default=0.0, ge=0.0)
    is_active: bool = True


class LLMProviderUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    base_url: str | None = Field(default=None, min_length=1, max_length=255)
    api_key: str | None = Field(default=None, max_length=1024)
    model: str | None = Field(default=None, min_length=1, max_length=128)
    input_cost_per_1m: float | None = Field(default=None, ge=0.0)
    output_cost_per_1m: float | None = Field(default=None, ge=0.0)
    is_active: bool | None = None


def _mask_api_key(api_key: str) -> str:
    if not api_key:
        return ""
    if len(api_key) <= 8:
        return "***"
    return f"{api_key[:4]}***{api_key[-4:]}"


class LLMProviderItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    base_url: str
    model: str
    api_key_masked: str = ""
    input_cost_per_1m: float
    output_cost_per_1m: float
    is_active: bool
    last_tested_at: datetime | None
    last_test_status: str
    last_test_detail: str
    created_at: datetime
    updated_at: datetime


class LLMProviderListResponse(BaseModel):
    items: list[LLMProviderItem]
    total: int


class LLMProviderTestResponse(BaseModel):
    ok: bool
    latency_ms: int
    detail: str


class LLMProviderDeleteResponse(BaseModel):
    deleted: bool
    id: UUID


class LLMProviderActiveResponse(BaseModel):
    """The model currently in effect for the caller's AI calls."""

    source: str  # "user" (BYOK provider) | "global" (env settings)
    name: str  # provider name or "默认配置"
    model: str
    base_url: str
    # False when neither a user BYOK provider nor a global LLM_API_KEY is
    # available — every AI surface then runs in deterministic fallback mode.
    configured: bool = True
