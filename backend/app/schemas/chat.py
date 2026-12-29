"""Chat assistant request/response schemas."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.validators import reject_null_bytes

ChatContextType = Literal["general", "review", "issue"]
ChatRole = Literal["user", "assistant", "tool"]


class ChatToolCall(BaseModel):
    """A tool invocation requested by an assistant message (agent mode)."""

    tool: str
    args: dict = Field(default_factory=dict)


class ChatSessionCreateRequest(BaseModel):
    """Payload to start a new chat session, optionally bound to review/issue context."""

    title: str | None = Field(default=None, max_length=255)
    context_type: ChatContextType = "general"
    review_id: UUID | None = None
    issue_id: UUID | None = None

    @field_validator("title")
    @classmethod
    def _reject_null_bytes_title(cls, value: str | None) -> str | None:
        return reject_null_bytes(value)


class ChatSessionRenameRequest(BaseModel):
    """Payload to rename a chat session."""

    title: str = Field(..., min_length=1, max_length=255)

    @field_validator("title")
    @classmethod
    def _reject_null_bytes_title(cls, value: str) -> str:
        return reject_null_bytes(value)


class ChatMessageItem(BaseModel):
    """Serialized chat message."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    session_id: UUID
    role: ChatRole
    content: str
    model_used: str = ""
    is_fallback: bool = False
    total_tokens: int = 0
    estimated_cost_usd: float = 0.0
    latency_ms: int = 0
    created_at: datetime
    tool_call: ChatToolCall | None = None
    tool_status: str = ""
    agent_key: str = ""
    attachments: list[dict] | None = None

    @field_validator("attachments", mode="before")
    @classmethod
    def _parse_attachments_json(cls, value: object) -> object:
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
            except (json.JSONDecodeError, ValueError):
                return None
            return parsed if isinstance(parsed, list) else None
        return value

    @field_validator("tool_call", mode="before")
    @classmethod
    def _parse_tool_call_json(cls, value: object) -> object:
        if isinstance(value, str):
            try:
                return json.loads(value)
            except (json.JSONDecodeError, ValueError):
                return None
        return value


class ChatSessionItem(BaseModel):
    """Serialized chat session without messages."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    owner_id: UUID | None = None
    title: str
    context_type: ChatContextType
    context_review_id: UUID | None = None
    context_issue_id: UUID | None = None
    created_at: datetime
    updated_at: datetime


class ChatSessionSummary(ChatSessionItem):
    """Chat session list entry with message count and last message preview."""

    message_count: int = 0
    last_message_preview: str | None = None
    last_message_at: datetime | None = None


class ChatSessionDetail(ChatSessionItem):
    """Chat session with full ordered message history."""

    messages: list[ChatMessageItem] = Field(default_factory=list)


class ChatSessionListResponse(BaseModel):
    """Paginated chat session list."""

    items: list[ChatSessionSummary]
    total: int


class ChatAttachment(BaseModel):
    """A multimodal attachment on a chat message.

    Text files carry their extracted text; images carry base64 data and are
    sent to vision-capable models as OpenAI-compatible image_url parts.
    """

    filename: str = Field(..., min_length=1, max_length=255)
    mime_type: str = Field(default="text/plain", max_length=128)
    size: int = Field(default=0, ge=0, le=5_000_000)
    text: str | None = Field(default=None, max_length=20_000)
    data_base64: str | None = Field(default=None, max_length=4_000_000)

    @field_validator("filename", "mime_type", "text", "data_base64")
    @classmethod
    def _reject_null_bytes_attachment(cls, value: str | None) -> str | None:
        return reject_null_bytes(value)


class ChatSendRequest(BaseModel):
    """Payload to send a user message into a chat session.

    ``file_id`` optionally grounds the reply in the workspace file the user
    currently has open in the AI editor (transient, not persisted on the
    session). ``agent`` enables the tool-call protocol; ``tools`` restricts
    which tools the model may request in this turn. ``agent_key`` selects an
    agent from the platform (preset or profile) whose persona and tool set
    take effect for this message. ``attachments`` carry text files and images
    (multimodal).
    """

    content: str = Field(..., min_length=1, max_length=8000)
    file_id: UUID | None = None
    agent: bool = False
    tools: list[str] = Field(default_factory=list)
    agent_key: str | None = Field(default=None, max_length=64)
    attachments: list[ChatAttachment] = Field(default_factory=list, max_length=4)
    # v0.26.0 @codebase retrieval: also auto-enabled when the message mentions "@codebase".
    use_codebase: bool = False
    # Optional per-turn BYOK provider override (scoped strictly to caller).
    provider_id: UUID | None = None

    @field_validator("content")
    @classmethod
    def _reject_null_bytes_content(cls, value: str) -> str:
        return reject_null_bytes(value)

    @field_validator("agent_key")
    @classmethod
    def _reject_null_bytes_agent_key(cls, value: str | None) -> str | None:
        return reject_null_bytes(value)

    @field_validator("attachments")
    @classmethod
    def _cap_attachments(cls, value: list[ChatAttachment]) -> list[ChatAttachment]:
        if len(value) > 4:
            raise ValueError("attachments cannot exceed 4 files per message")
        return value


class ChatSendResponse(BaseModel):
    """Persisted user message plus generated assistant reply."""

    session_id: UUID
    user_message: ChatMessageItem
    assistant_message: ChatMessageItem
    session_title: str
    tool_call: ChatToolCall | None = None
    agent_finished: bool = True


class ChatToolResultRequest(BaseModel):
    """Client-side tool execution result fed back into the agent loop."""

    assistant_message_id: UUID
    tool: str
    ok: bool = True
    output: str = Field(..., min_length=1, max_length=20000)
    tools: list[str] = Field(default_factory=list)

    @field_validator("output")
    @classmethod
    def _reject_null_bytes_output(cls, value: str) -> str:
        return reject_null_bytes(value)


class ChatToolResultResponse(BaseModel):
    """Assistant reply generated after a tool result was fed back."""

    assistant_message: ChatMessageItem
    tool_call: ChatToolCall | None = None
    agent_finished: bool = True


class ChatCommitMessageRequest(BaseModel):
    """A git diff for which a Conventional Commits message should be generated."""

    diff: str = Field(..., min_length=1, max_length=60000)
    branch: str = Field(default="", max_length=128)

    @field_validator("diff", "branch")
    @classmethod
    def _reject_null_bytes_commit_fields(cls, value: str) -> str:
        return reject_null_bytes(value)


class ChatCommitMessageResponse(BaseModel):
    """The generated one-line commit message."""

    message: str = Field(..., min_length=1, max_length=200)


class ChatDeleteResponse(BaseModel):
    """Confirmation payload after deleting a chat session."""

    deleted: bool
    id: UUID


class ChatTranscribeRequest(BaseModel):
    """Base64-encoded WAV/audio payload for high-accuracy neural ASR."""

    audio_base64: str = Field(..., min_length=16, max_length=17_000_000)
    filename: str = Field(default="speech.wav", min_length=1, max_length=128)
    mime_type: str = Field(default="audio/wav", min_length=3, max_length=64)
    provider_id: UUID | None = None
    language: str = Field(default="zh", max_length=16)

    @field_validator("filename", "mime_type", "language")
    @classmethod
    def _reject_null_bytes_transcribe_fields(cls, value: str) -> str:
        return reject_null_bytes(value)


class ChatTranscribeResponse(BaseModel):
    """High-accuracy speech-to-text transcription result."""

    text: str
    model: str
    provider_name: str
    latency_ms: int
