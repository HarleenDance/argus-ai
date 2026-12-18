"""Tests for diff preprocessing, review submission/idempotency, SSE streaming, LLM usage logging, and RBAC."""

from __future__ import annotations

import asyncio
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
from app.db.session import get_db
from app.llm.fallback import fallback_review_diff
from app.main import app
from app.models.llm_usage import LLMUsageLog
from app.models.review import Review
from app.services.diff_processor import process_diff
from app.services.review_events import ReviewEventBus, review_event_bus
from app.services.review_runner import drain_review_tasks, wait_for_review_task
from tests.conftest import auth_headers, register_user


@pytest_asyncio.fixture(autouse=True)
async def _cleanup_review_tasks() -> AsyncGenerator[None, None]:
    yield
    await drain_review_tasks()


def _parse_sse_frames(raw_text: str) -> list[tuple[str, dict[str, Any]]]:
    frames: list[tuple[str, dict[str, Any]]] = []
    for block in raw_text.strip().split("\n\n"):
        if not block.strip() or block.strip().startswith(":"):
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_lines.append(line.split(":", 1)[1].strip())
        if data_lines:
            frames.append((event_name, json.loads("\n".join(data_lines))))
    return frames


def test_diff_processor_ignores_lockfiles_and_minified_assets() -> None:
    raw = "\n".join(
        [
            "diff --git a/package-lock.json b/package-lock.json",
            "--- a/package-lock.json",
            "+++ b/package-lock.json",
            "@@ -1,2 +1,2 @@",
            '+  "version": "1.0.1"',
            "diff --git a/yarn.lock b/yarn.lock",
            "--- a/yarn.lock",
            "+++ b/yarn.lock",
            "@@ -1,1 +1,1 @@",
            "+pkg@^1.0.0:",
            "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
            "--- a/pnpm-lock.yaml",
            "+++ b/pnpm-lock.yaml",
            "@@ -1,1 +1,1 @@",
            "+lockfileVersion: 6.0",
            "diff --git a/poetry.lock b/poetry.lock",
            "--- a/poetry.lock",
            "+++ b/poetry.lock",
            "@@ -1,1 +1,1 @@",
            "+[[package]]",
            "diff --git a/Cargo.lock b/Cargo.lock",
            "--- a/Cargo.lock",
            "+++ b/Cargo.lock",
            "@@ -1,1 +1,1 @@",
            "+version = 3",
            "diff --git a/Gemfile.lock b/Gemfile.lock",
            "--- a/Gemfile.lock",
            "+++ b/Gemfile.lock",
            "@@ -1,1 +1,1 @@",
            "+GEM",
            "diff --git a/composer.lock b/composer.lock",
            "--- a/composer.lock",
            "+++ b/composer.lock",
            "@@ -1,1 +1,1 @@",
            '+{"_readme": []}',
            "diff --git a/frontend/dist/app.min.js b/frontend/dist/app.min.js",
            "--- a/frontend/dist/app.min.js",
            "+++ b/frontend/dist/app.min.js",
            "@@ -1,1 +1,1 @@",
            "+console.log(1);",
            "diff --git a/frontend/dist/app.min.css b/frontend/dist/app.min.css",
            "--- a/frontend/dist/app.min.css",
            "+++ b/frontend/dist/app.min.css",
            "@@ -1,1 +1,1 @@",
            "+body{margin:0}",
            "diff --git a/frontend/dist/app.js.map b/frontend/dist/app.js.map",
            "--- a/frontend/dist/app.js.map",
            "+++ b/frontend/dist/app.js.map",
            "@@ -1,1 +1,1 @@",
            '+{"version":3}',
            "diff --git a/backend/app/service.py b/backend/app/service.py",
            "--- a/backend/app/service.py",
            "+++ b/backend/app/service.py",
            "@@ -5,2 +5,3 @@ def run(x: int) -> int:",
            "     y = x + 1",
            "+    return y",
        ]
    )
    res = process_diff(raw)
    assert res.diff_truncated is False
    assert res.ignored_files == [
        "package-lock.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "poetry.lock",
        "Cargo.lock",
        "Gemfile.lock",
        "composer.lock",
        "frontend/dist/app.min.js",
        "frontend/dist/app.min.css",
        "frontend/dist/app.js.map",
    ]
    assert len(res.kept_files) == 1
    assert res.kept_files[0].file_path == "backend/app/service.py"
    assert res.kept_files[0].added_lines == [(6, "    return y")]
    assert "package-lock.json" not in res.processed_diff
    assert "backend/app/service.py" in res.processed_diff
    assert any("Ignored 10 lock/generated file(s)" in note for note in res.preprocessing_notes)


