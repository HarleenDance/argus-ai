"""Tests for GitHub webhook HMAC-SHA256 validation, event filtering, PR diff fetch, and comment postback."""

from __future__ import annotations

import hashlib
import hmac
import json
from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID

import httpx
import pytest
import pytest_asyncio

from app.core.config import settings
from app.services import github_service
from app.services.review_runner import drain_review_tasks, wait_for_review_task
from tests.conftest import auth_headers, register_user


@pytest_asyncio.fixture(autouse=True)
async def _cleanup_review_tasks() -> AsyncGenerator[None, None]:
    yield
    await drain_review_tasks()


def _sign(body: bytes, secret: str) -> str:
    return "sha256=" + hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()


@pytest.mark.asyncio
async def test_webhook_signature_validation_and_event_filtering(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    secret = "test-webhook-secret-123"
    monkeypatch.setattr(settings, "GITHUB_WEBHOOK_SECRET", secret)
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    monkeypatch.setattr(settings, "LLM_API_KEY", "")

    ping_body = json.dumps({"zen": "Keep it logically awesome."}).encode("utf-8")

    # Missing signature -> 401
    missing = await client.post(
        "/api/webhooks/github",
        content=ping_body,
        headers={"Content-Type": "application/json", "X-GitHub-Event": "ping"},
    )
    assert missing.status_code == 401

    # Invalid signature -> 403
    invalid = await client.post(
        "/api/webhooks/github",
        content=ping_body,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "ping",
            "X-Hub-Signature-256": "sha256=deadbeef",
        },
    )
    assert invalid.status_code == 403

    # Valid ping -> 200
    ping_ok = await client.post(
        "/api/webhooks/github",
        content=ping_body,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "ping",
            "X-Hub-Signature-256": _sign(ping_body, secret),
        },
    )
    assert ping_ok.status_code == 200
    assert ping_ok.json()["status"] == "ok"

    # Non-PR event -> 200 ignored
    push_body = json.dumps({"repository": {"full_name": "acme/argus"}}).encode("utf-8")
    push_resp = await client.post(
        "/api/webhooks/github",
        content=push_body,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "push",
            "X-Hub-Signature-256": _sign(push_body, secret),
        },
    )
    assert push_resp.status_code == 200
    assert push_resp.json()["status"] == "ignored"

    # Unsupported PR action (closed) -> 200 ignored
    closed_body = json.dumps(
        {
            "action": "closed",
            "repository": {"full_name": "acme/argus"},
            "pull_request": {
                "number": 7,
                "title": "Close PR",
                "head": {"ref": "feat/x", "sha": "abc111"},
            },
        }
    ).encode("utf-8")
    closed_resp = await client.post(
        "/api/webhooks/github",
        content=closed_body,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-Hub-Signature-256": _sign(closed_body, secret),
        },
    )
    assert closed_resp.status_code == 200
    assert closed_resp.json()["status"] == "ignored"


@pytest.mark.asyncio
async def test_webhook_pr_diff_fetch_review_and_comment_postback(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    secret = "gh-secret-xyz"
    monkeypatch.setattr(settings, "GITHUB_WEBHOOK_SECRET", secret)
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "ghp_test_token_1234567890")
    monkeypatch.setattr(settings, "LLM_API_KEY", "")

    fetched_calls: list[tuple[str, int]] = []
    posted_comments: list[dict[str, Any]] = []

    sample_pr_diff = (
        "diff --git a/src/query.py b/src/query.py\n"
        "--- a/src/query.py\n"
        "+++ b/src/query.py\n"
        "@@ -1,2 +1,3 @@\n"
        " def load(cursor, user_id: str):\n"
        '+    cursor.execute(f"SELECT * FROM accounts WHERE id = \'{user_id}\'")\n'
    )

    async def _mock_fetch_pr_diff(
        repo_full_name: str,
        pr_number: int,
        **kwargs: Any,
    ) -> str:
        fetched_calls.append((repo_full_name, pr_number))
        return sample_pr_diff

    async def _mock_post_pr_comment(
        repo_full_name: str,
        pr_number: int,
        body_markdown: str,
        **kwargs: Any,
    ) -> bool:
        posted_comments.append(
            {"repo": repo_full_name, "pr_number": pr_number, "body": body_markdown}
        )
        return True

    monkeypatch.setattr(github_service, "fetch_pr_diff", _mock_fetch_pr_diff)
    monkeypatch.setattr(github_service, "post_pr_comment", _mock_post_pr_comment)

    for action, sha in (("opened", "sha-open-1"), ("synchronize", "sha-sync-2"), ("reopened", "sha-reopen-3")):
        pr_payload = json.dumps(
            {
                "action": action,
                "repository": {"full_name": "acme/argus-core"},
                "pull_request": {
                    "number": 42,
                    "title": f"PR {action}",
                    "head": {"ref": "feat/security", "sha": sha},
                },
            }
        ).encode("utf-8")
        resp = await client.post(
            "/api/webhooks/github",
            content=pr_payload,
            headers={
                "Content-Type": "application/json",
                "X-GitHub-Event": "pull_request",
                "X-Hub-Signature-256": _sign(pr_payload, secret),
            },
        )
        assert resp.status_code == 202
        body = resp.json()
        assert body["status"] == "accepted"
        assert body["pr_number"] == 42
        assert body["repo"] == "acme/argus-core"
        await wait_for_review_task(UUID(body["review_id"]))

    assert len(fetched_calls) == 3
    assert len(posted_comments) == 3
    assert "REQUEST CHANGES" in posted_comments[0]["body"]
    assert "src/query.py:2" in posted_comments[0]["body"]

    # Duplicate delivery with same sha -> 202 returning same review_id, no duplicate comment
    dup_payload = json.dumps(
        {
            "action": "opened",
            "repository": {"full_name": "acme/argus-core"},
            "pull_request": {
                "number": 42,
                "title": "PR opened",
                "head": {"ref": "feat/security", "sha": "sha-open-1"},
            },
        }
    ).encode("utf-8")
    dup_resp = await client.post(
        "/api/webhooks/github",
        content=dup_payload,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-Hub-Signature-256": _sign(dup_payload, secret),
        },
    )
    assert dup_resp.status_code == 202
    assert dup_resp.json()["message"] == "Duplicate webhook delivery"
    assert len(posted_comments) == 3

    # Register admin to inspect webhook reviews via ?view=admin
    reg_admin = await register_user(client, "admin_wh", "admin_wh@example.com", "Password123!")
    admin_token = reg_admin.json()["access_token"]

    admin_list = await client.get("/api/reviews?view=admin", headers=auth_headers(admin_token))
    assert admin_list.status_code == 200
    items = admin_list.json()["items"]
    assert len(items) == 3
    assert all(item["source"] == "github_webhook" for item in items)
    assert all(item["github_comment_posted"] is True for item in items)


