from __future__ import annotations

from typing import Callable

import pytest

from helpers import (
    CANONICAL_CLEAN_DIFF,
    CANONICAL_MULTI_DEFECT_WITH_IGNORED_DIFF,
    CANONICAL_SECRET_DIFF,
    CANONICAL_SQLI_DIFF,
    ApiClient,
    E2EConfig,
    build_oversized_diff,
    make_github_pr_payload,
    unique_suffix,
)


pytestmark = pytest.mark.tier4


def test_t4_scen_01_multi_file_pr_quality_gate_and_clean_followup(
    user_a: ApiClient,
) -> None:
    # Step 1: Multi-defect PR with ignored lockfile & bundle.min.js
    bad_resp = user_a.create_review(
        CANONICAL_MULTI_DEFECT_WITH_IGNORED_DIFF,
        title=f"PR #12: Auth & Orders Refactor {unique_suffix()}",
        repo_name="acme/core-backend",
        branch="feat/orders-v2",
    )
    assert bad_resp.status_code == 201
    bad_id = bad_resp.json()["id"]

    sse = user_a.stream_review(bad_id)
    assert sse.terminal_event is not None
    assert sse.terminal_event.event == "completed"

    bad_detail = user_a.get_review(bad_id).json()
    assert bad_detail["status"] == "completed"
    assert bad_detail["verdict"] in {"request_changes", "comment"}
    assert "frontend/package-lock.json" in bad_detail["ignored_files"]
    assert "frontend/dist/bundle.min.js" in bad_detail["ignored_files"]
    assert len(bad_detail["issues"]) >= 3

    issue_files = {iss["file_path"] for iss in bad_detail["issues"]}
    assert "frontend/package-lock.json" not in issue_files
    assert "frontend/dist/bundle.min.js" not in issue_files
    assert any(
        f in issue_files
        for f in (
            "backend/auth_repo.py",
            "backend/config.py",
            "backend/metrics.py",
            "backend/orders_service.py",
        )
    )

    # Step 2: Developer fixes issues and submits clean follow-up PR
    clean_resp = user_a.create_review(
        CANONICAL_CLEAN_DIFF,
        title=f"PR #13: Parameterized & Guarded Math {unique_suffix()}",
        repo_name="acme/core-backend",
        branch="fix/orders-v2-clean",
    )
    assert clean_resp.status_code == 201
    clean_sse = user_a.stream_review(clean_resp.json()["id"])
    assert clean_sse.terminal_event is not None
    assert clean_sse.terminal_event.event == "completed"

    clean_detail = user_a.get_review(clean_resp.json()["id"]).json()
    assert clean_detail["verdict"] == "approve"
    assert clean_detail["score"] >= 85
    assert clean_detail["score"] > bad_detail["score"]
    assert clean_detail["issues"] == []