def test_diff_processor_truncates_and_handles_all_ignored() -> None:
    only_lock = (
        "diff --git a/package-lock.json b/package-lock.json\n"
        "--- a/package-lock.json\n"
        "+++ b/package-lock.json\n"
        "@@ -1,1 +1,1 @@\n"
        '+{"a": 1}\n'
    )
    res_ignored = process_diff(only_lock)
    assert res_ignored.processed_diff == ""
    assert res_ignored.ignored_files == ["package-lock.json"]
    assert any("no reviewable source diff" in n for n in res_ignored.preprocessing_notes)

    long_lines = "\n".join(f"+val_{i} = {i}" for i in range(4000))
    long_diff = (
        "diff --git a/app/big.py b/app/big.py\n"
        "--- a/app/big.py\n"
        "+++ b/app/big.py\n"
        "@@ -1,1 +1,4000 @@\n"
        + long_lines
    )
    assert len(long_diff) > 60000
    res_trunc = process_diff(long_diff)
    assert res_trunc.diff_truncated is True
    assert res_trunc.original_diff_chars == len(long_diff)
    assert 0 < res_trunc.processed_diff_chars <= 60000
    assert any("待人工确认" in note for note in res_trunc.preprocessing_notes)


def _build_exact_diff(
    target_chars: int,
    *,
    trailing_newline: bool = True,
    newline: str = "\n",
) -> str:
    header = (
        f"diff --git a/app/bound.py b/app/bound.py{newline}"
        f"--- a/app/bound.py{newline}"
        f"+++ b/app/bound.py{newline}"
        f"@@ -1,1 +1,2 @@{newline}"
    )
    rows: list[str] = []
    idx = 0
    while len(header) + sum(len(r) for r in rows) + 80 < target_chars:
        rows.append(f"+val_{idx:05d} = {idx}{newline}")
        idx += 1
    current_len = len(header) + sum(len(r) for r in rows)
    rem = target_chars - current_len
    suffix = newline if trailing_newline else ""
    last_row = "+" + ("x" * (rem - 1 - len(suffix))) + suffix
    result = header + "".join(rows) + last_row
    assert len(result) == target_chars
    return result


def test_diff_processor_exact_60000_and_60001_boundaries() -> None:
    for trailing_nl in (True, False):
        d_exact = _build_exact_diff(60000, trailing_newline=trailing_nl)
        res_exact = process_diff(d_exact)
        assert res_exact.diff_truncated is False
        assert res_exact.original_diff_chars == 60000
        assert res_exact.processed_diff_chars == 60000
        assert res_exact.preprocessing_notes == []

        d_over = _build_exact_diff(60001, trailing_newline=trailing_nl)
        res_over = process_diff(d_over)
        assert res_over.diff_truncated is True
        assert res_over.original_diff_chars == 60001
        assert 0 < res_over.processed_diff_chars <= 60000
        assert any("待人工确认" in note for note in res_over.preprocessing_notes)

    non_git_header = "--- a/app/ng.py\n+++ b/app/ng.py\n@@ -1,1 +1,1 @@\n+"
    non_git_60001 = non_git_header + ("a" * (60001 - len(non_git_header) - 1)) + "\n"
    assert len(non_git_60001) == 60001
    res_ng = process_diff(non_git_60001)
    assert res_ng.diff_truncated is True
    assert res_ng.original_diff_chars == 60001
    assert 0 < res_ng.processed_diff_chars <= 60000
    assert any("待人工确认" in note for note in res_ng.preprocessing_notes)


def test_diff_processor_crlf_trailing_newlines_empty_and_ignored_lockfile_budget() -> None:
    d_crlf = _build_exact_diff(60001, trailing_newline=True, newline="\r\n")
    res_crlf = process_diff(d_crlf)
    assert res_crlf.diff_truncated is True
    assert res_crlf.original_diff_chars == 60001
    assert 0 < res_crlf.processed_diff_chars <= 60000
    assert not res_crlf.processed_diff.endswith("\r")
    assert any("待人工确认" in note for note in res_crlf.preprocessing_notes)

    d_double_nl = _build_exact_diff(60000, trailing_newline=True) + "\n"
    assert len(d_double_nl) == 60001
    res_double_nl = process_diff(d_double_nl)
    assert res_double_nl.diff_truncated is True
    assert res_double_nl.processed_diff_chars <= 60000

    lock_chunk = (
        "diff --git a/package-lock.json b/package-lock.json\n"
        "--- a/package-lock.json\n"
        "+++ b/package-lock.json\n"
        "@@ -1,1 +1,1 @@\n"
        + ("+" + ("k" * 199) + "\n") * 320
    )
    kept_60000 = _build_exact_diff(60000, trailing_newline=True)
    for mixed in (lock_chunk + kept_60000, kept_60000 + lock_chunk):
        res_mixed = process_diff(mixed)
        assert res_mixed.original_diff_chars > 60000
        assert res_mixed.diff_truncated is False
        assert res_mixed.processed_diff_chars == 60000
        assert res_mixed.ignored_files == ["package-lock.json"]
        assert len(res_mixed.preprocessing_notes) == 1

    for empty_input in ("", "   \n\t\r\n"):
        res_empty = process_diff(empty_input)
        assert res_empty.diff_truncated is False
        assert res_empty.processed_diff == ""
        assert res_empty.processed_diff_chars == 0
        assert res_empty.kept_files == []
        assert res_empty.ignored_files == []
        assert res_empty.preprocessing_notes == []


