"""Tests for deterministic fallback, evals, issues workflow, fix-prompt non-500, dashboard, and stats."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.evals.review_evals import run_all_evals
from app.llm.client import LLMInvocationError, _extract_json_dict, llm
from app.llm.fallback import fallback_review_diff
from app.models.llm_usage import LLMUsageLog
from app.prompts.fix_prompt_gen import LLMFixPromptOutput
from app.services.diff_processor import process_diff
from app.services.review_runner import drain_review_tasks, wait_for_review_task
from tests.conftest import auth_headers, register_user


@pytest_asyncio.fixture(autouse=True)
async def _cleanup_review_tasks() -> AsyncGenerator[None, None]:
    yield
    await drain_review_tasks()


def test_review_evals_all_five_cases_pass() -> None:
    results = run_all_evals()
    assert len(results) == 5
    assert all(r.passed for r in results), f"Eval failure(s): {[r for r in results if not r.passed]}"


def test_fallback_truncation_marks_manual_confirmation() -> None:
    clean_diff = (
        "diff --git a/app/ok.py b/app/ok.py\n"
        "--- a/app/ok.py\n"
        "+++ b/app/ok.py\n"
        "@@ -1,1 +1,2 @@\n"
        "+def greet(name: str) -> str:\n"
        '+    return f"Hello {name}"\n'
    )
    res = fallback_review_diff(clean_diff, diff_truncated=True)
    assert res.verdict == "approve"
    assert res.score >= 90
    assert "待人工确认" in res.summary


@pytest.mark.asyncio
async def test_llm_chat_structured_direct_fallback_and_mocked_live(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "LLM_API_KEY", "")
    res_fb = await llm.chat_structured(
        messages=[{"role": "user", "content": "hi"}],
        response_model=LLMFixPromptOutput,
        fallback_fn=lambda: LLMFixPromptOutput(
            prompt_markdown="# Fallback",
            verification_steps=["Run pytest"],
        ),
        operation="fix_prompt",
        db=db_session,
    )
    assert res_fb.is_fallback is True
    assert res_fb.status == "fallback"
    assert res_fb.data.prompt_markdown == "# Fallback"

    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-unit-test")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 1)
    call_count = 0

    async def _mock_flaky_then_ok(
        self: httpx.AsyncClient, url: str, **kwargs: Any
    ) -> httpx.Response:
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            return httpx.Response(500, text="temporary glitch", request=httpx.Request("POST", url))
        return httpx.Response(
            200,
            json={
                "model": "gpt-4o-mini",
                "choices": [
                    {
                        "message": {
                            "content": '```json\n{"prompt_markdown": "# Fixed", "verification_steps": ["Verify"]}\n```'
                        }
                    }
                ],
                "usage": {"prompt_tokens": 200, "completion_tokens": 100, "total_tokens": 300},
            },
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_flaky_then_ok)
    res_live = await llm.chat_structured(
        messages=[{"role": "user", "content": "fix"}],
        response_model=LLMFixPromptOutput,
        fallback_fn=lambda: LLMFixPromptOutput(prompt_markdown="# Fallback", verification_steps=[]),
        operation="fix_prompt",
        db=db_session,
        fallback_on_error=True,
    )
    assert call_count == 2
    assert res_live.is_fallback is False
    assert res_live.status == "success"
    assert res_live.total_tokens == 300
    assert float(res_live.estimated_cost_usd) > 0.0

    logs = list((await db_session.execute(select(LLMUsageLog))).scalars().all())
    assert len(logs) == 2


@pytest.mark.asyncio
async def test_issues_filter_resolve_zero_celebration_and_fix_prompt_never_500(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "LLM_API_KEY", "")

    r_admin = await register_user(client, "admin", "admin@example.com", "Password123!")
    r_user = await register_user(client, "dev", "dev@example.com", "Password123!")
    admin_token = r_admin.json()["access_token"]
    user_token = r_user.json()["access_token"]

    diff_multi = (
        "diff --git a/backend/app/bad.py b/backend/app/bad.py\n"
        "--- a/backend/app/bad.py\n"
        "+++ b/backend/app/bad.py\n"
        "@@ -1,2 +1,5 @@\n"
        '+API_SECRET_KEY = "fictional-billing-fixture"\n'
        "+def q(cursor, u):\n"
        '+    cursor.execute(f"SELECT * FROM users WHERE u = \'{u}\'")\n'
    )
    rev_resp = await client.post(
        "/api/reviews",
        headers=auth_headers(user_token),
        json={"title": "Security Audit", "raw_diff": diff_multi},
    )
    assert rev_resp.status_code == 201
    review_id = rev_resp.json()["id"]
    await wait_for_review_task(UUID(review_id))

    # User sees own issues; admin?view=user does not; admin?view=admin sees all
    list_user = await client.get("/api/issues", headers=auth_headers(user_token))
    assert list_user.status_code == 200
    issues_data = list_user.json()
    assert issues_data["total"] >= 2
    assert issues_data["open_count"] == issues_data["total"]
    assert issues_data["resolved_count"] == 0

    first_issue_id = issues_data["items"][0]["id"]

    # Cross-user forbidden in user view
    assert (
        await client.patch(
            f"/api/issues/{first_issue_id}?view=user",
            headers=auth_headers(admin_token),
            json={"status": "resolved"},
        )
    ).status_code == 403
    assert (
        await client.post(
            f"/api/issues/{first_issue_id}/fix-prompt?view=user",
            headers=auth_headers(admin_token),
        )
    ).status_code == 403

    # 1. Fix prompt with unconfigured LLM -> 200 deterministic fallback
    fp_unconf = await client.post(
        f"/api/issues/{first_issue_id}/fix-prompt",
        headers=auth_headers(user_token),
    )
    assert fp_unconf.status_code == 200
    fp_body = fp_unconf.json()
    assert fp_body["is_fallback"] is True
    assert fp_body["model"] == "deterministic-fallback"
    assert "# Fix Prompt:" in fp_body["prompt_markdown"]
    assert len(fp_body["verification_steps"]) >= 1

    # 2. Fix prompt when LLM is configured but raises TimeoutException -> STILL 200 fallback (NEVER 500)
    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-broken")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 0)
    orig_post = httpx.AsyncClient.post

    async def _mock_timeout(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        if not str(url).endswith("/chat/completions"):
            return await orig_post(self, url, **kwargs)
        raise httpx.ReadTimeout("LLM timed out", request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_timeout)
    fp_timeout = await client.post(
        f"/api/issues/{first_issue_id}/fix-prompt",
        headers=auth_headers(user_token),
    )
    assert fp_timeout.status_code == 200
    assert fp_timeout.json()["is_fallback"] is True

    # 3. Fix prompt when LLM returns HTTP 500 -> STILL 200 fallback
    async def _mock_500(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        if not str(url).endswith("/chat/completions"):
            return await orig_post(self, url, **kwargs)
        return httpx.Response(500, text="Internal Server Error", request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_500)
    fp_500 = await client.post(
        f"/api/issues/{first_issue_id}/fix-prompt",
        headers=auth_headers(user_token),
    )
    assert fp_500.status_code == 200
    assert fp_500.json()["is_fallback"] is True

    # 4. Fix prompt when LLM returns valid JSON -> 200 is_fallback=False
    async def _mock_ok(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        if not str(url).endswith("/chat/completions"):
            return await orig_post(self, url, **kwargs)
        return httpx.Response(
            200,
            json={
                "model": "gpt-4o-mini",
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "prompt_markdown": "# AI Fix Plan\nUse env vars.",
                                    "verification_steps": ["Run pytest", "Check git diff"],
                                }
                            )
                        }
                    }
                ],
                "usage": {"prompt_tokens": 100, "completion_tokens": 50, "total_tokens": 150},
            },
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_ok)
    fp_ok = await client.post(
        f"/api/issues/{first_issue_id}/fix-prompt",
        headers=auth_headers(user_token),
    )
    assert fp_ok.status_code == 200
    assert fp_ok.json()["is_fallback"] is False
    assert fp_ok.json()["prompt_markdown"] == "# AI Fix Plan\nUse env vars."

    # Resolve all issues -> scope_open_count and review_open_count reach 0
    for item in issues_data["items"]:
        upd = await client.patch(
            f"/api/issues/{item['id']}",
            headers=auth_headers(user_token),
            json={"status": "resolved"},
        )
        assert upd.status_code == 200
        assert upd.json()["issue"]["resolved_at"] is not None

    after_resolved = await client.get(
        f"/api/issues?status=resolved&review_id={review_id}",
        headers=auth_headers(user_token),
    )
    assert after_resolved.status_code == 200
    assert after_resolved.json()["open_count"] == 0
    assert after_resolved.json()["resolved_count"] == issues_data["total"]

    # Dashboard and Stats endpoints + RBAC isolation
    assert (await client.get("/api/dashboard")).status_code == 401
    assert (await client.get("/api/stats")).status_code == 401
    assert (
        await client.get("/api/dashboard?view=admin", headers=auth_headers(user_token))
    ).status_code == 403
    assert (
        await client.get("/api/stats?view=admin", headers=auth_headers(user_token))
    ).status_code == 403

    dash_user = await client.get("/api/dashboard", headers=auth_headers(user_token))
    assert dash_user.status_code == 200
    dash_json = dash_user.json()
    assert dash_json["open_issues_count"] == 0
    assert dash_json["resolved_issues_count"] == issues_data["total"]
    assert len(dash_json["recent_scores"]) == 1
    assert len(dash_json["recent_activities"]) == 1

    # Admin in user view sees 0 reviews; in admin view sees dev's review & stats
    dash_admin_user_view = await client.get("/api/dashboard?view=user", headers=auth_headers(admin_token))
    assert dash_admin_user_view.json()["total_issues_count"] == 0

    stats_admin = await client.get("/api/stats?view=admin", headers=auth_headers(admin_token))
    assert stats_admin.status_code == 200
    stats_json = stats_admin.json()
    assert stats_json["total_reviews"] == 1
    assert stats_json["completed_reviews"] == 1
    assert stats_json["resolved_issues"] == issues_data["total"]
    assert stats_json["severity_distribution"]["critical"] >= 2
    assert stats_json["total_tokens"] >= 150


def test_fallback_js_regex_literals_no_false_positive() -> None:
    diff_js = (
        "diff --git a/frontend/src/utils/pattern.ts b/frontend/src/utils/pattern.ts\n"
        "--- a/frontend/src/utils/pattern.ts\n"
        "+++ b/frontend/src/utils/pattern.ts\n"
        "@@ -1,1 +1,5 @@\n"
        "+const re = /foo/g;\n"
        "+export function check(x: string): boolean {\n"
        "+  const cleaned = x.replace(/foo\\/bar/g, \"\");\n"
        "+  return /abc/i.test(cleaned);\n"
        "+}\n"
    )
    res = fallback_review_diff(diff_js)
    assert res.issues == []
    assert res.verdict == "approve"

    # Real division alongside regex literal must still be flagged
    diff_mixed = (
        "diff --git a/frontend/src/utils/calc.ts b/frontend/src/utils/calc.ts\n"
        "--- a/frontend/src/utils/calc.ts\n"
        "+++ b/frontend/src/utils/calc.ts\n"
        "@@ -1,1 +1,3 @@\n"
        "+const re = /foo/g;\n"
        "+export const ratio = (a: number, b: number) => a / b;\n"
    )
    mixed_res = fallback_review_diff(diff_mixed)
    assert len(mixed_res.issues) == 1
    assert mixed_res.issues[0].category == "bug"
    assert mixed_res.issues[0].line_number == 2


def test_fallback_multiline_python_docstring_no_false_positive() -> None:
    diff_doc = (
        "diff --git a/backend/app/calc.py b/backend/app/calc.py\n"
        "--- a/backend/app/calc.py\n"
        "+++ b/backend/app/calc.py\n"
        "@@ -1,1 +1,8 @@\n"
        "+def ratio(total: float, count: int) -> float:\n"
        '+    """\n'
        "+    Compute ratio = total / count or http://example.com/0\n"
        '+    """\n'
        "+    '''\n"
        "+    Another note: value / 0 is forbidden.\n"
        "+    '''\n"
        "+    return total / count if count > 0 else 0.0\n"
    )
    res = fallback_review_diff(diff_doc)
    assert res.issues == []
    assert res.verdict == "approve"


