"""Unified OpenAI-compatible structured LLM client with retries, cost tracking, and fallback."""

from __future__ import annotations

import asyncio
import json
import logging
import math
import time
from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Generic, Literal, TypeVar
from uuid import UUID
from weakref import WeakKeyDictionary

import httpx
from pydantic import BaseModel, ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import settings
from app.core.crypto import decrypt_secret
from app.db.base import utcnow
from app.llm.fallback import fallback_review_diff, generate_fallback_fix_code, generate_fallback_fix_prompt
from app.models.llm_provider import LLMProvider
from app.models.llm_usage import LLMUsageLog
from app.models.user import User
from app.prompts.code_review import build_code_review_messages
from app.prompts.fix_code_gen import LLMFixCodeOutput, build_fix_code_messages
from app.prompts.fix_prompt_gen import LLMFixPromptOutput, build_fix_prompt_messages
from app.schemas.review import LLMReviewOutput

logger = logging.getLogger(__name__)

T = TypeVar("T", bound=BaseModel)

LLMOperation = Literal[
    "code_review",
    "fix_prompt",
    "auto_fix",
    "chat",
    "sdd_decompose",
    "sdd_generate",
    "tdd_generate",
    "model_eval",
    "ops_insight",
    "prompt_evolution",
    "workspace_assist",
    "terminal_agent",
    "inline_complete",
    "project_brief",
    "project_qa",
    "project_knowledge",
]


class LLMQuotaExceededError(RuntimeError):
    """Raised when the caller's monthly token quota is spent and fallback is disabled."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.status_code = None
        self.attempts = 0
        self.last_error = message
        self.model = settings.LLM_MODEL
        self.latency_ms = 0


async def _check_monthly_quota(db: AsyncSession, user_id: UUID) -> tuple[bool, str]:
    """v0.25.0 quota gate: (False, "") when unlimited or under quota, else (True, message)."""
    try:
        user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
        if user is None or user.monthly_token_quota is None:
            return False, ""
        month_start = utcnow().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        used = int(
            (
                await db.execute(
                    select(func.coalesce(func.sum(LLMUsageLog.total_tokens), 0)).where(
                        LLMUsageLog.user_id == user_id,
                        LLMUsageLog.created_at >= month_start,
                        LLMUsageLog.status != "quota_exceeded",
                    )
                )
            ).scalar_one()
            or 0
        )
        if used >= user.monthly_token_quota:
            return (
                True,
                f"本月 Token 配额已用尽（已用 {used} / 配额 {user.monthly_token_quota}），"
                "请联系管理员调整配额或等待下月自动重置",
            )
    except Exception:  # pragma: no cover - quota gate must never block on lookup errors
        logger.warning("Quota check failed for user %s; allowing invocation", user_id, exc_info=True)
    return False, ""


class LLMInvocationError(RuntimeError):
    """Raised when live LLM invocation fails after configured retries and fallback is disabled."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        attempts: int = 1,
        last_error: str = "",
        model: str = "",
        latency_ms: int = 0,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.attempts = attempts
        self.last_error = last_error or message
        self.model = model or settings.LLM_MODEL
        self.latency_ms = latency_ms


@dataclass(frozen=True)
class LLMStructuredResult(Generic[T]):
    """Structured result + usage telemetry returned by LLMClient.chat_structured."""

    data: T
    model: str
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    estimated_cost_usd: Decimal
    latency_ms: int
    is_fallback: bool
    status: Literal["success", "fallback", "error"]
    error_message: str | None = None


@dataclass(frozen=True)
class LLMTextResult:
    """Freeform text result + usage telemetry returned by LLMClient.chat_text."""

    content: str
    model: str
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    estimated_cost_usd: Decimal
    latency_ms: int
    is_fallback: bool
    status: Literal["success", "fallback", "error"]
    error_message: str | None = None


@dataclass(frozen=True)
class ProviderOverride:
    """Resolved BYOK provider credentials for a single LLM invocation."""

    name: str
    base_url: str
    api_key: str
    model: str
    input_cost_per_1m: float
    output_cost_per_1m: float


