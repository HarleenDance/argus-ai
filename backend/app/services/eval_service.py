"""Golden eval case harvesting, human confirmation, and model arena execution.

Golden cases are sedimented from real pipeline usage (task tests all green with
coverage met, completed reviews, finished decompositions). Owners confirm them,
then the arena re-runs the same pipeline prompt across providers and judges the
outputs with deterministic rules (sandbox execution for TDD pairs, structural
rules for decompose/review) to produce a model leaderboard.
"""

from __future__ import annotations

import json
import logging
import time
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.services.review_metrics import decisions, measure
from app.services.verification import Verification
from app.llm.client import ProviderOverride, llm
from app.llm.fallback import (
    fallback_decompose_requirement,
    fallback_generate_code,
    fallback_generate_tests,
    fallback_review_diff,
)
from app.models.eval import EvalCase, EvalRun
from app.prompts.code_review import build_code_review_messages
from app.prompts.sdd_decompose import LLMDecomposeOutput, build_decompose_messages
from app.prompts.tdd_generate import (
    LLMCodeGenOutput,
    LLMTestGenOutput,
    build_code_gen_messages,
    build_test_gen_messages,
)
from app.schemas.review import LLMReviewOutput
from app.services.sandbox_service import run_tdd_suite
from app.services.tdd_runner import run_static_tests

logger = logging.getLogger(__name__)

EVAL_PIPELINES = ("sdd", "tests", "impl", "review")
DEFAULT_MAX_CASES = 20


# ---------------------------------------------------------------------------
# Harvesting
# ---------------------------------------------------------------------------