def test_t4_scen_02_multi_user_team_triage_workflow(
    admin_session: ApiClient,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    dev1 = register_unique_user(prefix="t4_dev1", display_name="Team Dev 1")
    dev2 = register_unique_user(prefix="t4_dev2", display_name="Team Dev 2")

    r_dev1 = dev1.create_review(
        CANONICAL_SQLI_DIFF,
        title=f"Dev1 SQLi PR {unique_suffix()}",
        repo_name="acme/web-api",
    ).json()
    r_dev2 = dev2.create_review(
        CANONICAL_SECRET_DIFF,
        title=f"Dev2 Secret PR {unique_suffix()}",
        repo_name="acme/billing",
    ).json()

    d_dev1 = dev1.wait_for_review_completion(r_dev1["id"])
    d_dev2 = dev2.wait_for_review_completion(r_dev2["id"])
    assert len(d_dev1["issues"]) >= 1
    assert len(d_dev2["issues"]) >= 1

    # Confirm mutual isolation
    assert {r["id"] for r in dev1.list_reviews(view="user").json()["items"]} == {r_dev1["id"]}
    assert {r["id"] for r in dev2.list_reviews(view="user").json()["items"]} == {r_dev2["id"]}

    # Dev1 generates fix prompts and resolves all of Dev1's issues to 0
    for issue in d_dev1["issues"]:
        fp = dev1.fix_prompt(issue["id"])
        assert fp.status_code == 200
        assert len(fp.json()["prompt_markdown"].strip()) > 0
        patch = dev1.patch_issue(issue["id"], status="resolved")
        assert patch.status_code == 200

    dev1_dash = dev1.dashboard().json()
    assert dev1_dash["open_issues_count"] == 0
    assert dev1_dash["resolved_issues_count"] == len(d_dev1["issues"])

    # Admin inspects team-wide admin view
    adm_reviews = {r["id"] for r in admin_session.list_reviews(view="admin", limit=100).json()["items"]}
    assert r_dev1["id"] in adm_reviews
    assert r_dev2["id"] in adm_reviews

    adm_open_ids = {i["id"] for i in admin_session.list_issues(view="admin", status="open").json()["items"]}
    for iss1 in d_dev1["issues"]:
        assert iss1["id"] not in adm_open_ids
    for iss2 in d_dev2["issues"]:
        assert iss2["id"] in adm_open_ids

    # Admin updates own display name & checks global stats
    new_adm_name = f"Argus Lead {unique_suffix()}"
    patch_me = admin_session.patch_me(display_name=new_adm_name)
    assert patch_me.status_code == 200
    assert patch_me.json()["display_name"] == new_adm_name

    adm_stats = admin_session.stats(view="admin").json()
    assert adm_stats["completed_reviews"] >= 2
    assert adm_stats["total_tokens"] >= 0
    assert float(adm_stats["total_cost_usd"]) >= 0.0
    assert adm_stats["average_duration_ms"] >= 0


def test_t4_scen_03_large_monorepo_diff_truncation_and_idempotent_ci_retry(
    user_a: ApiClient,
) -> None:
    monorepo_diff = build_oversized_diff(min_chars=65_000, include_ignored=True)
    assert len(monorepo_diff) >= 65_000
    ci_key = f"ci-run-{unique_suffix()}"

    first = user_a.create_review(
        monorepo_diff,
        title=f"Monorepo Bulk PR {unique_suffix()}",
        repo_name="acme/monorepo",
        branch="ci/release-cut",
        header_idempotency_key=ci_key,
    )
    assert first.status_code == 201
    first_data = first.json()
    assert first_data["deduplicated"] is False

    # Simulated CI network timeout retry with identical Idempotency-Key
    retry = user_a.create_review(
        monorepo_diff,
        title=first_data["title"],
        repo_name="acme/monorepo",
        branch="ci/release-cut",
        header_idempotency_key=ci_key,
    )
    assert retry.status_code == 200
    retry_data = retry.json()
    assert retry_data["deduplicated"] is True
    assert retry_data["id"] == first_data["id"]

    sse = user_a.stream_review(first_data["id"])
    assert sse.terminal_event is not None
    assert sse.terminal_event.event == "completed"

    detail = user_a.get_review(first_data["id"]).json()
    assert detail["diff_truncated"] is True
    assert detail["original_diff_chars"] > 60000
    assert detail["processed_diff_chars"] <= 60000
    assert "yarn.lock" in detail["ignored_files"]
    assert len(detail["preprocessing_notes"]) >= 1

    listed = user_a.list_reviews().json()
    assert listed["total"] == 1


def test_t4_scen_04_github_pr_webhook_lifecycle_and_admin_triage(
    admin_session: ApiClient,
    user_a: ApiClient,
    e2e_config: E2EConfig,
) -> None:
    if not e2e_config.github_webhook_secret:
        pytest.skip("GITHUB_WEBHOOK_SECRET not configured in env or .env.")

    secret = e2e_config.github_webhook_secret
    repo_name = f"octocat/argus-lifecycle-{unique_suffix()}"

    r_open = admin_session.send_webhook(
        "pull_request",
        make_github_pr_payload("opened", pr_number=101, repo_full_name=repo_name),
        secret=secret,
    )
    assert r_open.status_code == 202
    r1_id = r_open.json()["review_id"]

    r_sync = admin_session.send_webhook(
        "pull_request",
        make_github_pr_payload(
            "synchronize",
            pr_number=101,
            repo_full_name=repo_name,
            head_sha="fedcba9876543210fedcba9876543210fedcba98",
        ),
        secret=secret,
    )
    assert r_sync.status_code == 202
    r2_id = r_sync.json()["review_id"]
    assert r1_id != r2_id

    r_closed = admin_session.send_webhook(
        "pull_request",
        make_github_pr_payload("closed", pr_number=101, repo_full_name=repo_name),
        secret=secret,
    )
    assert r_closed.status_code == 200
    assert r_closed.json()["status"] == "ignored"

    # Admin sees both webhook reviews under view=admin
    adm_list = admin_session.list_reviews(view="admin", limit=100).json()
    adm_ids = {item["id"] for item in adm_list["items"]}
    assert r1_id in adm_ids
    assert r2_id in adm_ids

    d1 = admin_session.wait_for_review_completion(r1_id, view="admin")
    d2 = admin_session.wait_for_review_completion(r2_id, view="admin")
    assert d1["source"] == "github_webhook"
    assert d1["pr_number"] == 101
    assert d2["source"] == "github_webhook"
    assert d2["pr_number"] == 101

    if d1.get("issues"):
        issue_id = d1["issues"][0]["id"]
        assert admin_session.fix_prompt(issue_id, view="admin").status_code == 200
        assert admin_session.patch_issue(issue_id, status="resolved", view="admin").status_code == 200

    # Regular developer cannot see webhook reviews
    dev_ids = {item["id"] for item in user_a.list_reviews(view="user", limit=100).json()["items"]}
    assert r1_id not in dev_ids
    assert r2_id not in dev_ids
    assert user_a.get_review(r1_id, view="user").status_code == 403
