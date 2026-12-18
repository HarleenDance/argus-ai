"""v0.26.0 custom instruction library schemas (Trae parity)."""

from __future__ import annotations

from pydantic import BaseModel, Field, field_validator

from app.schemas.validators import reject_null_bytes


class InstructionCreateRequest(BaseModel):
    """Save a new reusable instruction to the personal library."""

    name: str = Field(..., min_length=1, max_length=128)
    description: str = Field(default="", max_length=500)
    content: str = Field(..., min_length=1, max_length=8000)

    @field_validator("name", "description", "content")
    @classmethod
    def _reject_null_bytes_fields(cls, value: str) -> str:
        return reject_null_bytes(value)


class InstructionUpdateRequest(BaseModel):
    """Update an existing instruction (partial)."""

    name: str | None = Field(default=None, min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=500)
    content: str | None = Field(default=None, min_length=1, max_length=8000)

    @field_validator("name", "description", "content")
    @classmethod
    def _reject_null_bytes_optional(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return reject_null_bytes(value)


class InstructionItem(BaseModel):
    id: str
    name: str
    description: str
    content: str
    usage_count: int
    created_at: str
    updated_at: str


class InstructionListResponse(BaseModel):
    items: list[InstructionItem]
    total: int


class InstructionUseResponse(BaseModel):
    usage_count: int