async def _resolve_active_provider(
    db: AsyncSession | None, user_id: UUID | None
) -> ProviderOverride | None:
    """Load the caller's active BYOK provider, if any.

    Returns None (falling back to global settings) when db/user_id are
    unavailable, the user has no active provider, or the lookup fails.
    """
    if db is None or user_id is None:
        return None
    try:
        row = (
            await db.execute(
                select(LLMProvider).where(
                    LLMProvider.owner_id == user_id, LLMProvider.is_active
                )
            )
        ).scalar_one_or_none()
    except Exception:  # pragma: no cover - defensive lookup guard
        logger.warning("BYOK provider lookup failed; using global LLM settings", exc_info=True)
        return None
    if row is None or not row.model.strip() or not row.base_url.strip():
        return None
    return provider_from_row(row)


def provider_from_row(row: LLMProvider) -> ProviderOverride:
    return ProviderOverride(
        name=row.name,
        base_url=row.base_url.strip(),
        api_key=decrypt_secret(row.api_key_cipher or ""),
        model=row.model.strip(),
        input_cost_per_1m=float(row.input_cost_per_1m or 0.0),
        output_cost_per_1m=float(row.output_cost_per_1m or 0.0),
    )


async def resolve_provider_by_id(
    db: AsyncSession,
    user_id: UUID,
    provider_id: UUID,
) -> ProviderOverride | None:
    """Resolve a specific BYOK provider strictly scoped to the calling user."""
    row = (
        await db.execute(
            select(LLMProvider).where(
                LLMProvider.id == provider_id,
                LLMProvider.owner_id == user_id,
            )
        )
    ).scalar_one_or_none()
    if row is None or not row.model.strip() or not row.base_url.strip():
        return None
    return provider_from_row(row)


_SHARED_HTTP_CLIENTS: WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[float, httpx.AsyncClient]
] = WeakKeyDictionary()


def _get_shared_http_client(timeout_seconds: float) -> httpx.AsyncClient:
    """Reuse a keep-alive httpx.AsyncClient per (event loop, timeout) to eliminate repeat TLS handshakes."""
    loop = asyncio.get_running_loop()
    bucket = _SHARED_HTTP_CLIENTS.get(loop)
    if bucket is None:
        bucket = {}
        _SHARED_HTTP_CLIENTS[loop] = bucket
    client = bucket.get(timeout_seconds)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout_seconds),
            limits=httpx.Limits(
                max_connections=40,
                max_keepalive_connections=20,
                keepalive_expiry=60.0,
            ),
        )
        bucket[timeout_seconds] = client
    return client


async def resolve_active_provider(
    session_factory: async_sessionmaker[AsyncSession] | None, user_id: UUID | None
) -> ProviderOverride | None:
    """Resolve the caller's active BYOK provider via a short-lived session.

    Background runners must not hold a live db session across the external LLM
    HTTP call, so they resolve the provider up-front with this helper and pass
    it to the client as ``provider_override``.
    """
    if session_factory is None or user_id is None:
        return None
    try:
        async with session_factory() as session:
            return await _resolve_active_provider(session, user_id)
    except Exception:  # pragma: no cover - defensive lookup guard
        logger.warning("BYOK provider lookup failed; using global LLM settings", exc_info=True)
        return None


def _compute_cost_usd(
    prompt_tokens: int,
    completion_tokens: int,
    *,
    input_rate: Decimal | None = None,
    output_rate: Decimal | None = None,
) -> Decimal:
    ir = input_rate if input_rate is not None else Decimal(str(settings.LLM_INPUT_COST_PER_1M))
    orate = output_rate if output_rate is not None else Decimal(str(settings.LLM_OUTPUT_COST_PER_1M))
    cost = (
        (Decimal(prompt_tokens) / Decimal(1_000_000)) * ir
        + (Decimal(completion_tokens) / Decimal(1_000_000)) * orate
    )
    return cost.quantize(Decimal("0.000001"))


def _coerce_token_count(raw_value: Any, fallback: int) -> int:
    """Defensively coerce an LLM usage token field to a positive integer."""
    if isinstance(raw_value, bool) or raw_value is None:
        return fallback
    if isinstance(raw_value, int):
        return raw_value if raw_value > 0 else fallback
    if isinstance(raw_value, float):
        if not math.isfinite(raw_value):
            return fallback
        coerced = int(raw_value)
        return coerced if coerced > 0 else fallback
    if isinstance(raw_value, str):
        try:
            coerced = int(raw_value.strip())
        except ValueError:
            return fallback
        return coerced if coerced > 0 else fallback
    return fallback