def test_fallback_try_except_zero_division_guard() -> None:
    diff_guarded = (
        "diff --git a/backend/app/safe_div.py b/backend/app/safe_div.py\n"
        "--- a/backend/app/safe_div.py\n"
        "+++ b/backend/app/safe_div.py\n"
        "@@ -1,1 +1,11 @@\n"
        "+def safe_ratio(total: float, count: int) -> float:\n"
        "+    try:\n"
        "+        return total / count\n"
        "+    except ZeroDivisionError:\n"
        "+        return 0.0\n"
        "+\n"
        "+def safe_ratio_tuple(total: float, count: int) -> float:\n"
        "+    try:\n"
        "+        return total / count\n"
        "+    except (ValueError, ZeroDivisionError):\n"
        "+        return 0.0\n"
    )
    res_guarded = fallback_review_diff(diff_guarded)
    assert res_guarded.issues == []

    # Division outside try block followed by unrelated try/except must still be flagged
    diff_unguarded = (
        "diff --git a/backend/app/bad_div.py b/backend/app/bad_div.py\n"
        "--- a/backend/app/bad_div.py\n"
        "+++ b/backend/app/bad_div.py\n"
        "@@ -1,1 +1,6 @@\n"
        "+def bad_ratio(total: float, count: int) -> float:\n"
        "+    val = total / count\n"
        "+    try:\n"
        "+        return val\n"
        "+    except ZeroDivisionError:\n"
        "+        return 0.0\n"
    )
    res_unguarded = fallback_review_diff(diff_unguarded)
    assert len(res_unguarded.issues) == 1
    assert res_unguarded.issues[0].line_number == 2


