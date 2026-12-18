from __future__ import annotations

import hashlib
import hmac
import json
from pathlib import Path

import httpx
import pytest

from helpers import (
    CANONICAL_CLEAN_DIFF,
    CANONICAL_DIV_ZERO_DIFF,
    CANONICAL_MULTI_DEFECT_WITH_IGNORED_DIFF,
    CANONICAL_N_PLUS_ONE_DIFF,
    CANONICAL_SECRET_DIFF,
    CANONICAL_SQLI_DIFF,
    E2EConfig,
    LOCKFILE_ONLY_DIFF,
    SSEHttpError,
    build_diff,
    build_exact_length_diff,
    build_oversized_diff,
    collect_sse_events,
    is_valid_uuid,
    make_github_pr_payload,
    make_tampered_jwt,
    parse_dotenv_file,
    serialize_json_bytes,
    sign_github_payload,
)


pytestmark = pytest.mark.offline


def test_serialize_json_bytes_and_hmac_signing() -> None:
    payload = {"action": "opened", "number": 42, "title": "fix: SQL 注入"}
    raw_bytes = serialize_json_bytes(payload)
    assert isinstance(raw_bytes, bytes)
    assert json.loads(raw_bytes.decode("utf-8")) == payload

    secret = "test-webhook-secret-123"
    sig = sign_github_payload(raw_bytes, secret)
    expected_hex = hmac.new(secret.encode("utf-8"), raw_bytes, hashlib.sha256).hexdigest()
    assert sig == f"sha256={expected_hex}"
    assert len(expected_hex) == 64


def test_parse_dotenv_file_handles_quotes_comments_and_missing(tmp_path: Path) -> None:
    missing = tmp_path / "does_not_exist.env"
    assert parse_dotenv_file(missing) == {}

    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                "# Comment line",
                "GITHUB_WEBHOOK_SECRET='my_secret_value'",
                'LLM_API_KEY="sk-demo-key"',
                "export ARGUS_BASE_URL=http://localhost:8080 # trailing comment",
                "EMPTY_VAL=",
                "MALFORMED_LINE_WITHOUT_EQUALS",
            ]
        ),
        encoding="utf-8",
    )
    parsed = parse_dotenv_file(env_file)
    assert parsed == {
        "GITHUB_WEBHOOK_SECRET": "my_secret_value",
        "LLM_API_KEY": "sk-demo-key",
        "ARGUS_BASE_URL": "http://localhost:8080",
        "EMPTY_VAL": "",
    }


def test_parse_dotenv_file_handles_bom_and_quoted_hash_comments(tmp_path: Path) -> None:
    bom_env = tmp_path / ".env.bom"
    bom_env.write_bytes(
        (
            "\ufeffGITHUB_WEBHOOK_SECRET=bom_secret\n"
            'QUOTED_WITH_COMMENT="quoted_secret" # inline comment\n'
            "SINGLE_WITH_COMMENT='single_secret' # inline comment\n"
            'HASH_INSIDE_QUOTES="abc#123"\n'
            'HASH_INSIDE_QUOTES_AND_COMMENT="abc#123" # trailing comment\n'
            "SINGLE_HASH_AND_COMMENT='xyz#789' # trailing\n"
            'EMPTY_QUOTED="" # empty\n'
            "EMPTY_SINGLE='' # empty\n"
            'ESCAPED_DOUBLE="say \\"hi\\" # ok" # comment\n'
        ).encode("utf-8")
    )
    parsed = parse_dotenv_file(bom_env)
    assert parsed == {
        "GITHUB_WEBHOOK_SECRET": "bom_secret",
        "QUOTED_WITH_COMMENT": "quoted_secret",
        "SINGLE_WITH_COMMENT": "single_secret",
        "HASH_INSIDE_QUOTES": "abc#123",
        "HASH_INSIDE_QUOTES_AND_COMMENT": "abc#123",
        "SINGLE_HASH_AND_COMMENT": "xyz#789",
        "EMPTY_QUOTED": "",
        "EMPTY_SINGLE": "",
        "ESCAPED_DOUBLE": 'say "hi" # ok',
    }


def test_e2e_config_reads_env_and_dotenv_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / ".env").write_text(
        "GITHUB_WEBHOOK_SECRET=from-dotenv-secret\n",
        encoding="utf-8",
    )
    monkeypatch.delenv("ARGUS_GITHUB_WEBHOOK_SECRET", raising=False)
    monkeypatch.delenv("GITHUB_WEBHOOK_SECRET", raising=False)
    monkeypatch.setenv("ARGUS_BASE_URL", "http://127.0.0.1:8080/")

    cfg = E2EConfig.from_env(repo_root=tmp_path)
    assert cfg.base_url == "http://127.0.0.1:8080"
    assert cfg.github_webhook_secret == "from-dotenv-secret"

    monkeypatch.setenv("ARGUS_GITHUB_WEBHOOK_SECRET", "override-secret")
    cfg2 = E2EConfig.from_env(repo_root=tmp_path)
    assert cfg2.github_webhook_secret == "override-secret"


