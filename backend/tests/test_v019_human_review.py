"""v0.19.0 human review: auto-fix patch approval gate and manual review of reports."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID

import httpx
import pytest
import pytest_asyncio

from app.services.autofix_runner import drain_autofix_tasks
from app.services.review_runner import drain_review_tasks
from tests.conftest import auth_headers, register_user


@pytest_asyncio.fixture(autouse=True)
async def _cleanup_background_tasks() -> AsyncGenerator[None, None]:
    yield
    await drain_review_tasks()
    await drain_autofix_tasks()


_VULN_DIFF = (
    "diff --git a/app/pay.py b/app/pay.py\n"
    "--- a/app/pay.py\n"
    "+++ b/app/pay.py\n"
    "@@ -1,3 +1,9 @@\n"
    " import sqlite3\n"
    "+import sys\n"
    "+\n"
    "+\n"
    " def get_user(conn, username):\n"
    '-    return conn.execute("SELECT * FROM users WHERE name = \'" + username + "\'").fetchall()\n'
    '+    sql = "SELECT * FROM users WHERE name = \'" + username + "\'"\n'
    '+    return conn.execute(sql).fetchall()\n'
    "+\n"
    "+\n"
    "+def split_amount(total, parts):\n"
    "+    return total / parts\n"
)


async def _completed_review_with_issue(
    client: httpx.AsyncClient, headers: dict[str, str], title: str
) -> tuple[UUID, dict[str, Any]]:
    created = await client.post(
        "/api/reviews", headers=headers, json={"title": title, "raw_diff": _VULN_DIFF}
    )
    assert created.status_code == 201, created.text
    review_id = UUID(created.json()["id"])
    await drain_review_tasks()
    detail = (await client.get(f"/api/reviews/{review_id}", headers=headers)).json()
    assert detail["status"] == "completed"
    issues = detail["issues"]
    assert issues
    return review_id, issues[0]


async def _generated_fix(
    client: httpx.AsyncClient, headers: dict[str, str], title: str
) -> UUID:
    """Complete a review and generate a (fallback) auto-fix for its first issue."""
    _, issue = await _completed_review_with_issue(client, headers, title)
    issue_id = UUID(issue["id"])
    started = await client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert started.status_code == 200, started.text
    await drain_autofix_tasks()
    fix = (await client.get(f"/api/issues/{issue_id}/auto-fix", headers=headers)).json()["fix"]
    assert fix["status"] == "completed"
    assert fix["review_status"] == "unreviewed"
    return issue_id


@pytest.mark.asyncio
async def test_autofix_review_gate_before_apply(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "hr_owner", "hr_owner@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    issue_id = await _generated_fix(client, headers, "HumanReview Gate Review")

    # A freshly generated patch cannot be applied without human approval.
    blocked = await client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert blocked.status_code == 409

    # Rejecting the patch keeps apply blocked.
    rejected = await client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "rejected", "comment": "改错了，参数顺序不对"},
    )
    assert rejected.status_code == 200, rejected.text
    fix = rejected.json()["fix"]
    assert fix["review_status"] == "rejected"
    assert fix["review_comment"] == "改错了，参数顺序不对"
    assert fix["reviewed_at"] is not None
    still_blocked = await client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert still_blocked.status_code == 409

    # Re-review with approval unlocks the apply.
    approved = await client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "approved", "comment": "复核通过"},
    )
    assert approved.status_code == 200
    assert approved.json()["fix"]["review_status"] == "approved"

    applied = await client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert applied.status_code == 200, applied.text
    body = applied.json()
    assert body["created"] is True
    assert body["issue"]["status"] == "resolved"

    # Once applied, further review attempts 409 (verdict is frozen).
    late = await client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "rejected"},
    )
    assert late.status_code == 409

    # Idempotent re-apply still works after the gate.
    again = await client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert again.status_code == 200
    assert again.json()["created"] is False


@pytest.mark.asyncio
async def test_autofix_review_guards(client: httpx.AsyncClient) -> None:
    reg_a = await register_user(client, "hr_guard_a", "hr_guard_a@example.com", "Password123!")
    reg_b = await register_user(client, "hr_guard_b", "hr_guard_b@example.com", "Password123!")
    headers_a = auth_headers(reg_a.json()["access_token"])
    headers_b = auth_headers(reg_b.json()["access_token"])

    issue_id = await _generated_fix(client, headers_a, "HumanReview Guard Review")

    # Unknown issue 404s.
    ghost = await client.post(
        "/api/issues/00000000-0000-0000-0000-000000000000/auto-fix/review",
        headers=headers_a,
        json={"verdict": "approved"},
    )
    assert ghost.status_code == 404

    # Cross-user review is forbidden.
    forbidden = await client.post(
        f"/api/issues/{issue_id}/auto-fix/review", headers=headers_b, json={"verdict": "approved"}
    )
    assert forbidden.status_code == 403

    # Invalid verdict is rejected by schema validation.
    invalid = await client.post(
        f"/api/issues/{issue_id}/auto-fix/review", headers=headers_a, json={"verdict": "maybe"}
    )
    assert invalid.status_code == 422

    # Reviewing a never-generated fix 404s.
    _, issue_b = await _completed_review_with_issue(client, headers_b, "HumanReview B Review")
    missing = await client.post(
        f"/api/issues/{issue_b['id']}/auto-fix/review", headers=headers_b, json={"verdict": "approved"}
    )
    assert missing.status_code == 404


@pytest.mark.asyncio
async def test_autofix_regeneration_resets_review(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "hr_reset", "hr_reset@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    issue_id = await _generated_fix(client, headers, "HumanReview Reset Review")

    approved = await client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "approved", "comment": "第一版通过"},
    )
    assert approved.status_code == 200

    # Regenerating clears the review verdict: apply is gated again.
    regenerated = await client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert regenerated.status_code == 200
    assert regenerated.json()["fix"]["review_status"] == "unreviewed"
    await drain_autofix_tasks()

    fix = (await client.get(f"/api/issues/{issue_id}/auto-fix", headers=headers)).json()["fix"]
    assert fix["status"] == "completed"
    assert fix["review_status"] == "unreviewed"
    assert fix["review_comment"] is None
    gated = await client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert gated.status_code == 409

    reapproved = await client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "approved"},
    )
    assert reapproved.status_code == 200
    applied = await client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert applied.status_code == 200


@pytest.mark.asyncio
async def test_manual_review_of_report_flow(client: httpx.AsyncClient) -> None:
    reg = await register_user(client, "hr_report", "hr_report@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])

    review_id, _ = await _completed_review_with_issue(client, headers, "HumanReview Report")

    # Approve the AI verdict with a comment.
    approved = await client.post(
        f"/api/reviews/{review_id}/manual-review",
        headers=headers,
        json={"verdict": "approved", "comment": "结论合理，问题定位准确"},
    )
    assert approved.status_code == 200, approved.text
    detail = approved.json()
    assert detail["manual_review_status"] == "approved"
    assert detail["manual_review_comment"] == "结论合理，问题定位准确"
    assert detail["manual_reviewed_at"] is not None
    assert detail["issues"]  # detail payload keeps issues

    # Re-review overwrites the previous verdict.
    rejected = await client.post(
        f"/api/reviews/{review_id}/manual-review",
        headers=headers,
        json={"verdict": "rejected", "comment": "误报，改判"},
    )
    assert rejected.status_code == 200
    assert rejected.json()["manual_review_status"] == "rejected"

    # List summaries expose the manual review state too.
    summaries = (await client.get("/api/reviews", headers=headers)).json()["items"]
    row = [r for r in summaries if r["id"] == str(review_id)][0]
    assert row["manual_review_status"] == "rejected"

    # Rerunning the AI review clears the manual verdict.
    rerun = await client.post(f"/api/reviews/{review_id}/rerun", headers=headers)
    assert rerun.status_code == 200
    await drain_review_tasks()
    refreshed = (await client.get(f"/api/reviews/{review_id}", headers=headers)).json()
    assert refreshed["status"] == "completed"
    assert refreshed["manual_review_status"] is None
    assert refreshed["manual_review_comment"] is None

    # Notifications were queued for both verdicts.
    notifications = (await client.get("/api/notifications", headers=headers)).json()["items"]
    manual = [n for n in notifications if n["title"].startswith("人工复核")]
    assert len(manual) >= 2


@pytest.mark.asyncio
async def test_manual_review_guards(client: httpx.AsyncClient) -> None:
    reg_a = await register_user(client, "hr_mg_a", "hr_mg_a@example.com", "Password123!")
    reg_b = await register_user(client, "hr_mg_b", "hr_mg_b@example.com", "Password123!")
    headers_a = auth_headers(reg_a.json()["access_token"])
    headers_b = auth_headers(reg_b.json()["access_token"])

    review_id, _ = await _completed_review_with_issue(client, headers_a, "HumanReview MG")

    # Unknown review 404s.
    ghost = await client.post(
        "/api/reviews/00000000-0000-0000-0000-000000000000/manual-review",
        headers=headers_a,
        json={"verdict": "approved"},
    )
    assert ghost.status_code == 404

    # Cross-user review is forbidden.
    forbidden = await client.post(
        f"/api/reviews/{review_id}/manual-review", headers=headers_b, json={"verdict": "approved"}
    )
    assert forbidden.status_code == 403

    # Invalid verdict is rejected.
    invalid = await client.post(
        f"/api/reviews/{review_id}/manual-review", headers=headers_a, json={"verdict": "maybe"}
    )
    assert invalid.status_code == 422

    # A still-running review cannot be manually reviewed (409).
    created = await client.post(
        "/api/reviews",
        headers=headers_a,
        json={"title": "HumanReview Running", "raw_diff": _VULN_DIFF},
    )
    running_id = created.json()["id"]
    running = await client.post(
        f"/api/reviews/{running_id}/manual-review", headers=headers_a, json={"verdict": "approved"}
    )
    assert running.status_code == 409