def test_fallback_multiline_subprocess_shell_true() -> None:
    diff_unsafe = (
        "diff --git a/backend/app/runner.py b/backend/app/runner.py\n"
        "--- a/backend/app/runner.py\n"
        "+++ b/backend/app/runner.py\n"
        "@@ -1,1 +1,5 @@\n"
        "+def run_cmd(cmd: str) -> None:\n"
        "+    subprocess.run(\n"
        "+        cmd,\n"
        "+        shell=True,\n"
        "+    )\n"
    )
    res = fallback_review_diff(diff_unsafe)
    assert len(res.issues) == 1
    assert res.issues[0].severity == "critical"
    assert res.issues[0].category == "security"

    # Closed subprocess.run(cmd) followed by unrelated shell=True call must not trigger
    diff_safe = (
        "diff --git a/backend/app/safe_runner.py b/backend/app/safe_runner.py\n"
        "--- a/backend/app/safe_runner.py\n"
        "+++ b/backend/app/safe_runner.py\n"
        "@@ -1,1 +1,3 @@\n"
        "+def run_safe(cmd: list[str]) -> None:\n"
        "+    subprocess.run(cmd)\n"
        "+    custom_helper(shell=True)\n"
    )
    res_safe = fallback_review_diff(diff_safe)
    assert res_safe.issues == []


