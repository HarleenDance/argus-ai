from __future__ import annotations

import time

import pytest

from helpers import (
    CANONICAL_DIV_ZERO_DIFF,
    CANONICAL_N_PLUS_ONE_DIFF,
    CANONICAL_SECRET_DIFF,
    CANONICAL_SQLI_DIFF,
    ApiClient,
    E2EConfig,
    make_github_pr_payload,
    unique_suffix,
)


pytestmark = pytest.mark.tier3


def test_t3_flow_01_manual_review_sse_issue_resolve_dashboard_stats(user_a: ApiClient) -> None:
    resp = user_a.create_review(
        CANONICAL_SQLI_DIFF + CANONICAL_SECRET_DIFF,
        title=f"Flow01_{unique_suffix()}",
    )
    assert resp.status_code == 201
    review_id = resp.json()["id"]

    collected = user_a.stream_review(review_id)
    assert collected.terminal_event is not None
    assert collected.terminal_event.event == "completed"
    terminal_meta = collected.terminal_event.data_json["meta"]  # type: ignore[index]

    detail = user_a.get_review(review_id).json()
    assert detail["status"] == "completed"
    assert detail["score"] == terminal_meta["score"]
    assert detail["verdict"] == terminal_meta["verdict"]

    issues_resp = user_a.list_issues(review_id=review_id)
    assert issues_resp.status_code == 200
    issues_data = issues_resp.json()
    issue_ids_from_list = {i["id"] for i in issues_data["items"]}
    issue_ids_from_detail = {i["id"] for i in detail["issues"]}
    assert issue_ids_from_list == issue_ids_from_detail
    total_issues = len(detail["issues"])
    assert total_issues >= 1

    last_patch = None
    for idx, issue in enumerate(detail["issues"]):
        patch = user_a.patch_issue(issue["id"], status="resolved")
        assert patch.status_code == 200
        last_patch = patch.json()
        assert last_patch["review_open_count"] == total_issues - (idx + 1)

    assert last_patch is not None
    assert last_patch["review_open_count"] == 0
    assert last_patch["scope_open_count"] == 0

    dash = user_a.dashboard().json()
    assert dash["open_issues_count"] == 0
    assert dash["resolved_issues_count"] == total_issues
    assert dash["total_issues_count"] == total_issues

    stats = user_a.stats().json()
    assert stats["total_reviews"] == 1
    assert stats["completed_reviews"] == 1
    assert stats["total_issues"] == total_issues
    assert stats["open_issues"] == 0
    assert stats["resolved_issues"] == total_issues
    assert float(stats["average_score"]) == pytest.approx(float(detail["score"]), abs=0.5)
    assert stats["total_tokens"] == detail["total_tokens"]
    assert float(stats["total_cost_usd"]) == pytest.approx(float(detail["estimated_cost_usd"]), abs=1e-6)
    assert stats["average_duration_ms"] >= 0


def test_t3_flow_02_patch_issue_count_consistency_on_resolve_and_reopen(
    user_a: ApiClient,
) -> None:
    r1_id = user_a.create_review(
        CANONICAL_SQLI_DIFF + CANONICAL_SECRET_DIFF,
        title=f"Flow02_R1_{unique_suffix()}",
    ).json()["id"]
    r2_id = user_a.create_review(
        CANONICAL_DIV_ZERO_DIFF,
        title=f"Flow02_R2_{unique_suffix()}",
    ).json()["id"]

    d1 = user_a.wait_for_review_completion(r1_id)
    d2 = user_a.wait_for_review_completion(r2_id)
    assert len(d1["issues"]) >= 2
    assert len(d2["issues"]) >= 1

    total_open_initial = len(d1["issues"]) + len(d2["issues"])
    target_issue_id = d1["issues"][0]["id"]

    # Resolve 1 issue in R1
    res_patch = user_a.patch_issue(target_issue_id, status="resolved").json()
    assert res_patch["review_open_count"] == len(d1["issues"]) - 1
    assert res_patch["scope_open_count"] == total_open_initial - 1

    dash_mid = user_a.dashboard().json()
    open_list_mid = user_a.list_issues(status="open").json()
    stats_mid = user_a.stats().json()
    assert dash_mid["open_issues_count"] == total_open_initial - 1
    assert open_list_mid["total"] == total_open_initial - 1
    assert stats_mid["open_issues"] == total_open_initial - 1

    # Reopen that issue
    reopen_patch = user_a.patch_issue(target_issue_id, status="open").json()
    assert reopen_patch["review_open_count"] == len(d1["issues"])
    assert reopen_patch["scope_open_count"] == total_open_initial

    dash_end = user_a.dashboard().json()
    open_list_end = user_a.list_issues(status="open").json()
    stats_end = user_a.stats().json()
    assert dash_end["open_issues_count"] == total_open_initial
    assert open_list_end["total"] == total_open_initial
    assert stats_end["open_issues"] == total_open_initial


