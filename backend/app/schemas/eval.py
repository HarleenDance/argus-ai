"""Model arena contracts: golden eval cases, arena runs, leaderboard."""

from __future__ import annotations

from pydantic import BaseModel, Field, field_validator

from app.schemas.review import LLMReviewOutput, VerificationOptions
from app.schemas.validators import reject_null_bytes

EVAL_PIPELINES = ("sdd", "tests", "impl", "review")


class EvalCaseItem(BaseModel):
    id: str
    pipeline: str
    name: str
    input_text: str
    expected_text: str
    quality: str
    source_type: str
    source_id: str
    confirmed: bool
    created_at: str
    updated_at: str


class EvalCaseListResponse(BaseModel):
    items: list[EvalCaseItem]
    total: int


class EvalCaseConfirmRequest(BaseModel):
    reviewed_output: LLMReviewOutput | None = None
    confirmed: bool


class EvalProviderRequest(BaseModel):
    """BYOK provider override for one arena run (test a different model)."""

    base_url: str = Field(..., min_length=1)
    api_key: str = Field(..., min_length=1)
    model: str = Field(..., min_length=1)


class EvalRunCreateRequest(BaseModel):
    verification: VerificationOptions | None = None
    pipeline: str = Field(..., min_length=1)
    provider: EvalProviderRequest | None = None
    include_unconfirmed: bool = False
    max_cases: int = Field(default=20, ge=1, le=50)

    @field_validator("pipeline")
    @classmethod
    def _validate_pipeline(cls, value: str) -> str:
        value = reject_null_bytes(value).strip()
        if value not in EVAL_PIPELINES:
            raise ValueError(f"pipeline must be one of {EVAL_PIPELINES}")
        return value


class EvalCaseResultItem(BaseModel):
    verification_status: str | None = None
    counts: dict[str, int] | None = None
    confirmed: bool = False
    tokens: int = 0
    estimated_usd: float = 0
    case_id: str
    name: str
    passed: bool
    detail: str
    model: str = ""
    is_fallback: bool = False
    duration_ms: int = 0


class EvalRunItem(BaseModel):
    comparison: dict | None = None
    review_metrics: dict | None = None
    id: str
    pipeline: str
    model_used: str
    is_fallback: bool
    total: int
    passed: int
    pass_rate: float
    status: str
    results: list[EvalCaseResultItem] = Field(default_factory=list)
    duration_ms: int
    created_at: str


class EvalRunListResponse(BaseModel):
    items: list[EvalRunItem]
    total: int


class EvalLeaderboardEntry(BaseModel):
    model: str
    is_fallback: bool
    runs: int
    avg_pass_rate: float
    best_pass_rate: float
    total_cases: int
    avg_duration_ms: int


class EvalLeaderboardResponse(BaseModel):
    items: list[EvalLeaderboardEntry]


class EvalPipelineStat(BaseModel):
    pipeline: str
    total: int
    confirmed: int


class EvalStatsResponse(BaseModel):
    cases_total: int
    cases_confirmed: int
    runs_total: int
    by_pipeline: list[EvalPipelineStat]
