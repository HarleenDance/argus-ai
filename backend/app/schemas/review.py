"""Code review submission, streaming, and structured LLM output schemas."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.issue import CategoryType, IssueItem, SeverityType
from app.schemas.validators import reject_null_bytes

_DIFF_GIT_LINE_RE = re.compile(r"^diff --git\s+\S+\s+\S+")
_HUNK_HEADER_RE = re.compile(r"^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@")

ReviewSourceType = Literal["manual", "github_webhook", "pipeline"]
ReviewStatusType = Literal["pending", "parsing", "llm_review", "persisting", "completed", "failed"]
VerdictType = Literal["approve", "comment", "request_changes"]
ManualReviewStatusType = Literal["approved", "rejected"]


class VerificationOptions(BaseModel):
    """Opt in per submission. Credentials always stay in the provider table."""

    model_config = ConfigDict(extra="forbid")
    provider_id: UUID
    debate: bool = False
    sample_percent: int = Field(default=10, ge=0, le=100, strict=True)
    max_calls: int = Field(default=5, ge=1, le=8)
    timeout_seconds: int = Field(default=45, ge=5, le=120)
    max_issues: int = Field(default=1, ge=1, le=2)
    max_tokens: int = Field(default=18000, ge=1000, le=80000)
    workspace_folder: str | None = Field(default=None, min_length=1, max_length=256)


class Routing(BaseModel):
    model_config = ConfigDict(extra="forbid")
    economy: UUID
    complex: UUID


class ReviewCreateRequest(BaseModel):
    """Payload for creating a manual diff review."""

    title: str | None = Field(default=None, max_length=255)
    replay_of: UUID | None = None
    primary_provider_id: UUID | None = None
    routing: Routing | None = None
    use_memory: bool = False
    verification: VerificationOptions | None = None
    raw_diff: str = Field(..., min_length=1)
    repo_name: str | None = Field(default=None, max_length=255)
    branch: str | None = Field(default=None, max_length=255)
    commit_sha: str | None = Field(default=None, max_length=64)
    idempotency_key: str | None = Field(default=None, max_length=255)

    @field_validator("title", "repo_name", "branch", "commit_sha", "idempotency_key")
    @classmethod
    def _reject_null_bytes_meta(cls, value: str | None) -> str | None:
        return reject_null_bytes(value)

    @field_validator("raw_diff")
    @classmethod
    def _validate_raw_diff(cls, value: str) -> str:
        reject_null_bytes(value)
        if not value.strip():
            raise ValueError("raw_diff cannot be empty or whitespace-only")

        lines = value.splitlines()
        has_git_header = any(_DIFF_GIT_LINE_RE.match(line) for line in lines)
        has_hunk_header = any(_HUNK_HEADER_RE.match(line) for line in lines)
        has_minus_plus_pair = any(
            lines[idx].startswith("--- ")
            and idx + 1 < len(lines)
            and lines[idx + 1].startswith("+++ ")
            for idx in range(len(lines))
        )
        if not (has_git_header or has_hunk_header or has_minus_plus_pair):
            raise ValueError("raw_diff must be a valid unified git diff")

        return value


class ReviewSummary(BaseModel):
    """Review summary returned by list and create endpoints."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    owner_id: UUID | None = None
    title: str
    source: ReviewSourceType
    requirement_id: UUID | None = None
    repo_name: str | None = None
    branch: str | None = None
    commit_sha: str | None = None
    pr_number: int | None = None
    idempotency_key: str | None = None
    diff_truncated: bool = False
    original_diff_chars: int = 0
    processed_diff_chars: int = 0
    ignored_files: list[str] = Field(default_factory=list)
    preprocessing_notes: list[str] = Field(default_factory=list)
    status: ReviewStatusType
    verdict: VerdictType | None = None
    score: int | None = None
    summary: str | None = None
    error_message: str | None = None
    total_tokens: int = 0
    estimated_cost_usd: float = 0.0
    duration_ms: int = 0
    model_used: str = ""
    is_fallback: bool = False
    github_comment_posted: bool = False
    manual_review_status: ManualReviewStatusType | None = None
    manual_review_comment: str | None = None
    manual_reviewed_at: datetime | None = None
    issues_count: int = 0
    open_issues_count: int = 0
    deduplicated: bool = False
    created_at: datetime
    completed_at: datetime | None = None


class MissedIssueFeedback(BaseModel):
    missed: bool = Field(strict=True)


class ReviewDetail(ReviewSummary):
    """Full review detail including diffs and detected issues."""

    engineering: dict | None = None
    verification_trace: dict | None = None
    missed_issue_at: datetime | None = None
    raw_diff: str
    processed_diff: str | None = None
    issues: list[IssueItem] = Field(default_factory=list)


class ReviewListResponse(BaseModel):
    """List of reviews with total and currently running counts."""

    items: list[ReviewSummary]
    total: int
    active_count: int


class ActiveStatusResponse(BaseModel):
    """Active background review status used by the top-bar status capsule."""

    running: bool
    active_count: int
    active_review_ids: list[UUID] = Field(default_factory=list)


class ReviewDeleteResponse(BaseModel):
    """Confirmation payload after deleting a review (and its issues)."""

    id: UUID
    deleted: bool = True


class ManualReviewRequest(BaseModel):
    """Human verdict on a completed AI review report."""

    verdict: ManualReviewStatusType
    comment: str | None = Field(default=None, max_length=2000)


class ReviewStreamEvent(BaseModel):
    """SSE event payload emitted across parsing -> llm_review -> persisting -> completed/failed."""

    review_id: UUID
    status: ReviewStatusType
    step: str
    step_status: str
    progress: int
    message: str
    meta: dict[str, Any] = Field(default_factory=dict)
    error: str | None = None
    timestamp: datetime


class LLMReviewIssueOutput(BaseModel):
    """Single issue item in structured LLM review output."""

    title: str
    severity: SeverityType
    category: CategoryType
    file_path: str
    line_number: int | None = None
    confidence: float | None = Field(default=None, ge=0, le=1)
    evidence_snippet: str = ""
    description: str = ""
    suggestion: str = ""
    needs_manual_confirmation: bool = False


class LLMReviewOutput(BaseModel):
    """Top-level structured output required from code review LLM or fallback."""

    verdict: VerdictType
    score: int = Field(..., ge=0, le=100)
    summary: str
    issues: list[LLMReviewIssueOutput] = Field(default_factory=list)