@pytest.mark.asyncio
async def test_create_review_idempotency_and_active_status_route_order(
    client: httpx.AsyncClient,
) -> None:
    r_user1 = await register_user(client, "alice", "alice@example.com", "Password123!")
    r_user2 = await register_user(client, "bob", "bob@example.com", "Password123!")
    t1 = r_user1.json()["access_token"]
    t2 = r_user2.json()["access_token"]

    # active-status must resolve cleanly (not 422 UUID parse error)
    active_resp = await client.get("/api/reviews/active-status", headers=auth_headers(t1))
    assert active_resp.status_code == 200
    assert active_resp.json() == {"running": False, "active_count": 0, "active_review_ids": []}

    diff_body = (
        "diff --git a/app/calc.py b/app/calc.py\n"
        "--- a/app/calc.py\n"
        "+++ b/app/calc.py\n"
        "@@ -1,2 +1,3 @@\n"
        " def avg(total: float, count: int) -> float:\n"
        "+    return total / count\n"
    )

    # Create with Idempotency-Key header
    create1 = await client.post(
        "/api/reviews",
        headers={**auth_headers(t1), "Idempotency-Key": "idem-header-1"},
        json={"title": "PR Calc", "raw_diff": diff_body},
    )
    assert create1.status_code == 201
    data1 = create1.json()
    assert data1["deduplicated"] is False
    review_id = data1["id"]

    # Duplicate via header -> 200 deduplicated=True
    dup_header = await client.post(
        "/api/reviews",
        headers={**auth_headers(t1), "Idempotency-Key": "idem-header-1"},
        json={"title": "PR Calc", "raw_diff": diff_body},
    )
    assert dup_header.status_code == 200
    assert dup_header.json()["id"] == review_id
    assert dup_header.json()["deduplicated"] is True

    # Duplicate via body idempotency_key -> 200 deduplicated=True
    dup_body = await client.post(
        "/api/reviews",
        headers=auth_headers(t1),
        json={"title": "PR Calc", "raw_diff": diff_body, "idempotency_key": "idem-header-1"},
    )
    assert dup_body.status_code == 200
    assert dup_body.json()["id"] == review_id
    assert dup_body.json()["deduplicated"] is True

    # Different user with same idempotency_key -> 201 distinct review
    user2_create = await client.post(
        "/api/reviews",
        headers={**auth_headers(t2), "Idempotency-Key": "idem-header-1"},
        json={"title": "Bob PR", "raw_diff": diff_body},
    )
    assert user2_create.status_code == 201
    assert user2_create.json()["id"] != review_id

    await wait_for_review_task(UUID(review_id))
    await wait_for_review_task(UUID(user2_create.json()["id"]))