def test_t3_flow_03_dual_view_admin_and_user_cross_visibility(
    admin_session: ApiClient,
    user_a: ApiClient,
) -> None:
    r_admin_id = admin_session.create_review(
        CANONICAL_N_PLUS_ONE_DIFF,
        title=f"DualAdmin_{unique_suffix()}",
    ).json()["id"]
    r_user_id = user_a.create_review(
        CANONICAL_SQLI_DIFF,
        title=f"DualUser_{unique_suffix()}",
    ).json()["id"]

    d_admin = admin_session.wait_for_review_completion(r_admin_id)
    d_user = user_a.wait_for_review_completion(r_user_id)
    assert len(d_admin["issues"]) >= 1
    assert len(d_user["issues"]) >= 1
    user_issue_id = d_user["issues"][0]["id"]

    # User view=user sees only user's own review & issues
    user_revs = {i["id"] for i in user_a.list_reviews(view="user").json()["items"]}
    assert r_user_id in user_revs
    assert r_admin_id not in user_revs

    # Admin view=user sees admin's own review and excludes user_a's review
    adm_user_revs = {i["id"] for i in admin_session.list_reviews(view="user", limit=100).json()["items"]}
    assert r_admin_id in adm_user_revs
    assert r_user_id not in adm_user_revs

    # Admin view=admin sees BOTH
    adm_all_revs = {i["id"] for i in admin_session.list_reviews(view="admin", limit=100).json()["items"]}
    assert r_admin_id in adm_all_revs
    assert r_user_id in adm_all_revs

    user_dash_before = user_a.dashboard(view="user").json()

    # Admin resolves user_a's issue under view=admin -> updates user_a's view=user dashboard
    patch_resp = admin_session.patch_issue(user_issue_id, status="resolved", view="admin")
    assert patch_resp.status_code == 200

    user_dash_after = user_a.dashboard(view="user").json()
    assert user_dash_after["open_issues_count"] == user_dash_before["open_issues_count"] - 1
    assert user_dash_after["resolved_issues_count"] == user_dash_before["resolved_issues_count"] + 1


def test_t3_flow_04_webhook_review_visible_in_admin_view_isolated_from_user_view(
    admin_session: ApiClient,
    user_a: ApiClient,
    e2e_config: E2EConfig,
) -> None:
    if not e2e_config.github_webhook_secret:
        pytest.skip("GITHUB_WEBHOOK_SECRET not configured in env or .env.")

    suffix = unique_suffix()
    repo_name = f"octocat/argus-flow04-{suffix}"
    payload = make_github_pr_payload(
        "opened",
        pr_number=404,
        repo_full_name=repo_name,
        head_sha=f"{suffix}def5678901234567890abcdef12345678"[:40],
    )
    wh_resp = admin_session.send_webhook(
        "pull_request",
        payload,
        secret=e2e_config.github_webhook_secret,
    )
    assert wh_resp.status_code == 202
    review_id = wh_resp.json()["review_id"]

    adm_all = {i["id"] for i in admin_session.list_reviews(view="admin", limit=100).json()["items"]}
    assert review_id in adm_all

    adm_detail = admin_session.get_review(review_id, view="admin").json()
    assert adm_detail["source"] == "github_webhook"

    user_revs = {i["id"] for i in user_a.list_reviews(view="user", limit=100).json()["items"]}
    adm_own = {i["id"] for i in admin_session.list_reviews(view="user", limit=100).json()["items"]}
    assert review_id not in user_revs
    assert review_id not in adm_own

    assert user_a.get_review(review_id, view="user").status_code == 403


def test_t3_flow_05_sse_bearer_vs_query_token_parity_and_active_status(
    user_a: ApiClient,
) -> None:
    review_id = user_a.create_review(
        CANONICAL_SQLI_DIFF,
        title=f"Flow05_SSE_{unique_suffix()}",
    ).json()["id"]

    sse_bearer = user_a.stream_review(review_id, use_bearer=True, use_query_token=False)
    sse_query = user_a.stream_review(review_id, use_bearer=False, use_query_token=True)

    assert sse_bearer.terminal_event is not None
    assert sse_query.terminal_event is not None
    assert sse_bearer.terminal_event.event == "completed"
    assert sse_query.terminal_event.event == "completed"

    meta_b = sse_bearer.terminal_event.data_json["meta"]  # type: ignore[index]
    meta_q = sse_query.terminal_event.data_json["meta"]  # type: ignore[index]
    assert meta_b["score"] == meta_q["score"]
    assert meta_b["verdict"] == meta_q["verdict"]
    assert meta_b["issues_count"] == meta_q["issues_count"]

    deadline = time.monotonic() + 5.0
    status_body = user_a.active_status().json()
    while status_body["running"] and time.monotonic() < deadline:
        time.sleep(0.15)
        status_body = user_a.active_status().json()
    assert status_body["running"] is False
    assert review_id not in status_body["active_review_ids"]


def test_t3_flow_06_fix_prompt_preserves_issue_status_and_stats_consistency(
    user_a: ApiClient,
) -> None:
    rev_id = user_a.create_review(
        CANONICAL_SECRET_DIFF,
        title=f"Flow06_Fix_{unique_suffix()}",
    ).json()["id"]
    detail = user_a.wait_for_review_completion(rev_id)
    assert len(detail["issues"]) >= 1
    issue_id = detail["issues"][0]["id"]

    issues_before = user_a.list_issues(review_id=rev_id).json()
    stats_before = user_a.stats().json()

    fp_resp = user_a.fix_prompt(issue_id)
    assert fp_resp.status_code == 200
    fp_data = fp_resp.json()
    assert fp_data["issue_id"] == issue_id
    assert len(fp_data["prompt_markdown"].strip()) > 0
    assert len(fp_data["verification_steps"]) >= 1

    issues_after = user_a.list_issues(review_id=rev_id).json()
    stats_after = user_a.stats().json()

    assert issues_after["open_count"] == issues_before["open_count"]
    assert issues_after["resolved_count"] == issues_before["resolved_count"]
    assert stats_after["open_issues"] == stats_before["open_issues"]
    assert stats_after["total_issues"] == stats_before["total_issues"]
    assert stats_after["total_tokens"] >= stats_before["total_tokens"]
