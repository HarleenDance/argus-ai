"""AI workspace file and inline-assist schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.validators import reject_null_bytes

WorkspaceSourceType = Literal["general", "tdd_impl", "tdd_test", "autofix", "snapshot", "github"]
WorkspaceActionType = Literal["explain", "optimize", "fix", "comment", "custom"]
ImportSlotType = Literal["implementation", "test", "both"]


class WorkspaceFileCreateRequest(BaseModel):
    """Payload to create a standalone workspace file."""

    require_new: bool = False
    filename: str = Field(..., min_length=1, max_length=255)
    language: str = Field(default="python", max_length=32)
    content: str = Field(default="", max_length=200_000)
    path: str = Field(default="", max_length=512)

    @field_validator("filename", "language", "content", "path")
    @classmethod
    def _reject_null_bytes_fields(cls, value: str) -> str:
        return reject_null_bytes(value)


class WorkspaceFileUpdateRequest(BaseModel):
    """Payload to save a workspace file (editor Ctrl+S)."""

    expected_updated_at: datetime | None = None
    content: str = Field(..., max_length=200_000)
    filename: str | None = Field(default=None, min_length=1, max_length=255)
    path: str | None = Field(default=None, max_length=512)

    @field_validator("content", "filename", "path")
    @classmethod
    def _reject_null_bytes_fields(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return reject_null_bytes(value)


class WorkspaceBatchFileItem(BaseModel):
    """One file entry of a folder import batch."""

    path: str = Field(default="", max_length=512)
    filename: str = Field(..., min_length=1, max_length=255)
    language: str = Field(default="python", max_length=32)
    content: str = Field(default="", max_length=200_000)

    @field_validator("path", "filename", "language", "content")
    @classmethod
    def _reject_null_bytes_fields(cls, value: str) -> str:
        return reject_null_bytes(value)


class WorkspaceFileBatchRequest(BaseModel):
    """Payload to import a whole project folder in one call (upsert semantics)."""

    files: list[WorkspaceBatchFileItem] = Field(..., min_length=1, max_length=200)


class WorkspaceFileBatchResponse(BaseModel):
    created: int
    updated: int
    total: int


class WorkspaceTaskImportRequest(BaseModel):
    """Payload selecting which TDD artifacts to import as workspace files."""

    slot: ImportSlotType = "both"


class WorkspaceFileItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    path: str
    filename: str
    language: str
    content: str
    source_type: WorkspaceSourceType
    task_id: UUID | None = None
    requirement_id: UUID | None = None
    created_at: datetime
    updated_at: datetime


class WorkspaceFileListResponse(BaseModel):
    items: list[WorkspaceFileItem]
    total: int


class WorkspaceTaskImportResponse(BaseModel):
    files: list[WorkspaceFileItem]
    requirement_id: UUID | None = None


class WorkspaceFileReviewResponse(BaseModel):
    review_id: UUID
    file_id: UUID
    filename: str


class InlineCompleteRequest(BaseModel):
    """v0.26.0 Cursor-style Tab inline completion request."""

    path: str = Field(default="", max_length=512)
    filename: str = Field(default="", max_length=255)
    language: str = Field(default="python", max_length=32)
    prefix: str = Field(..., max_length=20_000)
    suffix: str = Field(default="", max_length=20_000)

    @field_validator("path", "filename", "language", "prefix", "suffix")
    @classmethod
    def _reject_null_bytes_fields(cls, value: str) -> str:
        return reject_null_bytes(value)


class InlineCompleteResponse(BaseModel):
    completion: str
    model: str
    is_fallback: bool
    latency_ms: int = 0


class CodebaseSearchRequest(BaseModel):
    """v0.26.0 @codebase retrieval request (Cursor parity)."""

    query: str = Field(..., min_length=1, max_length=2000)
    limit: int = Field(default=6, ge=1, le=20)

    @field_validator("query")
    @classmethod
    def _reject_null_bytes_fields(cls, value: str) -> str:
        return reject_null_bytes(value)


class CodebaseHitItem(BaseModel):
    file_id: str
    path: str
    filename: str
    snippet: str
    score: float
    mode: str


class CodebaseSearchResponse(BaseModel):
    items: list[CodebaseHitItem]
    total: int


class CodebaseReindexResponse(BaseModel):
    files: int
    chunks: int


class ProjectRulesResponse(BaseModel):
    """v0.26.0 root AGENTS.md project rules (Cursor parity)."""

    filename: str = "AGENTS.md"
    content: str | None = None
    # 注入时截断后的长度（前端提示用）；None 表示无规则文件
    injected_chars: int | None = None
    # 已存在规则文件的 id（前端保存时 PUT 复用）；None 表示尚未创建
    file_id: str | None = None


class ComposeRequest(BaseModel):
    """v0.26.0 Composer multi-file edit request (Cursor parity)."""

    instruction: str = Field(..., min_length=1, max_length=4000)
    # 可选：显式带入上下文的文件 id（其余文件仅以文件树形式参与）
    context_file_ids: list[UUID] = Field(default_factory=list, max_length=10)

    @field_validator("instruction")
    @classmethod
    def _reject_null_bytes_fields(cls, value: str) -> str:
        return reject_null_bytes(value)


class ComposeFileItem(BaseModel):
    """One proposed edit in a composer proposal (not yet persisted)."""

    original_content: str = ""
    original_updated_at: datetime | None = None
    path: str
    filename: str
    language: str
    action: str  # create | update
    content: str
    reason: str = ""
    # 与现有文件匹配时给出 id，前端 accept 时直接 PUT
    file_id: str | None = None


class ComposeResponse(BaseModel):
    instruction: str
    files: list[ComposeFileItem]
    model: str
    is_fallback: bool


class BuilderWriteRequest(BaseModel):
    """v0.26.0 Builder: write a requirement's whole TDD output tree at once."""

    requirement_id: UUID
    slot: ImportSlotType = "both"


class BuilderWriteResponse(BaseModel):
    files: list[WorkspaceFileItem]
    requirement_id: UUID
    written: int
    skipped: int


class WorkspaceAssistRequest(BaseModel):
    """Inline AI action on the editor selection (or whole file)."""

    action: WorkspaceActionType
    code: str = Field(..., max_length=60_000)
    language: str = Field(default="python", max_length=32)
    filename: str | None = Field(default=None, max_length=255)
    instruction: str | None = Field(default=None, max_length=4000)
    has_selection: bool = False
    provider_id: UUID | None = None

    @field_validator("code", "language", "filename", "instruction")
    @classmethod
    def _reject_null_bytes_fields(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return reject_null_bytes(value)

    @field_validator("instruction")
    @classmethod
    def _require_instruction_for_custom(cls, value: str | None, info) -> str | None:
        if info.data.get("action") == "custom" and not (value or "").strip():
            raise ValueError("instruction is required when action is custom")
        return value


class WorkspaceAssistResponse(BaseModel):
    action: WorkspaceActionType
    content: str
    code_blocks: list[str] = []
    model: str
    is_fallback: bool
    latency_ms: int = 0


class WorkspaceAnalyzeRequest(BaseModel):
    """Payload to run a project-level analysis over the whole workspace."""

    save_to_workspace: bool = True


class WorkspaceAnalyzeResponse(BaseModel):
    content: str
    model: str
    is_fallback: bool
    latency_ms: int = 0
    file_count: int
    saved_file_id: UUID | None = None
    saved_file_path: str | None = None
