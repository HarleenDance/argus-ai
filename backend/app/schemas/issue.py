"""Issue tracking and AI fix prompt schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

SeverityType = Literal["critical", "high", "medium", "low", "info"]
CategoryType = Literal["security", "bug", "performance", "maintainability", "style"]
IssueStatusType = Literal["open", "resolved"]


class IssueItem(BaseModel):
    """Serialized review issue record."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    review_id: UUID
    owner_id: UUID | None = None
    title: str
    severity: SeverityType
    category: CategoryType
    status: IssueStatusType
    file_path: str
    line_number: int | None = None
    evidence_snippet: str = ""
    description: str = ""
    suggestion: str = ""
    needs_manual_confirmation: bool = False
    cached_fix_prompt: str | None = None
    cached_fix_steps: list[str] | None = None
    resolved_at: datetime | None = None
    created_at: datetime


class IssueListResponse(BaseModel):
    """Paginated/filtered issue list response with open/resolved totals."""

    items: list[IssueItem]
    total: int
    open_count: int
    resolved_count: int


class IssueUpdateRequest(BaseModel):
    """Payload to resolve or reopen an issue."""

    status: IssueStatusType


class IssueUpdateResponse(BaseModel):
    """Updated issue plus recalculated open issue counts for zero-issue celebration."""

    issue: IssueItem
    scope_open_count: int
    review_open_count: int


class IssueBulkUpdateRequest(BaseModel):
    """Payload to resolve or reopen many issues at once."""

    ids: list[UUID] = Field(min_length=1, max_length=500)
    status: IssueStatusType


class IssueBulkUpdateResponse(BaseModel):
    """Count of issues actually updated plus the refreshed scope counts."""

    updated: int
    missing: int = 0
    scope_open_count: int
    scope_resolved_count: int


class FixPromptResponse(BaseModel):
    """Structured AI (or deterministic fallback) fix prompt response."""

    issue_id: UUID
    prompt_markdown: str
    verification_steps: list[str] = Field(default_factory=list)
    model: str
    is_fallback: bool
    generated_at: datetime


AutoFixStatusType = Literal["pending", "running", "completed", "failed"]
AutoFixConfidenceType = Literal["high", "medium", "low"]
AutoFixContextModeType = Literal["full_file", "snippet"]
AutoFixReviewStatusType = Literal["unreviewed", "approved", "rejected"]
AutoFixReviewVerdictType = Literal["approved", "rejected"]


class IssueAutoFixItem(BaseModel):
    """AI auto-fix patch state for one issue (polled by the fix drawer)."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    issue_id: UUID
    status: AutoFixStatusType
    context_mode: AutoFixContextModeType
    validation: dict | None = None
    patch_code: str | None = None
    explanation: str | None = None
    confidence: AutoFixConfidenceType | None = None
    model_used: str
    is_fallback: bool
    error_message: str | None = None
    review_status: AutoFixReviewStatusType = "unreviewed"
    review_comment: str | None = None
    reviewed_at: datetime | None = None
    applied_at: datetime | None = None
    applied_file_id: UUID | None = None
    created_at: datetime
    completed_at: datetime | None = None


class IssueAutoFixResponse(BaseModel):
    """Current auto-fix record after generation kick-off or polling."""

    fix: IssueAutoFixItem


class IssueAutoFixReviewRequest(BaseModel):
    """Human review verdict for a generated auto-fix patch."""

    verdict: AutoFixReviewVerdictType
    comment: str | None = Field(default=None, max_length=2000)


class IssueAutoFixReviewResponse(BaseModel):
    """Updated auto-fix record after the human review verdict."""

    fix: IssueAutoFixItem


class IssueAutoFixApplyResponse(BaseModel):
    """Result of writing the generated patch into the AI workspace."""

    fix: IssueAutoFixItem
    file_id: UUID
    filename: str
    created: bool
    issue: IssueItem