@pytest.mark.asyncio
async def test_webhook_rejects_null_bytes_with_422_and_handles_long_idem_and_diff_nul(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    secret = "wh-null-secret"
    monkeypatch.setattr(settings, "GITHUB_WEBHOOK_SECRET", secret)
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    monkeypatch.setattr(settings, "LLM_API_KEY", "")

    base_payload: dict[str, Any] = {
        "action": "opened",
        "repository": {"full_name": "acme/argus"},
        "pull_request": {
            "number": 99,
            "title": "Valid PR",
            "head": {"ref": "feat/ok", "sha": "abc123"},
        },
    }

    bad_variants = [
        {**base_payload, "repository": {"full_name": "acme/bad\x00repo"}},
        {
            **base_payload,
            "pull_request": {
                "number": 99,
                "title": "Bad\x00Title",
                "head": {"ref": "feat/ok", "sha": "abc123"},
            },
        },
        {
            **base_payload,
            "pull_request": {
                "number": 99,
                "title": "Valid PR",
                "head": {"ref": "feat/\x00bad", "sha": "abc123"},
            },
        },
        {
            **base_payload,
            "pull_request": {
                "number": 99,
                "title": "Valid PR",
                "head": {"ref": "feat/ok", "sha": "abc\x00123"},
            },
        },
    ]
    for bad in bad_variants:
        body = json.dumps(bad).encode("utf-8")
        resp = await client.post(
            "/api/webhooks/github",
            content=body,
            headers={
                "Content-Type": "application/json",
                "X-GitHub-Event": "pull_request",
                "X-Hub-Signature-256": _sign(body, secret),
            },
        )
        assert resp.status_code == 422

    # Upstream fetch_pr_diff containing \x00 + long repo/sha > 255 chars -> 202 and sanitized cleanly
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "ghp_test_token")

    async def _mock_fetch_nul_diff(repo_full_name: str, pr_number: int, **kwargs: Any) -> str:
        return "--- a/f.py\n+++ b/f.py\n@@ -1 +1 @@\n+x = 'a\x00b'\n"

    async def _mock_post_comment(
        repo_full_name: str,
        pr_number: int,
        body_markdown: str,
        **kwargs: Any,
    ) -> bool:
        return True

    monkeypatch.setattr(github_service, "fetch_pr_diff", _mock_fetch_nul_diff)
    monkeypatch.setattr(github_service, "post_pr_comment", _mock_post_comment)

    long_payload = {
        "action": "opened",
        "repository": {"full_name": "org/" + ("r" * 240)},
        "pull_request": {
            "number": 100,
            "title": "Long Idem Key PR",
            "head": {"ref": "feat/long", "sha": "s" * 80},
        },
    }
    long_body = json.dumps(long_payload).encode("utf-8")
    ok_resp = await client.post(
        "/api/webhooks/github",
        content=long_body,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-Hub-Signature-256": _sign(long_body, secret),
        },
    )
    assert ok_resp.status_code == 202
    rev_id = UUID(ok_resp.json()["review_id"])
    await wait_for_review_task(rev_id)

    reg_admin = await register_user(client, "wh_admin_2", "wh_admin_2@example.com", "Password123!")
    admin_token = reg_admin.json()["access_token"]
    detail_resp = await client.get(
        f"/api/reviews/{rev_id}?view=admin",
        headers=auth_headers(admin_token),
    )
    assert detail_resp.status_code == 200
    detail = detail_resp.json()
    assert len(detail["idempotency_key"]) <= 255
    assert "\x00" not in detail["raw_diff"]