def test_diff_generators_and_boundary_lengths() -> None:
    for canonical in (
        CANONICAL_SQLI_DIFF,
        CANONICAL_SECRET_DIFF,
        CANONICAL_DIV_ZERO_DIFF,
        CANONICAL_N_PLUS_ONE_DIFF,
        CANONICAL_CLEAN_DIFF,
    ):
        assert "diff --git " in canonical
        assert "@@ " in canonical

    assert "frontend/package-lock.json" in CANONICAL_MULTI_DEFECT_WITH_IGNORED_DIFF
    assert "frontend/dist/bundle.min.js" in CANONICAL_MULTI_DEFECT_WITH_IGNORED_DIFF
    assert "package-lock.json" in LOCKFILE_ONLY_DIFF
    assert "pnpm-lock.yaml" in LOCKFILE_ONLY_DIFF
    assert "dist/vendor.min.js" in LOCKFILE_ONLY_DIFF

    exact_60k = build_exact_length_diff(60000)
    assert len(exact_60k) == 60000
    assert exact_60k.startswith("diff --git a/backend/large_clean.py b/backend/large_clean.py\n")

    oversized = build_oversized_diff(min_chars=60500, include_ignored=True)
    assert len(oversized) >= 60500
    assert "yarn.lock" in oversized
    assert "SELECT id, username, role FROM users" in oversized

    custom = build_diff([("src/a.py", ["x = 1"]), ("src/b.py", ["y = 2"])])
    assert "a/src/a.py" in custom and "a/src/b.py" in custom


def test_collect_sse_events_completed_and_failed_with_mock_transport() -> None:
    review_id = "11111111-1111-4111-8111-111111111111"
    assert is_valid_uuid(review_id)
    assert not is_valid_uuid("not-a-uuid")

    sse_body = (
        f"event: stage\ndata: {json.dumps({'review_id': review_id, 'status': 'parsing', 'step': 'parsing', 'step_status': 'running', 'progress': 25, 'message': 'Parsing diff', 'meta': {}, 'timestamp': '2026-12-02T00:00:00Z'})}\n\n"
        f"event: stage\ndata: {json.dumps({'review_id': review_id, 'status': 'llm_review', 'step': 'llm_review', 'step_status': 'running', 'progress': 60, 'message': 'Analyzing', 'meta': {}, 'timestamp': '2026-12-02T00:00:01Z'})}\n\n"
        f"event: completed\ndata: {json.dumps({'review_id': review_id, 'status': 'completed', 'step': 'completed', 'step_status': 'completed', 'progress': 100, 'message': 'Done', 'meta': {'verdict': 'approve', 'score': 95, 'issues_count': 0}, 'timestamp': '2026-12-02T00:00:02Z'})}\n\n"
    ).encode("utf-8")

    failed_body = (
        f"event: stage\ndata: {json.dumps({'review_id': review_id, 'status': 'parsing', 'step': 'parsing', 'step_status': 'running', 'progress': 20, 'message': 'Parsing', 'meta': {}, 'timestamp': '2026-12-02T00:00:00Z'})}\n\n"
        f"event: failed\ndata: {json.dumps({'review_id': review_id, 'status': 'failed', 'step': 'failed', 'step_status': 'failed', 'progress': 100, 'message': 'Invalid diff', 'error': 'Parse failure', 'timestamp': '2026-12-02T00:00:01Z'})}\n\n"
    ).encode("utf-8")

    def _handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/completed/stream"):
            return httpx.Response(
                200,
                headers={"Content-Type": "text/event-stream", "X-Accel-Buffering": "no"},
                content=sse_body,
            )
        if request.url.path.endswith("/failed/stream"):
            return httpx.Response(
                200,
                headers={"Content-Type": "text/event-stream"},
                content=failed_body,
            )
        return httpx.Response(403, json={"detail": "Forbidden"})

    with httpx.Client(
        base_url="http://mock.local",
        transport=httpx.MockTransport(_handler),
    ) as client:
        completed = collect_sse_events(client, "/api/reviews/completed/stream")
        assert completed.headers.get("x-accel-buffering") == "no"
        assert [e.event for e in completed.events] == ["stage", "stage", "completed"]
        assert completed.terminal_event is not None
        assert completed.terminal_event.data_json is not None
        assert completed.terminal_event.data_json["meta"]["score"] == 95

        failed = collect_sse_events(client, "/api/reviews/failed/stream")
        assert [e.event for e in failed.events] == ["stage", "failed"]
        assert failed.terminal_event is not None
        assert failed.terminal_event.data_json is not None
        assert failed.terminal_event.data_json["status"] == "failed"

        with pytest.raises(SSEHttpError) as exc_info:
            collect_sse_events(client, "/api/reviews/forbidden/stream")
        assert exc_info.value.status_code == 403


def test_tampered_jwt_and_webhook_payload_builders() -> None:
    tok_bad = make_tampered_jwt()
    tok_exp = make_tampered_jwt(expired=True)
    assert tok_bad.count(".") == 2
    assert tok_exp.count(".") == 2
    assert tok_bad != tok_exp

    pr_payload = make_github_pr_payload("opened", pr_number=77, repo_full_name="acme/api")
    assert pr_payload["action"] == "opened"
    assert pr_payload["number"] == 77
    assert pr_payload["repository"]["full_name"] == "acme/api"
