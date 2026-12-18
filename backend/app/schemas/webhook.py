"""GitHub webhook payload and acknowledgement schemas."""

from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.validators import reject_null_bytes


class GitHubRepoInfo(BaseModel):
    """Subset of GitHub repository metadata in webhook payloads."""

    model_config = ConfigDict(extra="allow")

    full_name: str
    clone_url: str | None = None
    html_url: str | None = None

    @field_validator("full_name")
    @classmethod
    def _reject_null_bytes_full_name(cls, value: str) -> str:
        reject_null_bytes(value)
        return value


class GitHubPRHead(BaseModel):
    """Pull request head ref and commit SHA."""

    model_config = ConfigDict(extra="allow")

    ref: str = ""
    sha: str = ""

    @field_validator("ref", "sha")
    @classmethod
    def _reject_null_bytes_head(cls, value: str) -> str:
        reject_null_bytes(value)
        return value


class GitHubPullRequestInfo(BaseModel):
    """Pull request object in GitHub pull_request webhook events."""

    model_config = ConfigDict(extra="allow")

    number: int
    title: str = ""
    head: GitHubPRHead = Field(default_factory=GitHubPRHead)
    diff_url: str | None = None
    html_url: str | None = None

    @field_validator("title")
    @classmethod
    def _reject_null_bytes_title(cls, value: str) -> str:
        reject_null_bytes(value)
        return value


class GitHubWebhookPayload(BaseModel):
    """GitHub webhook JSON payload (ping or pull_request)."""

    model_config = ConfigDict(extra="allow")

    action: str | None = None
    zen: str | None = None
    repository: GitHubRepoInfo | None = None
    pull_request: GitHubPullRequestInfo | None = None


class WebhookAckResponse(BaseModel):
    """Response returned by POST /api/webhooks/github."""

    status: str
    message: str | None = None
    review_id: UUID | None = None
    pr_number: int | None = None
    repo: str | None = None