@pytest.mark.asyncio
async def test_webhook_fetch_pr_diff_failure_fails_review_never_posts_approve(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    secret = "wh-fail-secret"
    monkeypatch.setattr(settings, "GITHUB_WEBHOOK_SECRET", secret)
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "ghp_test_token")
    monkeypatch.setattr(settings, "LLM_API_KEY", "")

    posted_comments: list[dict[str, Any]] = []

    async def _mock_fetch_fail(repo_full_name: str, pr_number: int, **kwargs: Any) -> str:
        req = httpx.Request("GET", f"https://api.github.com/repos/{repo_full_name}/pulls/{pr_number}")
        resp = httpx.Response(404, text="Not Found", request=req)
        raise httpx.HTTPStatusError("404 Not Found", request=req, response=resp)

    async def _mock_post_comment(
        repo_full_name: str,
        pr_number: int,
        body_markdown: str,
        **kwargs: Any,
    ) -> bool:
        posted_comments.append({"repo": repo_full_name, "pr_number": pr_number, "body": body_markdown})
        return True

    monkeypatch.setattr(github_service, "fetch_pr_diff", _mock_fetch_fail)
    monkeypatch.setattr(github_service, "post_pr_comment", _mock_post_comment)

    payload = json.dumps(
        {
            "action": "opened",
            "repository": {"full_name": "acme/private-repo"},
            "pull_request": {
                "number": 77,
                "title": "Fetch fails PR",
                "head": {"ref": "feat/fail", "sha": "deadbeef1234"},
            },
        }
    ).encode("utf-8")
    resp = await client.post(
        "/api/webhooks/github",
        content=payload,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-Hub-Signature-256": _sign(payload, secret),
        },
    )
    assert resp.status_code == 202
    rev_id = UUID(resp.json()["review_id"])
    await wait_for_review_task(rev_id)

    assert len(posted_comments) == 0

    reg_admin = await register_user(client, "wh_fail_admin", "wh_fail_admin@example.com", "Password123!")
    admin_token = reg_admin.json()["access_token"]

    detail_resp = await client.get(f"/api/reviews/{rev_id}?view=admin", headers=auth_headers(admin_token))
    assert detail_resp.status_code == 200
    detail = detail_resp.json()
    assert detail["status"] == "failed"
    assert detail["github_comment_posted"] is False
    assert detail["verdict"] is None
    assert "Failed to fetch" in (detail["error_message"] or "")

    stream_resp = await client.get(f"/api/reviews/{rev_id}/stream?view=admin", headers=auth_headers(admin_token))
    assert stream_resp.status_code == 200
    assert "event: failed" in stream_resp.text


@pytest.mark.asyncio
async def test_webhook_ignored_closed_without_head_and_malformed_payloads(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Empty GITHUB_WEBHOOK_SECRET must reject with 403 (never bypass HMAC check)
    monkeypatch.setattr(settings, "GITHUB_WEBHOOK_SECRET", "")
    ping_bytes = b'{"zen":"ok"}'
    no_secret_resp = await client.post(
        "/api/webhooks/github",
        content=ping_bytes,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "ping",
            "X-Hub-Signature-256": "sha256=anything",
        },
    )
    assert no_secret_resp.status_code == 403

    secret = "wh-edge-secret"
    monkeypatch.setattr(settings, "GITHUB_WEBHOOK_SECRET", secret)

    # Ignored closed action missing pull_request.head -> 200 ignored (GAP-11)
    closed_no_head = json.dumps(
        {
            "action": "closed",
            "repository": {"full_name": "acme/argus"},
            "pull_request": {"number": 88, "title": "No head PR"},
        }
    ).encode("utf-8")
    resp_closed = await client.post(
        "/api/webhooks/github",
        content=closed_no_head,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-Hub-Signature-256": _sign(closed_no_head, secret),
        },
    )
    assert resp_closed.status_code == 200
    assert resp_closed.json()["status"] == "ignored"

    # Malformed JSON and non-UTF8 bodies -> 400
    for bad_bytes in (b"{not-json", b"\xff\xfe\xfd"):
        resp_bad = await client.post(
            "/api/webhooks/github",
            content=bad_bytes,
            headers={
                "Content-Type": "application/json",
                "X-GitHub-Event": "pull_request",
                "X-Hub-Signature-256": _sign(bad_bytes, secret),
            },
        )
        assert resp_bad.status_code == 400
