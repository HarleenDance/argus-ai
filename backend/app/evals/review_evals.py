"""Fixed 5-case unified diff regression evaluation suite.

Run from backend/:
    python -m app.evals.review_evals
"""

from __future__ import annotations

import sys
import time
from collections.abc import Callable
from dataclasses import dataclass

from app.llm.fallback import fallback_review_diff
from app.schemas.review import LLMReviewOutput


@dataclass(frozen=True)
class EvalCaseResult:
    """Result for a single deterministic regression eval case."""

    name: str
    passed: bool
    verdict: str
    score: int
    issues_count: int
    duration_ms: int
    detail: str


@dataclass(frozen=True)
class _EvalCase:
    name: str
    diff: str
    validator: Callable[[LLMReviewOutput], tuple[bool, str]]


_CASE_1_SQL_INJECTION_DIFF = """diff --git a/backend/app/repo/users.py b/backend/app/repo/users.py
--- a/backend/app/repo/users.py
+++ b/backend/app/repo/users.py
@@ -10,4 +10,6 @@ def find_user_by_name(cursor, username: str):
-    return None
+    cursor.execute(f"SELECT id, email FROM users WHERE username = '{username}'")
+    return cursor.fetchone()
"""

_CASE_2_HARDCODED_SECRET_DIFF = """diff --git a/backend/app/services/billing.py b/backend/app/services/billing.py
--- a/backend/app/services/billing.py
+++ b/backend/app/services/billing.py
@@ -1,3 +1,5 @@
+API_SECRET_KEY = "fictional-billing-fixture"
+
 def get_gateway_headers() -> dict[str, str]:
-    return {}
+    return {"Authorization": f"Bearer {API_SECRET_KEY}"}
"""

_CASE_3_DIVISION_BY_ZERO_DIFF = """diff --git a/backend/app/metrics/calc.py b/backend/app/metrics/calc.py
--- a/backend/app/metrics/calc.py
+++ b/backend/app/metrics/calc.py
@@ -4,3 +4,4 @@ def compute_average_latency(total_duration_ms: float, request_count: int) -> f
+    return total_duration_ms / request_count
"""

_CASE_4_N_PLUS_ONE_DIFF = """diff --git a/backend/app/services/orders.py b/backend/app/services/orders.py
--- a/backend/app/services/orders.py
+++ b/backend/app/services/orders.py
@@ -12,3 +12,6 @@ async def load_order_items(session, order_ids: list[int]):
+    items = []
+    for order_id in order_ids:
+        row = await session.execute(select(OrderItem).where(OrderItem.order_id == order_id))
+        items.append(row.scalar_one_or_none())
+    return items
"""

_CASE_5_CLEAN_CODE_DIFF = """diff --git a/backend/app/services/clean_service.py b/backend/app/services/clean_service.py
--- a/backend/app/services/clean_service.py
+++ b/backend/app/services/clean_service.py
@@ -1,4 +1,12 @@
+import os
+
+def fetch_user_safe(cursor, user_id: int):
+    api_key = os.getenv("PAYMENT_API_KEY", "")
+    cursor.execute("SELECT id, email FROM users WHERE id = %s", (user_id,))
+    return cursor.fetchone(), bool(api_key)
+
+def safe_average(total: float, count: int) -> float:
+    if count <= 0:
+        return 0.0
+    return total / count
"""


def _validate_sql_injection(out: LLMReviewOutput) -> tuple[bool, str]:
    matched = any(
        i.category == "security"
        and i.severity in ("critical", "high")
        and i.file_path == "backend/app/repo/users.py"
        and i.line_number == 10
        for i in out.issues
    )
    ok = out.verdict == "request_changes" and matched
    return ok, "matched critical/high security SQLi at line 10" if ok else f"unexpected output: {out.issues}"


def _validate_hardcoded_secret(out: LLMReviewOutput) -> tuple[bool, str]:
    matched = any(
        i.category == "security"
        and i.severity in ("critical", "high")
        and i.file_path == "backend/app/services/billing.py"
        and i.line_number == 1
        for i in out.issues
    )
    ok = out.verdict == "request_changes" and matched
    return ok, "matched hardcoded secret at line 1" if ok else f"unexpected output: {out.issues}"


def _validate_division_by_zero(out: LLMReviewOutput) -> tuple[bool, str]:
    matched = any(
        i.category == "bug"
        and i.severity in ("critical", "high", "medium")
        and i.file_path == "backend/app/metrics/calc.py"
        and i.line_number == 4
        and i.needs_manual_confirmation
        for i in out.issues
    )
    ok = matched
    return ok, "matched unguarded division by zero at line 4" if ok else f"unexpected output: {out.issues}"


def _validate_n_plus_one(out: LLMReviewOutput) -> tuple[bool, str]:
    matched = any(
        i.category == "performance"
        and i.file_path == "backend/app/services/orders.py"
        and i.line_number == 14
        for i in out.issues
    )
    ok = matched
    return ok, "matched N+1 loop query at line 14" if ok else f"unexpected output: {out.issues}"


def _validate_clean_code(out: LLMReviewOutput) -> tuple[bool, str]:
    ok = out.verdict == "approve" and out.score >= 90 and len(out.issues) == 0
    return ok, "clean code approved with 0 issues" if ok else f"false positive(s): {out.issues}"


_EVAL_CASES: tuple[_EvalCase, ...] = (
    _EvalCase("case_1_sql_injection", _CASE_1_SQL_INJECTION_DIFF, _validate_sql_injection),
    _EvalCase("case_2_hardcoded_secret", _CASE_2_HARDCODED_SECRET_DIFF, _validate_hardcoded_secret),
    _EvalCase("case_3_division_by_zero", _CASE_3_DIVISION_BY_ZERO_DIFF, _validate_division_by_zero),
    _EvalCase("case_4_n_plus_one_query", _CASE_4_N_PLUS_ONE_DIFF, _validate_n_plus_one),
    _EvalCase("case_5_clean_code_pass", _CASE_5_CLEAN_CODE_DIFF, _validate_clean_code),
)


def run_all_evals() -> list[EvalCaseResult]:
    """Execute all 5 fixed diff regression eval cases and return structured results."""
    results: list[EvalCaseResult] = []
    for case in _EVAL_CASES:
        t0 = time.perf_counter()
        raw_output = fallback_review_diff(case.diff)
        validated = LLMReviewOutput.model_validate(raw_output.model_dump())
        passed, detail = case.validator(validated)
        duration_ms = max(0, int((time.perf_counter() - t0) * 1000))
        results.append(
            EvalCaseResult(
                name=case.name,
                passed=passed,
                verdict=validated.verdict,
                score=validated.score,
                issues_count=len(validated.issues),
                duration_ms=duration_ms,
                detail=detail,
            )
        )
    return results


def main() -> int:
    results = run_all_evals()
    passed_count = sum(1 for r in results if r.passed)
    print(f"Argus AI Review Evals: {passed_count}/{len(results)} passed")
    for res in results:
        status_label = "PASS" if res.passed else "FAIL"
        print(
            f"[{status_label}] {res.name:<26} verdict={res.verdict:<15} "
            f"score={res.score:>3} issues={res.issues_count} ({res.duration_ms}ms) - {res.detail}"
        )
    return 0 if passed_count == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
