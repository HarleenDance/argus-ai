"""Pydantic schemas for the smart terminal API."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.validators import reject_null_bytes


AuthType = Literal["password", "key"]


class TerminalHostCreateRequest(BaseModel):
    """Payload to register an SSH host (password or private-key auth)."""

    name: str = Field(..., min_length=1, max_length=255)
    host: str = Field(..., min_length=1, max_length=255)
    port: int = Field(default=22, ge=1, le=65535)
    username: str = Field(..., min_length=1, max_length=128)
    auth_type: AuthType = "password"
    password: str | None = Field(default=None, max_length=512)
    private_key: str | None = Field(default=None, max_length=32768)
    label: str = Field(default="dev", max_length=64)

    _reject_null = field_validator(
        "name", "host", "username", "password", "private_key", "label", mode="before"
    )(
        classmethod(lambda cls, v: reject_null_bytes(v) if isinstance(v, str) else v)
    )

    @model_validator(mode="after")
    def _require_secret(self) -> "TerminalHostCreateRequest":
        if self.auth_type == "password" and not (self.password or "").strip():
            raise ValueError("password is required for password auth")
        if self.auth_type == "key" and not (self.private_key or "").strip():
            raise ValueError("private_key is required for key auth")
        return self


class TerminalHostUpdateRequest(BaseModel):
    """Payload to partially update an SSH host (secret fields rotate the cipher)."""

    name: str | None = Field(default=None, min_length=1, max_length=255)
    port: int | None = Field(default=None, ge=1, le=65535)
    username: str | None = Field(default=None, min_length=1, max_length=128)
    auth_type: AuthType | None = None
    password: str | None = Field(default=None, max_length=512)
    private_key: str | None = Field(default=None, max_length=32768)
    label: str | None = Field(default=None, max_length=64)

    _reject_null = field_validator(
        "name", "username", "password", "private_key", "label", mode="before"
    )(
        classmethod(lambda cls, v: reject_null_bytes(v) if isinstance(v, str) else v)
    )


class TerminalHostItem(BaseModel):
    """SSH host projection (secrets never leave the server)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    host: str
    port: int
    username: str
    label: str
    status: str
    status_detail: str
    last_checked_at: datetime | None = None
    created_at: datetime


class TerminalHostListResponse(BaseModel):
    items: list[TerminalHostItem]
    total: int


class TerminalHostTestResponse(BaseModel):
    ok: bool
    detail: str
    kernel: str = ""
    server_version: str = ""
    latency_ms: int = 0


class SftpEntryItem(BaseModel):
    name: str
    path: str
    is_dir: bool
    size: int = 0
    mtime: int | None = None
    permissions: str = ""


class SftpListResponse(BaseModel):
    cwd: str
    parent: str | None = None
    items: list[SftpEntryItem]


class SftpMkdirRequest(BaseModel):
    path: str = Field(default=".", max_length=2000)
    name: str = Field(..., min_length=1, max_length=255)

    _reject_null = field_validator("path", "name", mode="before")(
        classmethod(lambda cls, v: reject_null_bytes(v) if isinstance(v, str) else v)
    )


class SftpWriteTextRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=2000)
    content: str = Field(default="", max_length=2 * 1024 * 1024)

    _reject_null = field_validator("path", mode="before")(
        classmethod(lambda cls, v: reject_null_bytes(v) if isinstance(v, str) else v)
    )


class TerminalHostMetricsResponse(BaseModel):
    ok: bool
    detail: str = ""
    cpu_pct: float | None = None
    mem_used_mb: int | None = None
    mem_total_mb: int | None = None
    mem_pct: float | None = None
    disk_pct: float | None = None
    load_avg: str = ""
    uptime: str = ""


class TerminalCommandRunRequest(BaseModel):
    """Execute one command on a host through the safety-checked channel."""

    command: str = Field(..., min_length=1, max_length=8000)
    confirm: bool = False
    acknowledge_danger: bool = False
    session_id: uuid.UUID | None = None

    _reject_null = field_validator("command", mode="before")(
        classmethod(lambda cls, v: reject_null_bytes(v) if isinstance(v, str) else v)
    )


class TerminalCommandRunResponse(BaseModel):
    executed: bool
    risk_level: str
    risk_reason: str = ""
    exit_code: int | None = None
    stdout: str = ""
    stderr: str = ""
    output: str = ""


class TerminalCommandAuditItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    host_id: uuid.UUID
    session_id: uuid.UUID | None
    command: str
    source: str
    risk_level: str
    result_action: str
    exit_code: int | None
    output_excerpt: str
    created_at: datetime


class TerminalCommandListResponse(BaseModel):
    items: list[TerminalCommandAuditItem]
    total: int


class TerminalPlanCreateRequest(BaseModel):
    """Ask the AI agent to draft a plan for a natural language goal."""

    host_id: uuid.UUID
    goal: str = Field(..., min_length=2, max_length=2000)

    _reject_null = field_validator("goal", mode="before")(
        classmethod(lambda cls, v: reject_null_bytes(v) if isinstance(v, str) else v)
    )


class TerminalPlanStep(BaseModel):
    command: str
    explanation: str = ""


class TerminalPlanItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    host_id: uuid.UUID
    goal: str
    steps: list[TerminalPlanStep] = Field(default_factory=list)
    status: str
    executed_index: int
    model: str
    is_fallback: bool
    created_at: datetime
    updated_at: datetime


class TerminalPlanRunRequest(BaseModel):
    confirm: bool = False


class TerminalPlanRunResponse(BaseModel):
    status: str
    executed_index: int
    stopped_at_command: str | None = None
    stopped_reason: str = ""
    last_output: str = ""
    commands: list[TerminalCommandRunResponse] = Field(default_factory=list)


class TerminalExplainRequest(BaseModel):
    command: str = Field(..., min_length=1, max_length=8000)

    _reject_null = field_validator("command", mode="before")(
        classmethod(lambda cls, v: reject_null_bytes(v) if isinstance(v, str) else v)
    )


class TerminalExplainResponse(BaseModel):
    explanation: str
    risk_level: str
    risk_reason: str = ""
    model: str
    is_fallback: bool


class TerminalSuggestRequest(BaseModel):
    host_id: uuid.UUID
    prefix: str = Field(default="", max_length=512)


class TerminalSuggestResponse(BaseModel):
    suggestions: list[str]
    model: str
    is_fallback: bool


class TerminalSnippetCreateRequest(BaseModel):
    """Payload to create a reusable command snippet."""

    title: str = Field(..., min_length=1, max_length=128)
    command: str = Field(..., min_length=1, max_length=8000)
    description: str = Field(default="", max_length=2000)

    _reject_null = field_validator("title", "command", "description", mode="before")(
        classmethod(lambda cls, v: reject_null_bytes(v) if isinstance(v, str) else v)
    )


class TerminalSnippetUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=128)
    command: str | None = Field(default=None, min_length=1, max_length=8000)
    description: str | None = Field(default=None, max_length=2000)

    _reject_null = field_validator("title", "command", "description", mode="before")(
        classmethod(lambda cls, v: reject_null_bytes(v) if isinstance(v, str) else v)
    )


class TerminalSnippetItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    command: str
    description: str
    created_at: datetime
    updated_at: datetime


class TerminalSnippetListResponse(BaseModel):
    items: list[TerminalSnippetItem]
    total: int