@pytest.mark.asyncio
async def test_llm_client_early_401_reports_actual_attempts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-invalid-key")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 2)

    call_count = 0

    async def _mock_401(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        nonlocal call_count
        call_count += 1
        return httpx.Response(401, text="Unauthorized", request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_401)

    with pytest.raises(LLMInvocationError) as exc_info:
        await llm.chat_structured(
            messages=[{"role": "user", "content": "hi"}],
            response_model=LLMFixPromptOutput,
            fallback_fn=lambda: LLMFixPromptOutput(prompt_markdown="# Fallback", verification_steps=[]),
            operation="code_review",
            db=None,
            fallback_on_error=False,
        )

    assert call_count == 1
    assert exc_info.value.status_code == 401
    assert exc_info.value.attempts == 1


@pytest.mark.asyncio
async def test_issues_search_query_rejects_null_bytes_with_422(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "issue_null_q", "issue_null_q@example.com", "Password123!")
    token = reg.json()["access_token"]

    resp = await client.get("/api/issues", params={"q": "sql\x00inj"}, headers=auth_headers(token))
    assert resp.status_code == 422


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "malformed_payload",
    [
        [1, 2, 3],
        {"choices": [{"message": "oops"}]},
        {
            "choices": [
                {
                    "message": {
                        "content": '{"prompt_markdown": "# Fix", "verification_steps": []}'
                    }
                }
            ],
            "usage": "not-a-dict",
        },
        {"usage": {"prompt_tokens": {"bad": 1}}},
    ],
)
async def test_llm_client_malformed_json_structures_handle_fallback_and_error(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    malformed_payload: Any,
) -> None:
    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-malformed")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 1)

    async def _fast_sleep(_delay: float) -> None:
        return None

    monkeypatch.setattr("app.llm.client.asyncio.sleep", _fast_sleep)

    async def _mock_malformed(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        return httpx.Response(200, json=malformed_payload, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_malformed)

    res_fb = await llm.chat_structured(
        messages=[{"role": "user", "content": "fix"}],
        response_model=LLMFixPromptOutput,
        fallback_fn=lambda: LLMFixPromptOutput(
            prompt_markdown="# Fallback Safe", verification_steps=["Check"]
        ),
        operation="fix_prompt",
        db=db_session,
        fallback_on_error=True,
    )
    assert res_fb.is_fallback is True
    assert res_fb.status == "fallback"
    assert res_fb.data.prompt_markdown == "# Fallback Safe"

    with pytest.raises(LLMInvocationError):
        await llm.chat_structured(
            messages=[{"role": "user", "content": "fix"}],
            response_model=LLMFixPromptOutput,
            fallback_fn=lambda: LLMFixPromptOutput(
                prompt_markdown="# Fallback Safe", verification_steps=[]
            ),
            operation="fix_prompt",
            db=db_session,
            fallback_on_error=False,
        )

    err_logs = list(
        (await db_session.execute(select(LLMUsageLog).where(LLMUsageLog.status == "error")))
        .scalars()
        .all()
    )
    assert len(err_logs) >= 1


@pytest.mark.asyncio
async def test_llm_client_malformed_token_value_falls_back_to_heuristic(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-token-coerce")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 0)

    async def _mock_bad_token(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "model": "gpt-4o-mini",
                "choices": [
                    {
                        "message": {
                            "content": '{"prompt_markdown": "# Coerced", "verification_steps": ["Run"]}'
                        }
                    }
                ],
                "usage": {
                    "prompt_tokens": {"bad": 1},
                    "completion_tokens": True,
                    "total_tokens": "bad",
                },
            },
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_bad_token)

    res = await llm.chat_structured(
        messages=[{"role": "user", "content": "hello world"}],
        response_model=LLMFixPromptOutput,
        fallback_fn=lambda: LLMFixPromptOutput(prompt_markdown="# Fallback", verification_steps=[]),
        operation="fix_prompt",
        db=None,
        fallback_on_error=False,
    )
    assert res.status == "success"
    assert res.prompt_tokens >= 1
    assert res.completion_tokens >= 1
    assert res.total_tokens == res.prompt_tokens + res.completion_tokens


@pytest.mark.asyncio
async def test_llm_client_response_format_400_fallback_with_zero_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-rf-zero")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 0)

    calls = 0
    seen_payloads: list[dict[str, Any]] = []

    async def _mock_rf_400_then_ok(
        self: httpx.AsyncClient, url: str, **kwargs: Any
    ) -> httpx.Response:
        nonlocal calls
        calls += 1
        body = kwargs.get("json") or {}
        seen_payloads.append(dict(body))
        if calls == 1:
            return httpx.Response(
                400,
                text="Invalid parameter: response_format is not supported",
                request=httpx.Request("POST", url),
            )
        return httpx.Response(
            200,
            json={
                "model": "gpt-4o-mini",
                "choices": [
                    {
                        "message": {
                            "content": '{"prompt_markdown": "# Ok Without RF", "verification_steps": ["Verify"]}'
                        }
                    }
                ],
                "usage": {"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30},
            },
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_rf_400_then_ok)

    res = await llm.chat_structured(
        messages=[{"role": "user", "content": "fix"}],
        response_model=LLMFixPromptOutput,
        fallback_fn=lambda: LLMFixPromptOutput(prompt_markdown="# Fallback", verification_steps=[]),
        operation="fix_prompt",
        db=None,
        fallback_on_error=False,
    )
    assert calls == 2
    assert res.status == "success"
    assert res.data.prompt_markdown == "# Ok Without RF"
    assert "response_format" in seen_payloads[0]
    assert "response_format" not in seen_payloads[1]


@pytest.mark.asyncio
async def test_llm_client_429_retry_with_exponential_backoff(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-rate-limit")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 2)

    sleep_delays: list[float] = []
    calls = 0

    async def _fake_sleep(delay: float) -> None:
        sleep_delays.append(delay)

    monkeypatch.setattr("app.llm.client.asyncio.sleep", _fake_sleep)

    async def _mock_429_twice_then_ok(
        self: httpx.AsyncClient, url: str, **kwargs: Any
    ) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls <= 2:
            return httpx.Response(429, text="Rate limit exceeded", request=httpx.Request("POST", url))
        return httpx.Response(
            200,
            json={
                "model": "gpt-4o-mini",
                "choices": [
                    {
                        "message": {
                            "content": '{"prompt_markdown": "# Recovered", "verification_steps": ["OK"]}'
                        }
                    }
                ],
                "usage": {"prompt_tokens": 40, "completion_tokens": 20, "total_tokens": 60},
            },
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_429_twice_then_ok)

    res = await llm.chat_structured(
        messages=[{"role": "user", "content": "fix"}],
        response_model=LLMFixPromptOutput,
        fallback_fn=lambda: LLMFixPromptOutput(prompt_markdown="# Fallback", verification_steps=[]),
        operation="fix_prompt",
        db=None,
        fallback_on_error=False,
    )
    assert calls == 3
    assert sleep_delays == [0.5, 1.0]
    assert res.status == "success"
    assert res.total_tokens == 60


def test_extract_json_dict_ignores_braces_in_leading_and_trailing_prose() -> None:
    raw = (
        "Preface note {ignored}:\n"
        '{"prompt_markdown": "# Fix", "verification_steps": ["pytest"]}\n'
        "Note: keep {id} escaped in templates."
    )
    parsed = _extract_json_dict(raw)
    assert parsed["prompt_markdown"] == "# Fix"
    assert parsed["verification_steps"] == ["pytest"]


def test_fallback_zero_guard_removal_and_lockfile_preset_detection() -> None:
    preset_diff = (
        "diff --git a/package-lock.json b/package-lock.json\n"
        "--- a/package-lock.json\n"
        "+++ b/package-lock.json\n"
        "@@ -1,4 +1,4 @@\n"
        " {\n"
        '-  "version": "1.0.0"\n'
        '+  "version": "1.0.1"\n'
        " }\n"
        "diff --git a/dist/app.min.js b/dist/app.min.js\n"
        "--- a/dist/app.min.js\n"
        "+++ b/dist/app.min.js\n"
        "@@ -1 +1 @@\n"
        '-console.log("old");\n'
        '+console.log("new");\n'
        "diff --git a/app/service.py b/app/service.py\n"
        "--- a/app/service.py\n"
        "+++ b/app/service.py\n"
        "@@ -8,4 +8,2 @@\n"
        " def divide_ratio(total: int, count: int) -> float:\n"
        "-    if count == 0:\n"
        "-        return 0.0\n"
        "     return total / count\n"
    )
    proc = process_diff(preset_diff)
    assert proc.ignored_files == ["package-lock.json", "dist/app.min.js"]
    fb = fallback_review_diff(proc.processed_diff)
    assert fb.verdict != "approve"
    assert len(fb.issues) == 1
    assert fb.issues[0].category == "bug"
    assert fb.issues[0].file_path == "app/service.py"
    assert fb.issues[0].line_number == 9

    # Replacing a guard with another valid guard must NOT false-positive
    replaced_guard_diff = (
        "diff --git a/app/service.py b/app/service.py\n"
        "--- a/app/service.py\n"
        "+++ b/app/service.py\n"
        "@@ -8,4 +8,4 @@\n"
        " def divide_ratio(total: int, count: int) -> float:\n"
        "-    if count == 0:\n"
        "-        return 0.0\n"
        "+    if count <= 0:\n"
        "+        return 0.0\n"
        "     return total / count\n"
    )
    fb_safe = fallback_review_diff(replaced_guard_diff)
    assert fb_safe.issues == []
    assert fb_safe.verdict == "approve"


def test_fallback_extended_rules_js_sqli_unsafe_exec_deleted_binary_rename() -> None:
    js_sqli_diff = (
        "diff --git a/web/users.ts b/web/users.ts\n"
        "--- a/web/users.ts\n"
        "+++ b/web/users.ts\n"
        "@@ -1,1 +1,3 @@\n"
        "+export async function getUser(db: any, id: string) {\n"
        "+  return db.query(`SELECT * FROM users WHERE id = ${id}`);\n"
        "+}\n"
    )
    js_res = fallback_review_diff(js_sqli_diff)
    assert len(js_res.issues) == 1
    assert js_res.issues[0].category == "security"
    assert js_res.issues[0].severity == "critical"

    unsafe_diff = (
        "diff --git a/app/danger.py b/app/danger.py\n"
        "--- a/app/danger.py\n"
        "+++ b/app/danger.py\n"
        "@@ -1,1 +1,6 @@\n"
        "+def run(raw: str, data: bytes) -> None:\n"
        "+    eval(raw)\n"
        "+    os.system(raw)\n"
        "+    pickle.loads(data)\n"
        "+    yaml.load(raw)\n"
        "+    yaml.load(raw, Loader=yaml.SafeLoader)\n"
    )
    unsafe_res = fallback_review_diff(unsafe_diff)
    assert len(unsafe_res.issues) == 4
    assert all(i.category == "security" and i.severity == "critical" for i in unsafe_res.issues)
    assert [i.line_number for i in unsafe_res.issues] == [2, 3, 4, 5]

    deleted_binary_rename_diff = (
        "diff --git a/old_bad.py b/dev/null\n"
        "deleted file mode 100644\n"
        "--- a/old_bad.py\n"
        "+++ /dev/null\n"
        "@@ -1,2 +0,0 @@\n"
        "-eval(user_input)\n"
        "-x = 1 / 0\n"
        "diff --git a/assets/logo.png b/assets/logo.png\n"
        "Binary files a/assets/logo.png and b/assets/logo.png differ\n"
        "diff --git a/old_name.py b/new_name.py\n"
        "similarity index 100%\n"
        "rename from old_name.py\n"
        "rename to new_name.py\n"
    )
    clean_meta_res = fallback_review_diff(deleted_binary_rename_diff)
    assert clean_meta_res.issues == []
    assert clean_meta_res.verdict == "approve"


@pytest.mark.asyncio
async def test_issues_pagination_limit_and_offset(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "LLM_API_KEY", "")
    reg = await register_user(client, "page_user", "page_user@example.com", "Password123!")
    token = reg.json()["access_token"]

    diff_multi = (
        "diff --git a/backend/app/multi.py b/backend/app/multi.py\n"
        "--- a/backend/app/multi.py\n"
        "+++ b/backend/app/multi.py\n"
        "@@ -1,1 +1,5 @@\n"
        '+API_SECRET_KEY = "fictional-billing-fixture"\n'
        "+def q(cursor, u):\n"
        '+    cursor.execute(f"SELECT * FROM users WHERE u = \'{u}\'")\n'
        "+def calc(a, b):\n"
        "+    return a / b\n"
    )
    rev = await client.post(
        "/api/reviews",
        headers=auth_headers(token),
        json={"title": "Pagination Audit", "raw_diff": diff_multi},
    )
    assert rev.status_code == 201
    await wait_for_review_task(UUID(rev.json()["id"]))

    all_resp = await client.get("/api/issues", headers=auth_headers(token))
    assert all_resp.status_code == 200
    all_data = all_resp.json()
    assert all_data["total"] >= 3
    assert len(all_data["items"]) == all_data["total"]

    p1 = await client.get("/api/issues?limit=1&offset=0", headers=auth_headers(token))
    p2 = await client.get("/api/issues?limit=1&offset=1", headers=auth_headers(token))
    assert p1.status_code == 200 and p2.status_code == 200
    d1, d2 = p1.json(), p2.json()
    assert d1["total"] == all_data["total"]
    assert d2["total"] == all_data["total"]
    assert d1["open_count"] == all_data["open_count"]
    assert len(d1["items"]) == 1
    assert len(d2["items"]) == 1
    assert d1["items"][0]["id"] != d2["items"][0]["id"]

    assert (await client.get("/api/issues?limit=0", headers=auth_headers(token))).status_code == 422
    assert (await client.get("/api/issues?limit=501", headers=auth_headers(token))).status_code == 422
    assert (await client.get("/api/issues?offset=-1", headers=auth_headers(token))).status_code == 422
