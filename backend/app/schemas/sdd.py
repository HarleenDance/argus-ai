"""SDD requirement factory schemas: templates and generated documents."""

from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, Field, field_validator

from app.schemas.validators import reject_null_bytes


class SddTemplateSection(BaseModel):
    """One section definition of an SDD template."""

    key: str = Field(..., min_length=1, max_length=64)
    title: str = Field(..., min_length=1, max_length=255)
    hint: str = Field(default="", max_length=500)


class SddTemplateItem(BaseModel):
    """A reusable SDD document template."""

    id: UUID
    name: str
    description: str
    sections: list[SddTemplateSection]
    is_system: bool
    created_at: str
    updated_at: str


class SddTemplateListResponse(BaseModel):
    """All templates visible to the caller (system + own)."""

    items: list[SddTemplateItem]
    total: int


class SddTemplateCreateRequest(BaseModel):
    """Payload for creating a custom SDD template."""

    name: str = Field(..., min_length=1, max_length=255)
    description: str = Field(default="", max_length=2000)
    sections: list[SddTemplateSection] = Field(..., min_length=1, max_length=16)


class SddTemplateUpdateRequest(BaseModel):
    """Payload for updating a custom SDD template."""

    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=2000)
    sections: list[SddTemplateSection] | None = Field(default=None, min_length=1, max_length=16)


class SddDocumentSection(BaseModel):
    """One filled-in section of an SDD document."""

    key: str
    title: str
    content: str


class SddDocumentItem(BaseModel):
    """A generated/edited SDD document."""

    id: UUID
    title: str
    keywords: str
    summary: str = ""
    sections: list[SddDocumentSection]
    status: str
    template_id: UUID | None = None
    template_name: str | None = None
    requirement_id: UUID | None = None
    created_at: str
    updated_at: str


class SddDocumentListResponse(BaseModel):
    """Documents owned by the caller."""

    items: list[SddDocumentItem]
    total: int


class SddDocumentGenerateRequest(BaseModel):
    """Payload for keyword-driven AI SDD document generation."""

    template_id: UUID
    keywords: str = Field(..., min_length=2, max_length=2000)

    @field_validator("keywords")
    @classmethod
    def _clean_keywords(cls, value: str) -> str:
        reject_null_bytes(value)
        return value.strip()


class SddDocumentUpdateRequest(BaseModel):
    """Payload for editing a generated SDD document."""

    title: str | None = Field(default=None, min_length=1, max_length=255)
    sections: list[SddDocumentSection] | None = Field(default=None, min_length=1, max_length=16)


class SddDocumentConvertRequest(BaseModel):
    """Payload for converting an SDD document into a pipeline requirement."""

    priority: str = Field(default="medium", pattern="^(high|medium|low)$")
    language: str = Field(default="python", max_length=32)


class SddDocumentConvertResponse(BaseModel):
    """Result of converting an SDD document into a requirement."""

    document_id: UUID
    requirement_id: UUID
    title: str
    status: str
