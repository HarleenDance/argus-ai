"""SDD requirement, TDD task, and deployment schemas."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.validators import reject_null_bytes

RequirementPriority = Literal["high", "medium", "low"]
RequirementStatus = Literal[
    "draft",
    "decomposing",
    "decomposed",
    "in_progress",
    "completed",
    "archived",
]
TaskStatus = Literal[
    "pending",
    "generating_tests",
    "tests_generated",
    "generating_code",
    "code_generated",
    "test_failed",
    "completed",
    "failed",
]
TestRunStatus = Literal["passed", "failed", "not_run"]
PipelineStage = Literal[
    "requirement",
    "sdd",
    "tdd",
    "review",
    "gate",
    "testing",
    "release",
]
DeploymentEnv = Literal["dev", "staging", "prod"]
DeploymentStatus = Literal[
    "pending",
    "building",
    "testing",
    "deploying",
    "succeeded",
    "failed",
    "rolled_back",
]
StepStatus = Literal["pending", "running", "passed", "failed", "skipped"]


class RequirementCreateRequest(BaseModel):
    """Payload to create a requirement document."""

    title: str = Field(..., min_length=2, max_length=255)
    description: str = Field(default="", max_length=20000)
    priority: RequirementPriority = "medium"
    language: str = Field(default="python", max_length=32)

    @field_validator("title", "description")
    @classmethod
    def _reject_null_bytes(cls, value: str) -> str:
        return reject_null_bytes(value)


class RequirementUpdateRequest(BaseModel):
    """Payload to update requirement fields or lifecycle status."""

    title: str | None = Field(default=None, min_length=2, max_length=255)
    description: str | None = Field(default=None, max_length=20000)
    priority: RequirementPriority | None = None
    status: RequirementStatus | None = None

    @field_validator("title", "description")
    @classmethod
    def _reject_null_bytes(cls, value: str | None) -> str | None:
        return reject_null_bytes(value)


class TaskItem(BaseModel):
    """Serialized requirement task with TDD artifacts."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    requirement_id: UUID
    owner_id: UUID | None = None
    order_index: int
    title: str
    description: str = ""
    acceptance_criteria: list[str] = Field(default_factory=list)
    priority: RequirementPriority
    language: str = "python"
    status: TaskStatus
    test_code: str | None = None
    implementation_code: str | None = None
    last_test_status: TestRunStatus
    last_test_mode: str | None = None
    last_test_output: str | None = None
    last_coverage_percent: float | None = None
    assignee_id: UUID | None = None
    assignee_username: str | None = None
    due_date: date | None = None
    created_at: datetime
    updated_at: datetime


class TaskAutoHealResponse(BaseModel):
    """Result of one auto-heal attempt on a failed TDD task."""

    task_id: str
    healed: bool
    mode: str = ""  # test execution mode: "sandbox" | "static_fallback" | "static"
    status: str = ""  # final test status after the heal attempt
    coverage_percent: float | None = None
    output: str = ""
    review_id: str | None = None
    resubmitted: bool = False
    notes: list[str] = Field(default_factory=list)


class RequirementItem(BaseModel):
    """Serialized requirement summary without tasks."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    owner_id: UUID | None = None
    title: str
    description: str = ""
    priority: RequirementPriority
    language: str = "python"
    status: RequirementStatus
    pipeline_stage: PipelineStage = "requirement"
    created_at: datetime
    updated_at: datetime
    decomposed_at: datetime | None = None


class RequirementSummary(RequirementItem):
    """Requirement list entry with aggregated task counters."""

    task_count: int = 0
    completed_task_count: int = 0
    failed_task_count: int = 0


class RequirementDetail(RequirementItem):
    """Requirement with ordered tasks."""

    tasks: list[TaskItem] = Field(default_factory=list)


class RequirementListResponse(BaseModel):
    items: list[RequirementSummary]
    total: int


class DecomposeResponse(BaseModel):
    """Result of AI requirement decomposition."""

    requirement: RequirementDetail
    model: str
    is_fallback: bool
    generated_at: datetime


class TaskUpdateRequest(BaseModel):
    """Payload for manual task updates.

    v0.26.0: status becomes optional and assignment/due-date fields are
    supported. Fields explicitly set to ``null`` clear the value; omitted
    fields are left untouched (exclude_unset semantics downstream).
    """

    status: TaskStatus | None = None
    assignee_id: UUID | None = None
    assignee_username: str | None = Field(default=None, max_length=64)
    due_date: date | None = None


class MyTaskItem(BaseModel):
    """A task assigned to the current user (cross-owner collaboration)."""

    id: UUID
    requirement_id: UUID
    requirement_title: str
    owner_username: str
    title: str
    status: TaskStatus
    priority: RequirementPriority
    due_date: date | None = None
    is_overdue: bool = False
    updated_at: datetime


class MyTaskListResponse(BaseModel):
    items: list[MyTaskItem]
    total: int


class DeploymentStepItem(BaseModel):
    """A single pipeline step execution record."""

    name: str
    status: StepStatus
    log: str = ""
    started_at: datetime | None = None
    finished_at: datetime | None = None


class DeploymentItem(BaseModel):
    """Serialized deployment summary."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    owner_id: UUID | None = None
    title: str
    requirement_id: UUID | None = None
    version: str | None = None
    review_id: UUID | None = None
    gate_summary: dict | None = None
    host_id: UUID | None = None
    environment: DeploymentEnv
    status: DeploymentStatus
    steps: list[DeploymentStepItem] = Field(default_factory=list)
    summary: str | None = None
    error_message: str | None = None
    created_at: datetime
    completed_at: datetime | None = None