def _extract_json_dict(raw_content: str) -> dict[str, Any]:
    text = raw_content.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        text = "\n".join(lines).strip()

    try:
        parsed: Any = json.loads(text)
    except json.JSONDecodeError as first_err:
        decoder = json.JSONDecoder()
        pos = text.find("{")
        parsed = None
        while pos != -1:
            try:
                candidate, _ = decoder.raw_decode(text, pos)
                if isinstance(candidate, dict):
                    parsed = candidate
                    break
            except json.JSONDecodeError:
                pass
            pos = text.find("{", pos + 1)
        if parsed is None:
            raise first_err

    if not isinstance(parsed, dict):
        raise ValueError("LLM response JSON must be an object")

    # Normalize case-insensitive enum strings for robustness
    if isinstance(parsed.get("verdict"), str):
        parsed["verdict"] = parsed["verdict"].strip().lower()
    if isinstance(parsed.get("issues"), list):
        for item in parsed["issues"]:
            if isinstance(item, dict):
                if isinstance(item.get("severity"), str):
                    item["severity"] = item["severity"].strip().lower()
                if isinstance(item.get("category"), str):
                    item["category"] = item["category"].strip().lower()
    return parsed


def _request_headers(api_key: str) -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return headers


def _heuristic_prompt_chars(messages: list[dict]) -> int:
    """Rough prompt size for token heuristics (multimodal content aware)."""
    total = 0
    for m in messages:
        content = m.get("content", "")
        if isinstance(content, str):
            total += len(content)
        elif isinstance(content, list):
            for part in content:
                if isinstance(part, dict):
                    text = part.get("text", "")
                    if isinstance(text, str):
                        total += len(text)
    return total