@pytest.mark.asyncio
async def test_review_sse_stream_replay_and_db_fallback(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "LLM_API_KEY", "")

    r_admin = await register_user(client, "admin1", "admin1@example.com", "Password123!")
    r_user = await register_user(client, "user1", "user1@example.com", "Password123!")
    admin_token = r_admin.json()["access_token"]
    user_token = r_user.json()["access_token"]

    diff_sqli = (
        "diff --git a/app/db.py b/app/db.py\n"
        "--- a/app/db.py\n"
        "+++ b/app/db.py\n"
        "@@ -10,2 +10,3 @@ def get_user(cursor, name: str):\n"
        '+    cursor.execute(f"SELECT * FROM users WHERE name = \'{name}\'")\n'
    )
    resp = await client.post(
        "/api/reviews",
        headers=auth_headers(user_token),
        json={"title": "SQLi Check", "raw_diff": diff_sqli},
    )
    assert resp.status_code == 201
    review_id = resp.json()["id"]

    await wait_for_review_task(UUID(review_id))

    # Stream via ?token= query parameter (replay buffer)
    stream_resp = await client.get(f"/api/reviews/{review_id}/stream?token={user_token}")
    assert stream_resp.status_code == 200
    assert stream_resp.headers["content-type"].startswith("text/event-stream")
    frames = _parse_sse_frames(stream_resp.text)
    event_names = [name for name, _ in frames]
    steps = [payload["step"] for _, payload in frames]
    assert "stage" in event_names
    assert event_names[-1] == "completed"
    assert steps == ["parsing", "llm_review", "persisting", "completed"]
    assert frames[-1][1]["meta"]["verdict"] == "request_changes"
    assert frames[-1][1]["meta"]["issues_count"] >= 1

    # Clear replay buffer to verify DB fallback path
    review_event_bus.clear_review(UUID(review_id))
    db_fallback_stream = await client.get(
        f"/api/reviews/{review_id}/stream",
        headers=auth_headers(user_token),
    )
    assert db_fallback_stream.status_code == 200
    fallback_frames = _parse_sse_frames(db_fallback_stream.text)
    assert len(fallback_frames) == 1
    assert fallback_frames[0][0] == "completed"
    assert fallback_frames[0][1]["meta"]["verdict"] == "request_changes"

    # RBAC checks on list/detail/stream
    assert (await client.get("/api/reviews")).status_code == 401
    assert (await client.get("/api/reviews?view=admin", headers=auth_headers(user_token))).status_code == 403

    # Admin in user view cannot access user1's review; in admin view can
    assert (
        await client.get(f"/api/reviews/{review_id}?view=user", headers=auth_headers(admin_token))
    ).status_code == 403
    admin_detail = await client.get(
        f"/api/reviews/{review_id}?view=admin",
        headers=auth_headers(admin_token),
    )
    assert admin_detail.status_code == 200
    assert admin_detail.json()["verdict"] == "request_changes"
    assert len(admin_detail.json()["issues"]) >= 1