class DeploymentListResponse(BaseModel):
    items: list[DeploymentItem]
    total: int


class DeploymentCreateRequest(BaseModel):
    """Payload to launch a deployment pipeline."""

    title: str | None = Field(default=None, max_length=255)
    requirement_id: UUID | None = None
    host_id: UUID | None = None
    environment: DeploymentEnv = "dev"
    version: str | None = Field(default=None, max_length=64)

    @field_validator("title")
    @classmethod
    def _reject_null_bytes(cls, value: str | None) -> str | None:
        return reject_null_bytes(value)


class GateCheckItem(BaseModel):
    """A single release-gate rule evaluation."""

    name: str
    status: str  # "pass" | "fail" | "warn" (warn = advisory, not blocking)
    detail: str = ""


class GateReport(BaseModel):
    """Structured release-gate report for a requirement."""

    requirement_id: str
    stage: PipelineStage
    passed: bool
    checks: list[GateCheckItem] = Field(default_factory=list)
    blockers: list[GateCheckItem] = Field(default_factory=list)
    latest_review: dict | None = None
    evaluated_at: str = ""


class AdvanceStageResponse(BaseModel):
    """Result of a pipeline stage advancement attempt."""

    advanced: bool
    stage: PipelineStage
    previous_stage: PipelineStage | None = None
    next_stage: PipelineStage | None = None
    reason: str = ""


class PipelineSubmitReviewResponse(BaseModel):
    """Result of submitting TDD artifacts to AI review from the pipeline."""

    review_id: UUID
    title: str
    status: str
    stage: PipelineStage


class PipelineSubmitPRRequest(BaseModel):
    """Payload for pushing TDD artifacts to GitHub as a pull request."""

    repo: str = Field(min_length=3, max_length=255)
    base_branch: str | None = Field(default=None, max_length=255)
    token: str | None = Field(default=None, max_length=512)


class PipelineSubmitPRResponse(BaseModel):
    """Result of pushing TDD artifacts to GitHub and opening a PR."""

    review_id: UUID
    repo: str
    branch: str
    pr_number: int
    pr_url: str
    files_committed: int
    title: str
    stage: PipelineStage


class PipelineReleaseRequest(BaseModel):
    """Payload for a gate-checked, versioned release."""

    environment: DeploymentEnv = "dev"
    host_id: UUID | None = None


class PipelineAutoFlowResponse(BaseModel):
    """Result of the full auto pipeline run (decompose + TDD + review submit)."""

    stage: PipelineStage
    requirement: RequirementDetail
    decomposed: bool = False
    tasks_processed: int = 0
    tasks_completed: int = 0
    tasks_failed: int = 0
    test_runs: list[dict] = Field(default_factory=list)
    review_id: UUID | None = None
    review_status: str | None = None
    notes: list[str] = Field(default_factory=list)


class RollbackResponse(BaseModel):
    """Result of rolling a deployment back to the previous release."""

    rolled_back_id: UUID
    new_deployment_id: UUID
    target_version: str
    new_status: str


class OpsOverviewData(BaseModel):
    """Aggregated platform telemetry for the ops dashboard."""

    reviews: dict = Field(default_factory=dict)
    issues: dict = Field(default_factory=dict)
    sdd: dict = Field(default_factory=dict)
    deployments: dict = Field(default_factory=dict)
    terminal: dict = Field(default_factory=dict)
    llm: dict = Field(default_factory=dict)
    recent_deployments: list[DeploymentItem] = Field(default_factory=list)


class OpsInsightResponse(BaseModel):
    """AI (or deterministic fallback) generated operational insight report."""

    report_markdown: str
    model: str
    is_fallback: bool
    generated_at: datetime


class NextStepItem(BaseModel):
    """v0.26.0 Trae-style「智能下一步」suggestion (deterministic rule engine)."""

    type: str  # decompose | task_* | pipeline_* | fix_issues | manual_review | release_pr | all_done
    title: str
    reason: str
    task_id: str | None = None
    task_order: int | None = None


class NextStepListResponse(BaseModel):
    items: list[NextStepItem]
    pipeline_stage: str