async def harvest_case(
    db: AsyncSession,
    *,
    owner_id: UUID | None,
    pipeline: str,
    name: str,
    input_text: str,
    expected_text: str,
    source_type: str,
    source_id: str,
    quality: str = "golden",
) -> EvalCase | None:
    """Upsert a golden case keyed by (pipeline, source_type, source_id).

    A re-harvest of the same source replaces input/expected and clears the
    confirmed flag (the new output needs re-review before entering the arena).
    """
    if pipeline not in EVAL_PIPELINES:
        return None
    row = (
        await db.execute(
            select(EvalCase).where(
                EvalCase.pipeline == pipeline,
                EvalCase.source_type == source_type,
                EvalCase.source_id == source_id,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        row = EvalCase(
            owner_id=owner_id,
            pipeline=pipeline,
            name=name[:255],
            input_text=input_text,
            expected_text=expected_text,
            quality=quality,
            source_type=source_type,
            source_id=source_id,
        )
        db.add(row)
    else:
        row.name = name[:255]
        row.input_text = input_text
        row.expected_text = expected_text
        row.quality = quality
        row.confirmed = False
    await db.commit()
    await db.refresh(row)
    return row


async def confirm_case(db: AsyncSession, case: EvalCase, confirmed: bool) -> EvalCase:
    case.confirmed = confirmed
    await db.commit()
    await db.refresh(case)
    return case


async def list_cases(
    db: AsyncSession,
    *,
    owner_id: UUID,
    pipeline: str | None = None,
    quality: str | None = None,
    confirmed: bool | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[EvalCase]:
    stmt = select(EvalCase).where(EvalCase.owner_id == owner_id)
    if pipeline:
        stmt = stmt.where(EvalCase.pipeline == pipeline)
    if quality:
        stmt = stmt.where(EvalCase.quality == quality)
    if confirmed is not None:
        stmt = stmt.where(EvalCase.confirmed == confirmed)
    stmt = stmt.order_by(EvalCase.created_at.desc()).limit(limit).offset(offset)
    return list((await db.execute(stmt)).scalars().all())


# ---------------------------------------------------------------------------
# Arena execution
# ---------------------------------------------------------------------------


def _parse_case_input(case: EvalCase) -> dict:
    try:
        data = json.loads(case.input_text)
    except (json.JSONDecodeError, TypeError):
        return {}
    return data if isinstance(data, dict) else {}


async def _run_sandbox_or_static(test_code: str, implementation_code: str, language: str) -> tuple[bool, str]:
    """Judge a TDD pair via real sandbox execution, degrading to static checks."""
    if not (implementation_code or "").strip() or not (test_code or "").strip():
        return False, "empty test or implementation code"
    if language.lower() in ("python", "py"):
        res = await run_tdd_suite(test_code, implementation_code, user_id=None)
        if res.mode == "blocked":
            return False, f"sandbox blocked ({res.reason})"
        if res.mode == "executed":
            return res.status == "passed", f"sandbox {res.status} ({res.reason or 'ok'})"
        static = run_static_tests(
            test_code=test_code,
            implementation_code=implementation_code,
            language=language,
        )
        return static.status == "passed", f"static {static.status} (sandbox: {res.reason})"
    static = run_static_tests(
        test_code=test_code,
        implementation_code=implementation_code,
        language=language,
    )
    return static.status == "passed", f"static {static.status}"


def _judge_sdd(data: LLMDecomposeOutput, case: EvalCase) -> tuple[bool, str]:
    tasks = data.tasks or []
    if not tasks:
        return False, "no tasks decomposed"
    empty_titles = sum(1 for t in tasks if not (t.title or "").strip())
    with_criteria = sum(1 for t in tasks if (t.acceptance_criteria or []))
    if empty_titles:
        return False, f"{empty_titles}/{len(tasks)} tasks have empty titles"
    if with_criteria < max(1, int(len(tasks) * 0.6)):
        return False, f"only {with_criteria}/{len(tasks)} tasks carry acceptance criteria"
    return True, f"{len(tasks)} tasks, {with_criteria} with acceptance criteria"


def _judge_tests(test_code: str, case: EvalCase, language: str) -> tuple[bool, str]:
    if "def test_" not in (test_code or ""):
        return False, "generated code contains no pytest test functions"
    return True, "test functions present"  # sandbox verdict applied by caller


def _judge_review(data: LLMReviewOutput, case: EvalCase) -> tuple[bool, str]:
    try:
        expected = LLMReviewOutput.model_validate(json.loads(case.expected_text))
    except (json.JSONDecodeError, ValueError):
        return False, "golden expected output is unreadable"
    if data.verdict != expected.verdict:
        return False, f"verdict {data.verdict} != expected {expected.verdict}"
    if expected.issues:
        expected_categories = {i.category for i in expected.issues}
        matched = any(i.category in expected_categories for i in data.issues)
        if not matched:
            return False, "no issue matches any expected issue category"
        return True, f"verdict matches, {len(data.issues)} issue(s) with expected categories"
    if any(i.severity in ("critical", "high") for i in data.issues):
        return False, "false positive: critical/high issue on clean golden diff"
    return True, "verdict matches with no critical/high false positives"


async def _execute_case(
    db: AsyncSession,
    case: EvalCase,
    *,
    owner_id: UUID,
    provider_override: ProviderOverride | None,
    verification: dict | None = None,
    instructions: str = "",
) -> dict:
    """Re-run one golden case through the real pipeline prompt and judge it."""
    t0 = time.perf_counter()
    payload = _parse_case_input(case)
    result: dict = {
        "case_id": str(case.id),
        "name": case.name,
        "passed": False,
        "detail": "",
        "model": "",
        "is_fallback": False,
        "duration_ms": 0,
    }
    common = {
        "db": db,
        "user_id": owner_id,
        "provider_override": provider_override,
        "fallback_on_error": True,
    }
    try:
        if case.pipeline == "sdd":
            llm_res = await llm.chat_structured(
                messages=build_decompose_messages(
                    title=payload.get("title", ""),
                    description=payload.get("description", ""),
                    language=payload.get("language", "python"),
                    priority=payload.get("priority", "medium"),
                    knowledge_context="",
                ),
                response_model=LLMDecomposeOutput,
                fallback_fn=lambda: fallback_decompose_requirement(
                    title=payload.get("title", ""),
                    description=payload.get("description", ""),
                    language=payload.get("language", "python"),
                    priority=payload.get("priority", "medium"),
                ),
                operation="model_eval",
                temperature=0.2,
                **common,
            )
            passed, detail = _judge_sdd(llm_res.data, case)
        elif case.pipeline == "tests":
            llm_res = await llm.chat_structured(
                messages=build_test_gen_messages(
                    task_title=payload.get("task_title", ""),
                    task_description=payload.get("task_description", ""),
                    acceptance_criteria=[str(c) for c in payload.get("acceptance_criteria", [])],
                    language=payload.get("language", "python"),
                    requirement_title=payload.get("requirement_title", ""),
                    knowledge_context="",
                ),
                response_model=LLMTestGenOutput,
                fallback_fn=lambda: fallback_generate_tests(
                    task_title=payload.get("task_title", ""),
                    task_description=payload.get("task_description", ""),
                    acceptance_criteria=[str(c) for c in payload.get("acceptance_criteria", [])],
                    language=payload.get("language", "python"),
                    requirement_title=payload.get("requirement_title", ""),
                ),
                operation="model_eval",
                temperature=0.2,
                **common,
            )
            structural_ok, detail = _judge_tests(llm_res.data.test_code, case, payload.get("language", "python"))
            if structural_ok:
                # Real judge: the generated tests must pass against the golden
                # implementation sedimented when the task went green.
                sandbox_ok, sandbox_detail = await _run_sandbox_or_static(
                    llm_res.data.test_code, case.expected_text, payload.get("language", "python")
                )
                passed, detail = sandbox_ok, f"{detail}; {sandbox_detail}"
            else:
                passed = False
        elif case.pipeline == "impl":
            llm_res = await llm.chat_structured(
                messages=build_code_gen_messages(
                    task_title=payload.get("task_title", ""),
                    task_description=payload.get("task_description", ""),
                    acceptance_criteria=[str(c) for c in payload.get("acceptance_criteria", [])],
                    language=payload.get("language", "python"),
                    requirement_title=payload.get("requirement_title", ""),
                    test_code=payload.get("test_code", ""),
                    knowledge_context="",
                ),
                response_model=LLMCodeGenOutput,
                fallback_fn=lambda: fallback_generate_code(
                    task_title=payload.get("task_title", ""),
                    task_description=payload.get("task_description", ""),
                    acceptance_criteria=[str(c) for c in payload.get("acceptance_criteria", [])],
                    language=payload.get("language", "python"),
                    requirement_title=payload.get("requirement_title", ""),
                    test_code=payload.get("test_code", ""),
                ),
                operation="model_eval",
                temperature=0.2,
                **common,
            )
            # Real judge: the generated implementation must pass the golden
            # tests captured at harvest time.
            passed, detail = await _run_sandbox_or_static(
                payload.get("test_code", ""), llm_res.data.implementation_code, payload.get("language", "python")
            )
        else:  # review
            llm_res = await llm.chat_structured(
                messages=build_code_review_messages(
                    payload.get("diff", ""),
                    title=payload.get("title"),
                    repo_name=payload.get("repo_name"),
                    branch=payload.get("branch"),
                    diff_truncated=bool(payload.get("diff_truncated")),
                    knowledge_context=instructions,
                ),
                response_model=LLMReviewOutput,
                fallback_fn=lambda: fallback_review_diff(payload.get("diff", "")),
                operation="model_eval",
                temperature=0.1,
                **common,
            )
            expected = LLMReviewOutput.model_validate_json(case.expected_text)
            prediction = llm_res.data
            verification_cost = 0.0
            verification_tokens = 0
            checked = {}
            if verification:
                result.update(paired=True, baseline={
                    "counts": measure(prediction, expected),
                    "tokens": llm_res.total_tokens, "estimated_usd": float(llm_res.estimated_cost_usd),
                    "duration_ms": int((time.perf_counter() - t0) * 1000),
                })
                job = Verification(db, owner_id, None, verification, provider_override)
                prediction = await job.run(llm_res, payload.get("diff", ""),
                                           truncated=bool(payload.get("diff_truncated")), repo=payload.get("repo_name"))
                result["verification_status"] = job.trace["status"]
                verification_tokens = job.trace["tokens"]
                verification_cost = job.trace["estimated_usd"]
                checked = decisions(job.trace, expected)
            passed, detail = _judge_review(prediction, case)
            result.update(
                counts={**measure(prediction, expected), **checked},
                confirmed=case.confirmed,
                tokens=getattr(llm_res, "total_tokens", 0) + verification_tokens,
                estimated_usd=float(getattr(llm_res, "estimated_cost_usd", 0)) + verification_cost,
            )
        result["passed"] = passed
        result["detail"] = detail[:1000]
        result["model"] = (llm_res.model or "")[:128]
        result["is_fallback"] = llm_res.is_fallback
    except Exception as exc:  # pragma: no cover - per-case resilience
        logger.warning("Arena case %s failed: %s", case.id, exc)
        result["detail"] = f"execution error: {type(exc).__name__}"
    result["duration_ms"] = max(0, int((time.perf_counter() - t0) * 1000))
    return result


async def run_arena(
    db: AsyncSession,
    *,
    owner_id: UUID,
    pipeline: str,
    provider: dict | None = None,
    include_unconfirmed: bool = False,
    max_cases: int = DEFAULT_MAX_CASES,
    verification: dict | None = None,
) -> EvalRun:
    """Execute the golden set of one pipeline and persist the EvalRun."""
    if pipeline not in EVAL_PIPELINES:
        raise ValueError(f"pipeline must be one of {EVAL_PIPELINES}")
    stmt = select(EvalCase).where(EvalCase.owner_id == owner_id, EvalCase.pipeline == pipeline)
    if not include_unconfirmed:
        stmt = stmt.where(EvalCase.confirmed.is_(True))
    cases = list((await db.execute(stmt.order_by(EvalCase.created_at.desc()).limit(max_cases))).scalars().all())
    if not cases:
        raise LookupError(
            "No eval cases available: confirm golden cases first (or pass include_unconfirmed)"
        )

    provider_override = None
    if verification:
        from app.llm.client import _resolve_active_provider
        provider_override = await _resolve_active_provider(db, owner_id)
    if provider:
        provider_override = ProviderOverride(
            name="arena-custom",
            base_url=provider["base_url"],
            api_key=provider["api_key"],
            model=provider["model"],
            input_cost_per_1m=0.0,
            output_cost_per_1m=0.0,
        )

    t0 = time.perf_counter()
    results: list[dict] = []
    for case in cases:
        results.append(
            await _execute_case(db, case, owner_id=owner_id, provider_override=provider_override, verification=verification)
        )

    total = len(results)
    passed = sum(1 for r in results if r["passed"])
    model_used = next((r["model"] for r in results if r["model"]), "unknown")
    is_fallback = all(r["is_fallback"] for r in results) if results else False
    status_value = "failed" if all(r["detail"].startswith("execution error") for r in results) else "completed"
    run = EvalRun(
        owner_id=owner_id,
        pipeline=pipeline,
        model_used=model_used,
        is_fallback=is_fallback,
        total=total,
        passed=passed,
        pass_rate=(passed / total) if total else 0.0,
        status=status_value,
        results=results,
        duration_ms=max(0, int((time.perf_counter() - t0) * 1000)),
    )
    db.add(run)
    await db.commit()
    await db.refresh(run)
    return run


async def list_runs(db: AsyncSession, *, owner_id: UUID, limit: int = 20) -> list[EvalRun]:
    stmt = (
        select(EvalRun)
        .where(EvalRun.owner_id == owner_id)
        .order_by(EvalRun.created_at.desc())
        .limit(limit)
    )
    return list((await db.execute(stmt)).scalars().all())


async def leaderboard(db: AsyncSession, *, owner_id: UUID) -> list[dict]:
    """Aggregate completed arena runs per model, ranked by average pass rate."""
    runs = list(
        (
            await db.execute(
                select(EvalRun).where(
                    EvalRun.owner_id == owner_id, EvalRun.status == "completed"
                )
            )
        )
        .scalars()
        .all()
    )
    grouped: dict[tuple[str, bool], list[EvalRun]] = {}
    for run in runs:
        grouped.setdefault((run.model_used, run.is_fallback), []).append(run)
    entries = []
    for (model, is_fallback), group in grouped.items():
        rates = [r.pass_rate for r in group]
        entries.append(
            {
                "model": model,
                "is_fallback": is_fallback,
                "runs": len(group),
                "avg_pass_rate": round(sum(rates) / len(rates) * 100, 1),
                "best_pass_rate": round(max(rates) * 100, 1),
                "total_cases": sum(r.total for r in group),
                "avg_duration_ms": int(sum(r.duration_ms for r in group) / len(group)),
            }
        )
    entries.sort(key=lambda e: (-e["avg_pass_rate"], e["model"]))
    return entries


async def stats(db: AsyncSession, *, owner_id: UUID) -> dict:
    rows = (
        await db.execute(
            select(
                EvalCase.pipeline,
                func.count(EvalCase.id),
                func.count(EvalCase.id).filter(EvalCase.confirmed.is_(True)),
            )
            .where(EvalCase.owner_id == owner_id)
            .group_by(EvalCase.pipeline)
        )
    ).all()
    runs_total = (
        await db.execute(
            select(func.count(EvalRun.id)).where(EvalRun.owner_id == owner_id)
        )
    ).scalar_one()
    return {
        "cases_total": sum(r[1] for r in rows),
        "cases_confirmed": sum(r[2] for r in rows),
        "runs_total": runs_total,
        "by_pipeline": [
            {"pipeline": r[0], "total": r[1], "confirmed": r[2]}
            for r in sorted(rows, key=lambda r: r[0])
        ],
    }


# ---------------------------------------------------------------------------
# Fine-tune dataset export (OpenAI chat-completions JSONL)
# ---------------------------------------------------------------------------


def _case_messages(case: EvalCase) -> list[dict[str, str]] | None:
    """Rebuild the real pipeline prompt messages for one golden case."""
    payload = _parse_case_input(case)
    if case.pipeline == "sdd":
        messages = build_decompose_messages(
            title=payload.get("title", ""),
            description=payload.get("description", ""),
            language=payload.get("language", "python"),
            priority=payload.get("priority", "medium"),
        )
    elif case.pipeline == "tests":
        messages = build_test_gen_messages(
            task_title=payload.get("task_title", ""),
            task_description=payload.get("task_description", ""),
            acceptance_criteria=[str(c) for c in payload.get("acceptance_criteria", [])],
            language=payload.get("language", "python"),
            requirement_title=payload.get("requirement_title", ""),
        )
    elif case.pipeline == "impl":
        messages = build_code_gen_messages(
            task_title=payload.get("task_title", ""),
            task_description=payload.get("task_description", ""),
            acceptance_criteria=[str(c) for c in payload.get("acceptance_criteria", [])],
            language=payload.get("language", "python"),
            requirement_title=payload.get("requirement_title", ""),
            test_code=payload.get("test_code", ""),
        )
    elif case.pipeline == "review":
        messages = build_code_review_messages(
            payload.get("diff", ""),
            title=payload.get("title"),
            repo_name=payload.get("repo_name"),
            branch=payload.get("branch"),
        )
    else:
        return None
    expected = (case.expected_text or "").strip()
    if not expected:
        return None
    return [*messages, {"role": "assistant", "content": expected}]


async def export_finetune_jsonl(
    db: AsyncSession,
    *,
    owner_id: UUID,
    pipeline: str | None = None,
    confirmed_only: bool = True,
) -> tuple[str, int]:
    """Export golden cases as an OpenAI fine-tuning JSONL dataset.

    Each line is ``{"messages": [system, user, assistant]}`` rebuilt from the
    real pipeline prompts so a fine-tuned model keeps Argus output contracts.
    Returns the JSONL text and the number of exported samples.
    """
    stmt = select(EvalCase).where(EvalCase.owner_id == owner_id, EvalCase.quality == "golden")
    if pipeline:
        stmt = stmt.where(EvalCase.pipeline == pipeline)
    if confirmed_only:
        stmt = stmt.where(EvalCase.confirmed.is_(True))
    cases = list((await db.execute(stmt.order_by(EvalCase.created_at.asc()))).scalars().all())
    lines: list[str] = []
    for case in cases:
        messages = _case_messages(case)
        if messages is None:
            continue
        lines.append(json.dumps({"messages": messages}, ensure_ascii=False))
    return "\n".join(lines), len(lines)