@pytest.mark.asyncio
async def test_live_mocked_llm_review_and_failure_transition(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reg = await register_user(client, "llmuser", "llmuser@example.com", "Password123!")
    token = reg.json()["access_token"]

    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-test-live-key")
    monkeypatch.setattr(settings, "LLM_MODEL", "gpt-4o-mini")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 1)

    orig_post = httpx.AsyncClient.post

    async def _mock_post_success(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        if not str(url).endswith("/chat/completions"):
            return await orig_post(self, url, **kwargs)
        payload = {
            "id": "chatcmpl-123",
            "model": "gpt-4o-mini",
            "choices": [
                {
                    "index": 0,
                    "message": {
                        "role": "assistant",
                        "content": json.dumps(
                            {
                                "verdict": "comment",
                                "score": 84,
                                "summary": "Minor maintainability note from mocked LLM.",
                                "issues": [
                                    {
                                        "title": "Missing docstring",
                                        "severity": "low",
                                        "category": "maintainability",
                                        "file_path": "app/mod.py",
                                        "line_number": 2,
                                        "evidence_snippet": "def helper(x):",
                                        "description": "Add docstring for public helper.",
                                        "suggestion": "Document parameters and return type.",
                                        "needs_manual_confirmation": False,
                                    }
                                ],
                            }
                        ),
                    },
                }
            ],
            "usage": {"prompt_tokens": 1200, "completion_tokens": 300, "total_tokens": 1500},
        }
        return httpx.Response(200, json=payload, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_post_success)

    diff_ok = (
        "diff --git a/app/mod.py b/app/mod.py\n"
        "--- a/app/mod.py\n"
        "+++ b/app/mod.py\n"
        "@@ -1,1 +1,3 @@\n"
        "+def helper(x):\n"
        "+    return x + 1\n"
    )
    create_ok = await client.post(
        "/api/reviews",
        headers=auth_headers(token),
        json={"title": "Live Mocked LLM", "raw_diff": diff_ok},
    )
    assert create_ok.status_code == 201
    rev_id = UUID(create_ok.json()["id"])
    await wait_for_review_task(rev_id)

    detail = await client.get(f"/api/reviews/{rev_id}", headers=auth_headers(token))
    assert detail.status_code == 200
    body = detail.json()
    assert body["status"] == "completed"
    assert body["verdict"] == "comment"
    assert body["score"] == 84
    assert body["is_fallback"] is False
    assert body["total_tokens"] == 1500
    assert body["estimated_cost_usd"] > 0.0

    # Verify single LLMUsageLog row (no double-logging)
    logs = list(
        (await db_session.execute(select(LLMUsageLog).where(LLMUsageLog.review_id == rev_id)))
        .scalars()
        .all()
    )
    assert len(logs) == 1
    assert logs[0].status == "success"
    assert logs[0].total_tokens == 1500

    # Now test live LLM failure -> status="failed", SSE event: failed, LLMUsageLog(status="error")
    async def _mock_post_fail(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        if not str(url).endswith("/chat/completions"):
            return await orig_post(self, url, **kwargs)
        return httpx.Response(503, text="Upstream overloaded", request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_post_fail)

    create_fail = await client.post(
        "/api/reviews",
        headers=auth_headers(token),
        json={"title": "Failing LLM", "raw_diff": diff_ok},
    )
    assert create_fail.status_code == 201
    fail_id = UUID(create_fail.json()["id"])
    await wait_for_review_task(fail_id)

    fail_detail = await client.get(f"/api/reviews/{fail_id}", headers=auth_headers(token))
    assert fail_detail.status_code == 200
    assert fail_detail.json()["status"] == "failed"
    assert fail_detail.json()["error_message"]

    fail_stream = await client.get(f"/api/reviews/{fail_id}/stream", headers=auth_headers(token))
    fail_frames = _parse_sse_frames(fail_stream.text)
    assert fail_frames[-1][0] == "failed"

    fail_logs = list(
        (await db_session.execute(select(LLMUsageLog).where(LLMUsageLog.review_id == fail_id)))
        .scalars()
        .all()
    )
    assert len(fail_logs) == 1
    assert fail_logs[0].status == "error"


def test_diff_processor_non_git_hunk_collision() -> None:
    non_git_diff = "\n".join(
        [
            "--- packages/web/Package-Lock.json",
            "+++ packages/web/Package-Lock.json",
            "@@ -1,1 +1,1 @@",
            "-old",
            "+new",
            "--- app/query.sql",
            "+++ app/query.sql",
            "@@ -1,2 +1,2 @@",
            " SELECT 1;",
            "--- old sql comment",
            "+++ new sql marker",
        ]
    )
    res = process_diff(non_git_diff)
    assert res.ignored_files == ["packages/web/Package-Lock.json"]
    assert len(res.kept_files) == 1
    assert res.kept_files[0].file_path == "app/query.sql"
    assert (2, "++ new sql marker") in res.kept_files[0].added_lines


@pytest.mark.asyncio
async def test_create_review_concurrent_idempotency_no_missing_greenlet(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    reg = await register_user(client, "concurrent_user", "concurrent@example.com", "Password123!")
    token = reg.json()["access_token"]
    headers = {**auth_headers(token), "Idempotency-Key": "burst-idem-key-1"}
    diff_body = (
        "diff --git a/app/calc.py b/app/calc.py\n"
        "--- a/app/calc.py\n"
        "+++ b/app/calc.py\n"
        "@@ -1,1 +1,2 @@\n"
        " def avg(total: float, count: int) -> float:\n"
        "+    return total / count if count > 0 else 0.0\n"
    )
    payload = {"title": "Concurrent PR", "raw_diff": diff_body}

    responses = await asyncio.gather(
        *(client.post("/api/reviews", headers=headers, json=payload) for _ in range(8))
    )
    statuses = sorted(r.status_code for r in responses)
    assert statuses == [200, 200, 200, 200, 200, 200, 200, 201]

    ids = {r.json()["id"] for r in responses}
    assert len(ids) == 1
    created = [r.json() for r in responses if r.status_code == 201]
    deduped = [r.json() for r in responses if r.status_code == 200]
    assert len(created) == 1
    assert created[0]["deduplicated"] is False
    assert len(deduped) == 7
    assert all(item["deduplicated"] is True for item in deduped)

    rows = list(
        (
            await db_session.execute(
                select(Review).where(Review.idempotency_key == "burst-idem-key-1")
            )
        )
        .scalars()
        .all()
    )
    assert len(rows) == 1
    await wait_for_review_task(rows[0].id)


@pytest.mark.asyncio
async def test_create_review_raw_diff_validation_and_non_git_unified_diff(
    client: httpx.AsyncClient,
) -> None:
    reg = await register_user(client, "diffval", "diffval@example.com", "Password123!")
    token = reg.json()["access_token"]

    for invalid_diff in ("", "   \n\t  \n", "not a valid git diff at all", "--- just a markdown rule"):
        resp = await client.post(
            "/api/reviews",
            headers=auth_headers(token),
            json={"title": "Invalid Diff", "raw_diff": invalid_diff},
        )
        assert resp.status_code == 422, f"Expected 422 for {invalid_diff!r}, got {resp.status_code}"

    # Valid non-git unified diff with leading context-line space and trailing newline must pass unmodified
    non_git_unified = (
        "--- app/calc.py\n"
        "+++ app/calc.py\n"
        "@@ -1,2 +1,3 @@\n"
        " def safe_div(a: float, b: float) -> float:\n"
        "+    if b == 0:\n"
        "+        return 0.0\n"
        "     return a / b\n"
    )
    ok_resp = await client.post(
        "/api/reviews",
        headers=auth_headers(token),
        json={"title": "Non-Git Unified Diff", "raw_diff": non_git_unified},
    )
    assert ok_resp.status_code == 201
    review_id = ok_resp.json()["id"]
    await wait_for_review_task(UUID(review_id))

    detail_resp = await client.get(f"/api/reviews/{review_id}", headers=auth_headers(token))
    assert detail_resp.status_code == 200
    detail = detail_resp.json()
    assert detail["status"] == "completed"
    assert detail["raw_diff"] == non_git_unified

    # Leading space before hunk header (e.g., context/whitespace around diff) is not stripped
    padded_unified = "\n" + non_git_unified
    padded_resp = await client.post(
        "/api/reviews",
        headers=auth_headers(token),
        json={"title": "Padded Unified Diff", "raw_diff": padded_unified},
    )
    assert padded_resp.status_code == 201
    padded_id = padded_resp.json()["id"]
    await wait_for_review_task(UUID(padded_id))

    padded_detail = await client.get(f"/api/reviews/{padded_id}", headers=auth_headers(token))
    assert padded_detail.status_code == 200
    assert padded_detail.json()["raw_diff"] == padded_unified


@pytest.mark.asyncio
async def test_reviews_null_bytes_and_idempotency_header_length_return_422(
    client: httpx.AsyncClient,
) -> None:
    reg = await register_user(client, "nullrev", "nullrev@example.com", "Password123!")
    token = reg.json()["access_token"]
    valid_diff = "--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n+x = 1\n"

    # NUL byte in raw_diff -> 422
    resp_diff = await client.post(
        "/api/reviews",
        headers=auth_headers(token),
        json={"title": "Null Diff", "raw_diff": "--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n+\x00"},
    )
    assert resp_diff.status_code == 422

    # NUL byte in metadata fields -> 422
    for field in ("title", "repo_name", "branch", "commit_sha", "idempotency_key"):
        payload: dict[str, Any] = {"raw_diff": valid_diff, field: "bad\x00value"}
        resp_meta = await client.post(
            "/api/reviews",
            headers=auth_headers(token),
            json=payload,
        )
        assert resp_meta.status_code == 422, f"Expected 422 for NUL in {field}, got {resp_meta.status_code}"

    # NUL byte or >255 chars in Idempotency-Key header -> 422
    resp_hdr_null = await client.post(
        "/api/reviews",
        headers={**auth_headers(token), "Idempotency-Key": "key\x00bad"},
        json={"raw_diff": valid_diff},
    )
    assert resp_hdr_null.status_code == 422

    resp_hdr_long = await client.post(
        "/api/reviews",
        headers={**auth_headers(token), "Idempotency-Key": "k" * 256},
        json={"raw_diff": valid_diff},
    )
    assert resp_hdr_long.status_code == 422

    # NUL byte in GET /api/reviews?q= -> 422
    resp_q = await client.get("/api/reviews", params={"q": "abc\x00def"}, headers=auth_headers(token))
    assert resp_q.status_code == 422


@pytest.mark.asyncio
async def test_sse_stream_emits_diff_truncated_and_notes_for_60001_trailing_newline_diff(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "LLM_API_KEY", "")
    reg = await register_user(client, "sse60k", "sse60k@example.com", "Password123!")
    token = reg.json()["access_token"]

    diff_60001 = _build_exact_diff(60001, trailing_newline=True)
    assert diff_60001.endswith("\n")

    create_resp = await client.post(
        "/api/reviews",
        headers=auth_headers(token),
        json={"title": "SSE 60001 Boundary", "raw_diff": diff_60001},
    )
    assert create_resp.status_code == 201
    review_id = create_resp.json()["id"]
    await wait_for_review_task(UUID(review_id))

    # Replay SSE frames
    stream_resp = await client.get(f"/api/reviews/{review_id}/stream", headers=auth_headers(token))
    assert stream_resp.status_code == 200
    frames = _parse_sse_frames(stream_resp.text)

    llm_stage = [p for name, p in frames if name == "stage" and p["step"] == "llm_review"]
    assert len(llm_stage) == 1
    assert llm_stage[0]["meta"]["diff_truncated"] is True
    assert any("待人工确认" in note for note in llm_stage[0]["meta"]["preprocessing_notes"])

    completed_frames = [p for name, p in frames if name == "completed"]
    assert len(completed_frames) == 1
    assert completed_frames[0]["meta"]["diff_truncated"] is True
    assert any("待人工确认" in note for note in completed_frames[0]["meta"]["preprocessing_notes"])

    # DB-fallback SSE frame after clearing replay buffer
    review_event_bus.clear_review(UUID(review_id))
    fb_resp = await client.get(f"/api/reviews/{review_id}/stream", headers=auth_headers(token))
    assert fb_resp.status_code == 200
    fb_frames = _parse_sse_frames(fb_resp.text)
    assert len(fb_frames) == 1
    assert fb_frames[0][0] == "completed"
    assert fb_frames[0][1]["meta"]["diff_truncated"] is True
    assert any("待人工确认" in note for note in fb_frames[0][1]["meta"]["preprocessing_notes"])


def test_diff_processor_and_fallback_strip_git_prefix_only_once() -> None:
    diff_a_dir = (
        "diff --git a/a/foo.py b/a/foo.py\n"
        "--- a/a/foo.py\n"
        "+++ b/a/foo.py\n"
        "@@ -1,1 +1,2 @@\n"
        " def calc(total: float, count: int) -> float:\n"
        "+    return total / count\n"
        "diff --git a/b/bar.py b/b/bar.py\n"
        "--- a/b/bar.py\n"
        "+++ b/b/bar.py\n"
        "@@ -1,1 +1,2 @@\n"
        " def safe(x: int) -> int:\n"
        "+    return x + 1\n"
    )
    proc = process_diff(diff_a_dir)
    assert [kf.file_path for kf in proc.kept_files] == ["a/foo.py", "b/bar.py"]

    fb = fallback_review_diff(diff_a_dir)
    assert len(fb.issues) == 1
    assert fb.issues[0].file_path == "a/foo.py"


def test_diff_processor_and_fallback_quoted_git_paths_and_subdirs() -> None:
    quoted_diff = (
        'diff --git "a/my file.py" "b/my file.py"\n'
        '--- "a/my file.py"\n'
        '+++ "b/my file.py"\n'
        "@@ -1,1 +1,2 @@\n"
        " def f(x: float, y: float) -> float:\n"
        "+    return x / y\n"
        'diff --git "a/a/my file.py" "b/a/my file.py"\n'
        '--- "a/a/my file.py"\n'
        '+++ "b/a/my file.py"\n'
        "@@ -1,1 +1,2 @@\n"
        " def g(total: float, count: int) -> float:\n"
        "+    return total / count\n"
        'diff --git "a/b/my file.py" "b/b/my file.py"\n'
        '--- "a/b/my file.py"\n'
        '+++ "b/b/my file.py"\n'
        "@@ -1,1 +1,2 @@\n"
        " def h(val: int) -> int:\n"
        "+    return val + 1\n"
    )
    proc = process_diff(quoted_diff)
    assert [kf.file_path for kf in proc.kept_files] == [
        "my file.py",
        "a/my file.py",
        "b/my file.py",
    ]

    fb = fallback_review_diff(quoted_diff)
    assert [issue.file_path for issue in fb.issues] == ["my file.py", "a/my file.py"]

    # Deleted quoted file (git diff)
    deleted_git = (
        'diff --git "a/del file.py" "b/del file.py"\n'
        '--- "a/del file.py"\n'
        "+++ /dev/null\n"
        "@@ -1,1 +0,0 @@\n"
        "-x = 1\n"
    )
    proc_del = process_diff(deleted_git)
    assert [kf.file_path for kf in proc_del.kept_files] == ["del file.py"]

    # Non-git unified diff with quoted +++ / --- headers
    nongit_quoted = (
        '--- "a/a/sub file.py"\n'
        '+++ "b/a/sub file.py"\n'
        "@@ -1,1 +1,2 @@\n"
        " def p(a: float, b: float) -> float:\n"
        "+    return a / b\n"
    )
    proc_nongit = process_diff(nongit_quoted)
    assert [kf.file_path for kf in proc_nongit.kept_files] == ["a/sub file.py"]

    fb_nongit = fallback_review_diff(nongit_quoted)
    assert [issue.file_path for issue in fb_nongit.issues] == ["a/sub file.py"]


def test_fallback_multi_division_context_line_and_coerce_token_non_finite() -> None:
    from app.llm.client import _coerce_token_count

    assert _coerce_token_count(float("inf"), 42) == 42
    assert _coerce_token_count(float("-inf"), 42) == 42
    assert _coerce_token_count(float("nan"), 42) == 42

    multi_div_diff = (
        "diff --git a/app/multi.py b/app/multi.py\n"
        "--- a/app/multi.py\n"
        "+++ b/app/multi.py\n"
        "@@ -1,5 +1,3 @@\n"
        " def combine(a: float, other: float, b: float, count: float) -> float:\n"
        "-    if count == 0:\n"
        "-        return 0.0\n"
        "     return (a / other) + (b / count)\n"
    )
    fb = fallback_review_diff(multi_div_diff)
    assert len(fb.issues) == 1
    assert fb.issues[0].file_path == "app/multi.py"
    assert "count" in fb.issues[0].title


def test_review_event_bus_evicts_pinned_reviews_after_unsubscribe() -> None:
    from uuid import uuid4

    bus = ReviewEventBus(max_tracked_reviews=2)
    r1, r2, r3 = uuid4(), uuid4(), uuid4()

    # Start r1 and pin it with a live subscriber before terminal event
    bus.publish_event(
        review_id=r1,
        status="parsing",
        step="parsing",
        step_status="running",
        progress=20,
        message="parsing",
    )
    _, _, q1 = bus.subscribe(r1)
    assert q1 is not None

    bus.publish_event(
        review_id=r1,
        status="completed",
        step="completed",
        step_status="completed",
        progress=100,
        message="done1",
    )
    bus.publish_event(
        review_id=r2,
        status="completed",
        step="completed",
        step_status="completed",
        progress=100,
        message="done2",
    )
    # r3 triggers eviction: r1 is pinned so r2 is evicted, r1 remains re-queued
    bus.publish_event(
        review_id=r3,
        status="completed",
        step="completed",
        step_status="completed",
        progress=100,
        message="done3",
    )
    assert r1 in bus._history
    assert r2 not in bus._history
    assert len(bus._history) == 2

    # Pin a and b with max_tracked_reviews=1 so history exceeds bound while both are pinned
    bus2 = ReviewEventBus(max_tracked_reviews=1)
    a, b = uuid4(), uuid4()
    _, _, qa = bus2.subscribe(a)
    _, _, qb = bus2.subscribe(b)
    assert qa is not None and qb is not None
    for rid in (a, b):
        bus2.publish_event(
            review_id=rid,
            status="completed",
            step="completed",
            step_status="completed",
            progress=100,
            message="done",
        )
    assert len(bus2._history) == 2

    # Unsubscribing qa triggers eviction of a immediately, restoring bound <= 1
    bus2.unsubscribe(a, qa)
    assert a not in bus2._history
    assert len(bus2._history) <= 1


@pytest.mark.asyncio
async def test_sse_stream_releases_db_session_before_streaming(
    test_engine: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from httpx import ASGITransport
    from sqlalchemy.ext.asyncio import async_sessionmaker

    session_maker = async_sessionmaker(
        bind=test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
    open_sessions = 0

    async def _counting_get_db() -> AsyncGenerator[AsyncSession, None]:
        nonlocal open_sessions
        open_sessions += 1
        try:
            async with session_maker() as session:
                yield session
        finally:
            open_sessions -= 1

    app.dependency_overrides[get_db] = _counting_get_db
    try:
        async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
            reg = await register_user(ac, "sse_pool", "sse_pool@example.com", "Password123!")
            token = reg.json()["access_token"]
            assert open_sessions == 0

            # Delay LLM slightly so stream stays open in non-terminal state
            monkeypatch.setattr(settings, "LLM_API_KEY", "sk-slow-test")
            orig_post = httpx.AsyncClient.post

            async def _slow_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
                if not str(url).endswith("/chat/completions"):
                    return await orig_post(self, url, **kwargs)
                await asyncio.sleep(0.25)
                return httpx.Response(
                    200,
                    json={
                        "model": "gpt-4o-mini",
                        "choices": [
                            {
                                "message": {
                                    "content": json.dumps(
                                        {
                                            "verdict": "approve",
                                            "score": 95,
                                            "summary": "Clean.",
                                            "issues": [],
                                        }
                                    )
                                }
                            }
                        ],
                        "usage": {"prompt_tokens": 10, "completion_tokens": 10, "total_tokens": 20},
                    },
                    request=httpx.Request("POST", url),
                )

            monkeypatch.setattr(httpx.AsyncClient, "post", _slow_post)

            diff_body = "--- a/app/ok.py\n+++ b/app/ok.py\n@@ -1 +1 @@\n+x = 1\n"
            create_resp = await ac.post(
                "/api/reviews",
                headers=auth_headers(token),
                json={"title": "Pool Leak Check", "raw_diff": diff_body},
            )
            assert create_resp.status_code == 201
            review_id = create_resp.json()["id"]

            observed_open_while_streaming: list[int] = []
            async with ac.stream(
                "GET",
                f"/api/reviews/{review_id}/stream",
                headers=auth_headers(token),
            ) as stream_resp:
                assert stream_resp.status_code == 200
                async for line in stream_resp.aiter_lines():
                    if line.startswith("data:"):
                        observed_open_while_streaming.append(open_sessions)
                        if '"status":"completed"' in line or '"status": "completed"' in line:
                            break

            assert observed_open_while_streaming, "Expected SSE data lines"
            assert all(cnt == 0 for cnt in observed_open_while_streaming), (
                f"Expected 0 open DB sessions while streaming, saw {observed_open_while_streaming}"
            )
            await wait_for_review_task(UUID(review_id))
    finally:
        app.dependency_overrides.clear()