class LLMClient:
    """Unified OpenAI-compatible structured LLM client."""

    async def _record_usage_log(
        self,
        db: AsyncSession | None,
        *,
        user_id: UUID | None,
        review_id: UUID | None,
        issue_id: UUID | None,
        operation: LLMOperation,
        model: str,
        prompt_tokens: int,
        completion_tokens: int,
        total_tokens: int,
        estimated_cost_usd: Decimal,
        latency_ms: int,
        status: Literal["success", "fallback", "error", "quota_exceeded"],
        is_fallback: bool,
        error_message: str | None,
        swallow_errors: bool = False,
    ) -> None:
        if db is None:
            return
        try:
            log_row = LLMUsageLog(
                user_id=user_id,
                review_id=review_id,
                issue_id=issue_id,
                operation=operation,
                model=model[:128],
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=total_tokens,
                estimated_cost_usd=estimated_cost_usd,
                latency_ms=latency_ms,
                status=status,
                is_fallback=is_fallback,
                error_message=error_message[:1000] if error_message else None,
            )
            db.add(log_row)
            await db.commit()
        except Exception:  # pragma: no cover - defensive persistence guard
            logger.exception("Failed to persist LLMUsageLog for operation=%s", operation)
            try:
                await db.rollback()
            except Exception:
                pass
            if not swallow_errors:
                raise

    async def embed_texts(
        self,
        texts: list[str],
        *,
        db: AsyncSession | None = None,
        user_id: UUID | None = None,
    ) -> list[list[float]] | None:
        """Call the OpenAI-compatible /embeddings endpoint for RAG indexing.

        Returns None when embeddings are unavailable (no API key, empty
        ``LLM_EMBEDDING_MODEL``, a provider without /embeddings support, or
        any request failure) — callers must then degrade to keyword retrieval.
        Embeddings are cheap, so no retry loop and no usage logging here.
        """
        model = (settings.LLM_EMBEDDING_MODEL or "").strip()
        if not model or not texts:
            return None
        provider = await _resolve_active_provider(db, user_id)
        if provider is not None:
            api_key = provider.api_key
            base_url = provider.base_url
        else:
            api_key = (settings.LLM_API_KEY or "").strip()
            base_url = settings.LLM_BASE_URL
        if not api_key:
            return None

        endpoint = f"{base_url.rstrip('/')}/embeddings"
        timeout = httpx.Timeout(min(float(settings.LLM_TIMEOUT_SECONDS), 30.0))
        try:
            async with httpx.AsyncClient(timeout=timeout) as http_client:
                resp = await http_client.post(
                    endpoint,
                    headers=_request_headers(api_key),
                    json={"model": model, "input": list(texts)},
                )
                if resp.status_code != 200:
                    logger.info(
                        "Embedding request failed (HTTP %s, model %s); RAG uses keyword mode",
                        resp.status_code,
                        model,
                    )
                    return None
                data = resp.json().get("data") or []
                vectors: list[list[float]] = []
                for item in data:
                    vector = item.get("embedding") if isinstance(item, dict) else None
                    if (
                        not isinstance(vector, list)
                        or not vector
                        or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in vector)
                    ):
                        return None
                    vectors.append([float(v) for v in vector])
                if len(vectors) != len(texts):
                    return None
                return vectors
        except Exception as exc:  # noqa: BLE001 - any failure degrades to keyword mode
            logger.info("Embedding request error (%s); RAG uses keyword mode", exc)
            return None

    async def chat_structured(
        self,
        *,
        messages: list[dict[str, str]],
        response_model: type[T],
        fallback_fn: Callable[[], T],
        operation: LLMOperation,
        db: AsyncSession | None = None,
        user_id: UUID | None = None,
        review_id: UUID | None = None,
        issue_id: UUID | None = None,
        temperature: float = 0.1,
        fallback_on_error: bool = False,
        provider_override: ProviderOverride | None = None,
        max_output_tokens: int | None = None,
    ) -> LLMStructuredResult[T]:
        """Call OpenAI-compatible /chat/completions with retries, cost logging, and fallback."""
        provider = provider_override or await _resolve_active_provider(db, user_id)
        if provider is not None:
            api_key = provider.api_key
            resolved_base_url = provider.base_url
            resolved_model = provider.model
            input_rate = Decimal(str(provider.input_cost_per_1m))
            output_rate = Decimal(str(provider.output_cost_per_1m))
        else:
            api_key = (settings.LLM_API_KEY or "").strip()
            resolved_base_url = settings.LLM_BASE_URL
            resolved_model = settings.LLM_MODEL
            input_rate = None
            output_rate = None
        if not api_key and provider is None:
            t0 = time.perf_counter()
            data = fallback_fn()
            latency_ms = max(0, int((time.perf_counter() - t0) * 1000))
            res = LLMStructuredResult(
                data=data,
                model="deterministic-fallback",
                prompt_tokens=0,
                completion_tokens=0,
                total_tokens=0,
                estimated_cost_usd=Decimal("0.000000"),
                latency_ms=latency_ms,
                is_fallback=True,
                status="fallback",
                error_message=None,
            )
            await self._record_usage_log(
                db,
                user_id=user_id,
                review_id=review_id,
                issue_id=issue_id,
                operation=operation,
                model=res.model,
                prompt_tokens=0,
                completion_tokens=0,
                total_tokens=0,
                estimated_cost_usd=res.estimated_cost_usd,
                latency_ms=latency_ms,
                status="fallback",
                is_fallback=True,
                error_message=None,
                swallow_errors=fallback_on_error,
            )
            return res

        # v0.25.0 quota gate: stop metered invocations when the monthly quota
        # is spent. With fallback enabled the deterministic output is served
        # (logged as quota_exceeded); otherwise the caller gets a clean error.
        if db is not None and user_id is not None:
            quota_exceeded, quota_message = await _check_monthly_quota(db, user_id)
            if quota_exceeded:
                if fallback_on_error:
                    t0 = time.perf_counter()
                    data = fallback_fn()
                    latency_ms = max(0, int((time.perf_counter() - t0) * 1000))
                    res = LLMStructuredResult(
                        data=data,
                        model="deterministic-fallback",
                        prompt_tokens=0,
                        completion_tokens=0,
                        total_tokens=0,
                        estimated_cost_usd=Decimal("0.000000"),
                        latency_ms=latency_ms,
                        is_fallback=True,
                        status="fallback",
                        error_message=quota_message,
                    )
                    await self._record_usage_log(
                        db,
                        user_id=user_id,
                        review_id=review_id,
                        issue_id=issue_id,
                        operation=operation,
                        model=res.model,
                        prompt_tokens=0,
                        completion_tokens=0,
                        total_tokens=0,
                        estimated_cost_usd=res.estimated_cost_usd,
                        latency_ms=latency_ms,
                        status="quota_exceeded",
                        is_fallback=True,
                        error_message=quota_message,
                        swallow_errors=True,
                    )
                    return res
                raise LLMQuotaExceededError(quota_message)

        endpoint = f"{resolved_base_url.rstrip('/')}/chat/completions"
        max_retries = 0 if max_output_tokens else max(0, int(settings.LLM_MAX_RETRIES))
        total_attempts = max_retries + 1
        timeout_seconds = float(settings.LLM_TIMEOUT_SECONDS)
        use_response_format = True

        t_start = time.perf_counter()
        last_error = "Unknown LLM invocation error"
        last_status_code: int | None = None
        attempts_made = 0

        http_client = _get_shared_http_client(timeout_seconds)
        for attempt in range(total_attempts):
            attempts_made = attempt + 1
            payload: dict[str, Any] = {
                "model": resolved_model,
                "messages": messages,
                "temperature": temperature,
            }
            if use_response_format:
                payload["response_format"] = {"type": "json_object"}
            if max_output_tokens:
                payload["max_tokens"] = max_output_tokens

            try:
                resp = await http_client.post(
                    endpoint,
                    headers=_request_headers(api_key),
                    json=payload,
                )
                if (
                    resp.status_code == 400
                    and not max_output_tokens
                    and use_response_format
                    and "response_format" in resp.text.lower()
                ):
                    use_response_format = False
                    payload_without_rf = dict(payload)
                    payload_without_rf.pop("response_format", None)
                    resp = await http_client.post(
                        endpoint,
                        headers=_request_headers(api_key),
                        json=payload_without_rf,
                    )
                last_status_code = resp.status_code

                if resp.status_code in (401, 403):
                    last_error = f"LLM authentication failed (HTTP {resp.status_code})"
                    break

                if resp.status_code == 429 or resp.status_code >= 500:
                    last_error = f"LLM HTTP {resp.status_code}: {resp.text[:300]}"
                    if attempt < total_attempts - 1:
                        await asyncio.sleep(0.5 * (2**attempt))
                        continue
                    break

                if resp.status_code >= 400:
                    last_error = f"LLM HTTP {resp.status_code}: {resp.text[:300]}"
                    break

                body = resp.json()
                if not isinstance(body, dict):
                    raise ValueError("LLM response JSON body must be an object")
                choices = body.get("choices")
                if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
                    raise ValueError("LLM response missing choices[0]")
                message_obj = choices[0].get("message")
                if not isinstance(message_obj, dict):
                    raise ValueError("LLM response choices[0].message must be an object")
                raw_content = message_obj.get("content")
                if not isinstance(raw_content, str) or not raw_content.strip():
                    raise ValueError("LLM response missing message.content")

                parsed_dict = _extract_json_dict(raw_content)
                validated = response_model.model_validate(parsed_dict)

                usage_raw = body.get("usage")
                if usage_raw is not None and not isinstance(usage_raw, dict):
                    raise ValueError("LLM response usage must be an object")
                usage: dict[str, Any] = usage_raw if isinstance(usage_raw, dict) else {}

                heuristic_prompt = max(1, _heuristic_prompt_chars(messages) // 4)
                heuristic_completion = max(1, len(raw_content) // 4)
                prompt_tokens = _coerce_token_count(usage.get("prompt_tokens"), heuristic_prompt)
                completion_tokens = _coerce_token_count(
                    usage.get("completion_tokens"), heuristic_completion
                )
                total_tokens = _coerce_token_count(
                    usage.get("total_tokens"), prompt_tokens + completion_tokens
                )
                cost_usd = _compute_cost_usd(
                    prompt_tokens,
                    completion_tokens,
                    input_rate=input_rate,
                    output_rate=output_rate,
                )
                latency_ms = max(0, int((time.perf_counter() - t_start) * 1000))
                model_name = str(body.get("model") or resolved_model)

                res = LLMStructuredResult(
                    data=validated,
                    model=model_name,
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    total_tokens=total_tokens,
                    estimated_cost_usd=cost_usd,
                    latency_ms=latency_ms,
                    is_fallback=False,
                    status="success",
                    error_message=None,
                )
                await self._record_usage_log(
                    db,
                    user_id=user_id,
                    review_id=review_id,
                    issue_id=issue_id,
                    operation=operation,
                    model=model_name,
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    total_tokens=total_tokens,
                    estimated_cost_usd=cost_usd,
                    latency_ms=latency_ms,
                    status="success",
                    is_fallback=False,
                    error_message=None,
                    swallow_errors=fallback_on_error,
                )
                return res

            except (
                httpx.TimeoutException,
                httpx.RequestError,
                json.JSONDecodeError,
                ValidationError,
                ValueError,
            ) as exc:
                last_error = f"{type(exc).__name__}: {exc}"
                if attempt < total_attempts - 1:
                    await asyncio.sleep(0.5 * (2**attempt))
                    continue
                break

        latency_ms = max(0, int((time.perf_counter() - t_start) * 1000))

        if fallback_on_error:
            logger.warning(
                "LLM operation=%s failed (%s); falling back to deterministic generator",
                operation,
                last_error,
            )
            data = fallback_fn()
            res = LLMStructuredResult(
                data=data,
                model="deterministic-fallback",
                prompt_tokens=0,
                completion_tokens=0,
                total_tokens=0,
                estimated_cost_usd=Decimal("0.000000"),
                latency_ms=latency_ms,
                is_fallback=True,
                status="fallback",
                error_message=last_error,
            )
            await self._record_usage_log(
                db,
                user_id=user_id,
                review_id=review_id,
                issue_id=issue_id,
                operation=operation,
                model="deterministic-fallback",
                prompt_tokens=0,
                completion_tokens=0,
                total_tokens=0,
                estimated_cost_usd=Decimal("0.000000"),
                latency_ms=latency_ms,
                status="fallback",
                is_fallback=True,
                error_message=last_error,
                swallow_errors=True,
            )
            return res

        await self._record_usage_log(
            db,
            user_id=user_id,
            review_id=review_id,
            issue_id=issue_id,
            operation=operation,
            model=resolved_model,
            prompt_tokens=0,
            completion_tokens=0,
            total_tokens=0,
            estimated_cost_usd=Decimal("0.000000"),
            latency_ms=latency_ms,
            status="error",
            is_fallback=False,
            error_message=last_error,
            swallow_errors=False,
        )
        raise LLMInvocationError(
            last_error,
            status_code=last_status_code,
            attempts=attempts_made,
            last_error=last_error,
            model=resolved_model,
            latency_ms=latency_ms,
        )

    async def chat_text(
        self,
        *,
        messages: list[dict],
        fallback_fn: Callable[[], str],
        operation: LLMOperation,
        db: AsyncSession | None = None,
        user_id: UUID | None = None,
        review_id: UUID | None = None,
        issue_id: UUID | None = None,
        temperature: float = 0.4,
    ) -> LLMTextResult:
        """Call OpenAI-compatible /chat/completions returning freeform text.

        Identical retry/telemetry contract to chat_structured, but the reply is
        returned verbatim (no JSON parsing) and LLM failures ALWAYS fall back to
        the deterministic generator so chat endpoints never surface a 500.
        """
        provider = await _resolve_active_provider(db, user_id)
        if provider is not None:
            api_key = provider.api_key
            resolved_base_url = provider.base_url
            resolved_model = provider.model
            input_rate = Decimal(str(provider.input_cost_per_1m))
            output_rate = Decimal(str(provider.output_cost_per_1m))
        else:
            api_key = (settings.LLM_API_KEY or "").strip()
            resolved_base_url = settings.LLM_BASE_URL
            resolved_model = settings.LLM_MODEL
            input_rate = None
            output_rate = None

        def _fallback_result(
            latency_ms: int,
            error_message: str | None,
        ) -> LLMTextResult:
            return LLMTextResult(
                content=fallback_fn(),
                model="deterministic-fallback",
                prompt_tokens=0,
                completion_tokens=0,
                total_tokens=0,
                estimated_cost_usd=Decimal("0.000000"),
                latency_ms=latency_ms,
                is_fallback=True,
                status="fallback",
                error_message=error_message,
            )

        if not api_key and provider is None:
            t0 = time.perf_counter()
            res = _fallback_result(max(0, int((time.perf_counter() - t0) * 1000)), None)
            await self._record_usage_log(
                db,
                user_id=user_id,
                review_id=review_id,
                issue_id=issue_id,
                operation=operation,
                model=res.model,
                prompt_tokens=0,
                completion_tokens=0,
                total_tokens=0,
                estimated_cost_usd=res.estimated_cost_usd,
                latency_ms=res.latency_ms,
                status="fallback",
                is_fallback=True,
                error_message=None,
                swallow_errors=True,
            )
            return res

        endpoint = f"{resolved_base_url.rstrip('/')}/chat/completions"
        max_retries = max(0, int(settings.LLM_MAX_RETRIES))
        total_attempts = max_retries + 1
        timeout_seconds = float(settings.LLM_TIMEOUT_SECONDS)

        t_start = time.perf_counter()
        last_error = "Unknown LLM invocation error"

        http_client = _get_shared_http_client(timeout_seconds)
        for attempt in range(total_attempts):
            attempts_made = attempt + 1
            payload: dict[str, Any] = {
                "model": resolved_model,
                "messages": messages,
                "temperature": temperature,
            }
            try:
                resp = await http_client.post(
                    endpoint,
                    headers=_request_headers(api_key),
                    json=payload,
                )

                if resp.status_code == 429 or resp.status_code >= 500:
                    last_error = f"LLM HTTP {resp.status_code}: {resp.text[:300]}"
                    if attempt < total_attempts - 1:
                        await asyncio.sleep(0.5 * (2**attempt))
                        continue
                    break

                if resp.status_code >= 400:
                    last_error = f"LLM HTTP {resp.status_code}: {resp.text[:300]}"
                    break

                body = resp.json()
                if not isinstance(body, dict):
                    raise ValueError("LLM response JSON body must be an object")
                choices = body.get("choices")
                if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
                    raise ValueError("LLM response missing choices[0]")
                message_obj = choices[0].get("message")
                if not isinstance(message_obj, dict):
                    raise ValueError("LLM response choices[0].message must be an object")
                raw_content = message_obj.get("content")
                if not isinstance(raw_content, str) or not raw_content.strip():
                    raise ValueError("LLM response missing message.content")

                usage_raw = body.get("usage")
                usage: dict[str, Any] = usage_raw if isinstance(usage_raw, dict) else {}

                heuristic_prompt = max(1, _heuristic_prompt_chars(messages) // 4)
                heuristic_completion = max(1, len(raw_content) // 4)
                prompt_tokens = _coerce_token_count(usage.get("prompt_tokens"), heuristic_prompt)
                completion_tokens = _coerce_token_count(
                    usage.get("completion_tokens"), heuristic_completion
                )
                total_tokens = _coerce_token_count(
                    usage.get("total_tokens"), prompt_tokens + completion_tokens
                )
                cost_usd = _compute_cost_usd(
                    prompt_tokens,
                    completion_tokens,
                    input_rate=input_rate,
                    output_rate=output_rate,
                )
                latency_ms = max(0, int((time.perf_counter() - t_start) * 1000))
                model_name = str(body.get("model") or resolved_model)

                res = LLMTextResult(
                    content=raw_content,
                    model=model_name,
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    total_tokens=total_tokens,
                    estimated_cost_usd=cost_usd,
                    latency_ms=latency_ms,
                    is_fallback=False,
                    status="success",
                    error_message=None,
                )
                await self._record_usage_log(
                    db,
                    user_id=user_id,
                    review_id=review_id,
                    issue_id=issue_id,
                    operation=operation,
                    model=model_name,
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    total_tokens=total_tokens,
                    estimated_cost_usd=cost_usd,
                    latency_ms=latency_ms,
                    status="success",
                    is_fallback=False,
                    error_message=None,
                    swallow_errors=True,
                )
                return res

            except (
                httpx.TimeoutException,
                httpx.RequestError,
                json.JSONDecodeError,
                ValidationError,
                ValueError,
            ) as exc:
                last_error = f"{type(exc).__name__}: {exc}"
                if attempt < total_attempts - 1:
                    await asyncio.sleep(0.5 * (2**attempt))
                    continue
                break

        latency_ms = max(0, int((time.perf_counter() - t_start) * 1000))
        logger.warning(
            "LLM operation=%s failed (%s); falling back to deterministic generator",
            operation,
            last_error,
        )
        res = _fallback_result(latency_ms, last_error)
        await self._record_usage_log(
            db,
            user_id=user_id,
            review_id=review_id,
            issue_id=issue_id,
            operation=operation,
            model="deterministic-fallback",
            prompt_tokens=0,
            completion_tokens=0,
            total_tokens=0,
            estimated_cost_usd=Decimal("0.000000"),
            latency_ms=latency_ms,
            status="fallback",
            is_fallback=True,
            error_message=last_error,
            swallow_errors=True,
        )
        return res

    async def review_code(
        self,
        diff_text: str,
        *,
        title: str | None = None,
        repo_name: str | None = None,
        branch: str | None = None,
        preprocessing_notes: list[str] | None = None,
        diff_truncated: bool = False,
        knowledge_context: str = "",
        db: AsyncSession | None = None,
        user_id: UUID | None = None,
        review_id: UUID | None = None,
        fallback_on_error: bool = False,
        provider_override: ProviderOverride | None = None,
    ) -> LLMStructuredResult[LLMReviewOutput]:
        """Run structured AI code review (or deterministic fallback when LLM_API_KEY is unset)."""
        messages = build_code_review_messages(
            diff_text,
            title=title,
            repo_name=repo_name,
            branch=branch,
            preprocessing_notes=preprocessing_notes,
            diff_truncated=diff_truncated,
            knowledge_context=knowledge_context,
        )
        return await self.chat_structured(
            messages=messages,
            response_model=LLMReviewOutput,
            fallback_fn=lambda: fallback_review_diff(diff_text, diff_truncated=diff_truncated),
            operation="code_review",
            db=db,
            user_id=user_id,
            review_id=review_id,
            temperature=0.1,
            fallback_on_error=fallback_on_error,
            provider_override=provider_override,
        )

    async def generate_fix_prompt(
        self,
        *,
        title: str,
        severity: str,
        category: str,
        file_path: str,
        line_number: int | None,
        evidence_snippet: str,
        description: str,
        suggestion: str,
        needs_manual_confirmation: bool = False,
        review_title: str | None = None,
        repo_name: str | None = None,
        db: AsyncSession | None = None,
        user_id: UUID | None = None,
        review_id: UUID | None = None,
        issue_id: UUID | None = None,
    ) -> LLMStructuredResult[LLMFixPromptOutput]:
        """Generate structured remediation prompt with guaranteed deterministic fallback on error."""
        messages = build_fix_prompt_messages(
            title=title,
            severity=severity,
            category=category,
            file_path=file_path,
            line_number=line_number,
            evidence_snippet=evidence_snippet,
            description=description,
            suggestion=suggestion,
            needs_manual_confirmation=needs_manual_confirmation,
            review_title=review_title,
            repo_name=repo_name,
        )
        return await self.chat_structured(
            messages=messages,
            response_model=LLMFixPromptOutput,
            fallback_fn=lambda: generate_fallback_fix_prompt(
                title=title,
                severity=severity,
                category=category,
                file_path=file_path,
                line_number=line_number,
                evidence_snippet=evidence_snippet,
                description=description,
                suggestion=suggestion,
                needs_manual_confirmation=needs_manual_confirmation,
                review_title=review_title,
                repo_name=repo_name,
            ),
            operation="fix_prompt",
            db=db,
            user_id=user_id,
            review_id=review_id,
            issue_id=issue_id,
            temperature=0.2,
            fallback_on_error=True,
        )

    async def fix_code(
        self,
        *,
        title: str,
        severity: str,
        category: str,
        file_path: str,
        line_number: int | None,
        description: str,
        suggestion: str,
        language: str,
        full_file_mode: bool,
        context_code: str,
        db: AsyncSession | None = None,
        user_id: UUID | None = None,
        review_id: UUID | None = None,
        issue_id: UUID | None = None,
        provider_override: ProviderOverride | None = None,
    ) -> LLMStructuredResult[LLMFixCodeOutput]:
        """Generate a corrected code patch for one issue with deterministic fallback."""
        messages = build_fix_code_messages(
            title=title,
            severity=severity,
            category=category,
            file_path=file_path,
            line_number=line_number,
            description=description,
            suggestion=suggestion,
            language=language,
            full_file_mode=full_file_mode,
            context_code=context_code,
        )
        return await self.chat_structured(
            messages=messages,
            response_model=LLMFixCodeOutput,
            fallback_fn=lambda: generate_fallback_fix_code(
                title=title,
                severity=severity,
                file_path=file_path,
                line_number=line_number,
                description=description,
                suggestion=suggestion,
                language=language,
                full_file_mode=full_file_mode,
                context_code=context_code,
            ),
            operation="auto_fix",
            db=db,
            user_id=user_id,
            review_id=review_id,
            issue_id=issue_id,
            temperature=0.1,
            fallback_on_error=True,
            provider_override=provider_override,
        )


llm = LLMClient()
