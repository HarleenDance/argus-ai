from __future__ import annotations

import re
import time
from typing import Callable

import httpx
import pytest

from helpers import (
    CANONICAL_CLEAN_DIFF,
    CANONICAL_DIV_ZERO_DIFF,
    CANONICAL_N_PLUS_ONE_DIFF,
    CANONICAL_SECRET_DIFF,
    CANONICAL_SQLI_DIFF,
    VALID_CATEGORIES,
    VALID_ISSUE_STATUSES,
    VALID_REVIEW_STATUSES,
    VALID_SEVERITIES,
    VALID_VERDICTS,
    ApiClient,
    E2EConfig,
    build_diff,
    build_file_diff,
    build_oversized_diff,
    is_valid_uuid,
    make_github_pr_payload,
    unique_suffix,
)


pytestmark = pytest.mark.tier1


def _require_webhook_secret(config: E2EConfig) -> str:
    if not config.github_webhook_secret:
        pytest.skip(
            "GITHUB_WEBHOOK_SECRET is not configured in env or .env; "
            "set ARGUS_GITHUB_WEBHOOK_SECRET to run signed webhook tests."
        )
    return config.github_webhook_secret


# ---------------------------------------------------------------------------
# Area A: Health, Nginx Proxy & SPA Routing (T1-HLTH-01..06)
# ---------------------------------------------------------------------------


def test_t1_hlth_01_root_health(server_ready: str, http_client: httpx.Client) -> None:
    resp = http_client.get("/health")
    assert resp.status_code == 200
    assert "application/json" in resp.headers.get("content-type", "").lower()
    assert resp.json() == {"status": "ok", "version": "0.23.0"}


def test_t1_hlth_02_api_health(server_ready: str, http_client: httpx.Client) -> None:
    resp = http_client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body.get("status") == "ok"
    assert body.get("version") == "0.23.0"
    assert body.get("db") == "connected"


def test_t1_hlth_03_spa_entry_and_assets(server_ready: str, http_client: httpx.Client) -> None:
    resp = http_client.get("/")
    assert resp.status_code == 200
    assert "text/html" in resp.headers.get("content-type", "").lower()
    html = resp.text
    assert 'id="root"' in html or "id='root'" in html

    asset_matches = re.findall(r'(?:src|href)=["\'](/assets/[^"\']+)["\']', html)
    assert asset_matches, f"Expected built Vite /assets/ references in index.html, got:\n{html[:400]}"
    for asset_path in asset_matches[:4]:
        asset_resp = http_client.get(asset_path)
        assert asset_resp.status_code == 200, f"Asset {asset_path} returned {asset_resp.status_code}"


@pytest.mark.parametrize(
    "spa_route",
    [
        "/login",
        "/dashboard",
        "/submissions",
        "/reports",
        "/issues",
        "/stats",
        "/changelog",
        "/guide",
        "/settings",
    ],
)
def test_t1_hlth_04_spa_deep_link_fallback(
    server_ready: str,
    http_client: httpx.Client,
    spa_route: str,
) -> None:
    resp = http_client.get(spa_route)
    assert resp.status_code == 200
    assert "text/html" in resp.headers.get("content-type", "").lower()
    assert 'id="root"' in resp.text or "id='root'" in resp.text


def test_t1_hlth_05_sse_proxy_unbuffered_headers(user_a: ApiClient) -> None:
    create_resp = user_a.create_review(
        CANONICAL_CLEAN_DIFF,
        title=f"SSE Header Check {unique_suffix()}",
    )
    assert create_resp.status_code == 201
    review_id = create_resp.json()["id"]

    collected = user_a.stream_review(review_id)
    assert collected.status_code == 200
    assert collected.headers.get("content-type", "").lower().startswith("text/event-stream")
    assert collected.headers.get("x-accel-buffering", "").lower() == "no"
    assert collected.terminal_event is not None


def test_t1_hlth_06_large_body_within_nginx_limit(user_a: ApiClient) -> None:
    # Build ~200KB diff (well above 100KB, well below 10MB Nginx limit)
    large_diff = build_oversized_diff(min_chars=210_000)
    assert len(large_diff) >= 210_000

    resp = user_a.create_review(
        large_diff,
        title=f"Large Nginx Body {unique_suffix()}",
    )
    assert resp.status_code == 201, f"Expected 201 for ~200KB diff, got {resp.status_code}: {resp.text}"
    body = resp.json()
    detail = user_a.wait_for_review_completion(body["id"])
    assert detail["status"] == "completed"
    assert detail["original_diff_chars"] >= 210_000
    assert detail["diff_truncated"] is True


# ---------------------------------------------------------------------------
# Area B: Authentication & User Profile (T1-AUTH-01..06)
# ---------------------------------------------------------------------------


def test_t1_auth_01_first_user_admin_subsequent_user(
    admin_session: ApiClient,
    e2e_config: E2EConfig,
    http_client: httpx.Client,
) -> None:
    assert admin_session.user is not None
    assert admin_session.user["role"] == "admin"
    if admin_session.created_freshly:
        me_resp = admin_session.me()
        assert me_resp.status_code == 200
        assert me_resp.json()["role"] == "admin"

    suffix = unique_suffix()
    username = f"subseq_{suffix}"
    anon = ApiClient(http=http_client, config=e2e_config)
    reg_resp = anon.register(
        username=username,
        email=f"{username}@example.com",
        password="SubseqUser!2026",
        display_name="Subsequent Dev",
    )
    assert reg_resp.status_code == 201
    data = reg_resp.json()
    assert data["token_type"].lower() == "bearer"
    assert isinstance(data["access_token"], str) and len(data["access_token"]) > 10
    assert data["user"]["role"] == "user"
    assert data["user"]["username"] == username


def test_t1_auth_02_login_with_username(
    e2e_config: E2EConfig,
    http_client: httpx.Client,
    admin_session: ApiClient,
) -> None:
    assert admin_session.user is not None
    suffix = unique_suffix()
    username = f"login_u_{suffix}"
    email = f"{username}@example.com"
    password = "LoginUser!2026"

    anon = ApiClient(http=http_client, config=e2e_config)
    reg = anon.register(username=username, email=email, password=password, display_name="Login U")
    assert reg.status_code == 201

    login = anon.login(password, username=username)
    assert login.status_code == 200
    body = login.json()
    assert body["token_type"].lower() == "bearer"
    assert body["access_token"]
    assert body["user"]["username"] == username
    assert body["user"]["role"] == "user"


def test_t1_auth_03_login_with_email_and_username_or_email(
    e2e_config: E2EConfig,
    http_client: httpx.Client,
    admin_session: ApiClient,
) -> None:
    assert admin_session.user is not None
    suffix = unique_suffix()
    username = f"login_e_{suffix}"
    email = f"{username}@example.com"
    password = "LoginEmail!2026"

    anon = ApiClient(http=http_client, config=e2e_config)
    assert anon.register(username=username, email=email, password=password).status_code == 201

    resp_email = anon.login(password, email=email)
    assert resp_email.status_code == 200
    assert resp_email.json()["user"]["email"] == email

    resp_uoe_user = anon.login(password, username_or_email=username)
    assert resp_uoe_user.status_code == 200
    assert resp_uoe_user.json()["user"]["username"] == username

    resp_uoe_email = anon.login(password, username_or_email=email)
    assert resp_uoe_email.status_code == 200
    assert resp_uoe_email.json()["user"]["email"] == email


def test_t1_auth_04_get_auth_me_profile_and_integrations(user_a: ApiClient) -> None:
    resp = user_a.me()
    assert resp.status_code == 200
    me = resp.json()
    for required_key in ("id", "username", "email", "display_name", "role", "created_at", "integrations"):
        assert required_key in me, f"Missing {required_key} in /api/auth/me: {me}"
    assert is_valid_uuid(me["id"])
    assert me["role"] == "user"
    assert isinstance(me["integrations"], dict)


def test_t1_auth_05_patch_auth_me_updates_profile(user_a: ApiClient) -> None:
    new_name = f"Updated Dev {unique_suffix()}"
    new_email = f"updated_{unique_suffix()}@example.com"
    patch_resp = user_a.patch_me(display_name=new_name, email=new_email)
    assert patch_resp.status_code == 200
    updated = patch_resp.json()
    assert updated["display_name"] == new_name
    assert updated["email"] == new_email

    me_resp = user_a.me()
    assert me_resp.status_code == 200
    assert me_resp.json()["display_name"] == new_name
    assert me_resp.json()["email"] == new_email


def test_t1_auth_06_register_default_display_name(
    admin_session: ApiClient,
    e2e_config: E2EConfig,
    http_client: httpx.Client,
) -> None:
    assert admin_session.user is not None
    suffix = unique_suffix()
    username = f"nodisp_{suffix}"
    anon = ApiClient(http=http_client, config=e2e_config)
    resp = anon.register(username=username, email=f"{username}@example.com", password="NoDisp!2026")
    assert resp.status_code == 201
    user = resp.json()["user"]
    assert isinstance(user["display_name"], str) and len(user["display_name"].strip()) > 0


# ---------------------------------------------------------------------------
# Area C: Dual-View RBAC & Data Isolation (T1-RBAC-01..06)
# ---------------------------------------------------------------------------


def test_t1_rbac_01_default_user_view_isolates_reviews(
    user_a: ApiClient,
    user_b: ApiClient,
) -> None:
    rev_a = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"A_Rev_{unique_suffix()}").json()
    rev_b = user_b.create_review(CANONICAL_SECRET_DIFF, title=f"B_Rev_{unique_suffix()}").json()

    list_a = user_a.list_reviews(view="user")
    assert list_a.status_code == 200
    ids_a = {item["id"] for item in list_a.json()["items"]}
    assert rev_a["id"] in ids_a
    assert rev_b["id"] not in ids_a

    list_b = user_b.list_reviews()  # default view=user
    assert list_b.status_code == 200
    ids_b = {item["id"] for item in list_b.json()["items"]}
    assert rev_b["id"] in ids_b
    assert rev_a["id"] not in ids_b


def test_t1_rbac_02_user_isolation_issues_dashboard_stats(
    user_a: ApiClient,
    user_b: ApiClient,
) -> None:
    rev_a = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"IsoA_{unique_suffix()}").json()
    rev_b = user_b.create_review(CANONICAL_SECRET_DIFF, title=f"IsoB_{unique_suffix()}").json()
    detail_a = user_a.wait_for_review_completion(rev_a["id"])
    detail_b = user_b.wait_for_review_completion(rev_b["id"])
    assert len(detail_a["issues"]) >= 1
    assert len(detail_b["issues"]) >= 1

    issues_a = user_a.list_issues(view="user").json()
    issue_ids_a = {i["id"] for i in issues_a["items"]}
    for ib in detail_b["issues"]:
        assert ib["id"] not in issue_ids_a

    dash_a = user_a.dashboard(view="user").json()
    assert dash_a["total_issues_count"] == len(detail_a["issues"])
    stats_a = user_a.stats(view="user").json()
    assert stats_a["total_reviews"] == 1
    assert stats_a["total_issues"] == len(detail_a["issues"])


def test_t1_rbac_03_admin_user_view_returns_only_admin_own_data(
    admin_session: ApiClient,
    user_a: ApiClient,
) -> None:
    rev_admin = admin_session.create_review(
        CANONICAL_CLEAN_DIFF,
        title=f"AdminOwn_{unique_suffix()}",
        view="user",
    ).json()
    rev_user = user_a.create_review(
        CANONICAL_SQLI_DIFF,
        title=f"UserOnly_{unique_suffix()}",
    ).json()

    resp = admin_session.list_reviews(view="user", limit=100)
    assert resp.status_code == 200
    ids = {item["id"] for item in resp.json()["items"]}
    assert rev_admin["id"] in ids
    assert rev_user["id"] not in ids


def test_t1_rbac_04_admin_admin_view_returns_all_users_data(
    admin_session: ApiClient,
    user_a: ApiClient,
) -> None:
    rev_admin = admin_session.create_review(
        CANONICAL_CLEAN_DIFF,
        title=f"AdmAll1_{unique_suffix()}",
    ).json()
    rev_user = user_a.create_review(
        CANONICAL_SQLI_DIFF,
        title=f"AdmAll2_{unique_suffix()}",
    ).json()
    user_a.wait_for_review_completion(rev_user["id"])
    admin_session.wait_for_review_completion(rev_admin["id"])

    revs = admin_session.list_reviews(view="admin", limit=100)
    assert revs.status_code == 200
    rev_ids = {item["id"] for item in revs.json()["items"]}
    assert rev_admin["id"] in rev_ids
    assert rev_user["id"] in rev_ids

    issues_all = admin_session.list_issues(view="admin")
    assert issues_all.status_code == 200
    assert issues_all.json()["total"] >= 1

    dash_all = admin_session.dashboard(view="admin")
    assert dash_all.status_code == 200
    assert dash_all.json()["total_issues_count"] >= 1

    stats_all = admin_session.stats(view="admin")
    assert stats_all.status_code == 200
    assert stats_all.json()["total_reviews"] >= 2


def test_t1_rbac_05_admin_mine_only_filter_in_admin_view(
    admin_session: ApiClient,
    user_a: ApiClient,
) -> None:
    rev_admin = admin_session.create_review(
        CANONICAL_CLEAN_DIFF,
        title=f"MineOnlyAdm_{unique_suffix()}",
    ).json()
    rev_user = user_a.create_review(
        CANONICAL_CLEAN_DIFF,
        title=f"MineOnlyUsr_{unique_suffix()}",
    ).json()

    resp = admin_session.list_reviews(view="admin", mine_only=True, limit=100)
    assert resp.status_code == 200
    items = resp.json()["items"]
    ids = {item["id"] for item in items}
    assert rev_admin["id"] in ids
    assert rev_user["id"] not in ids
    admin_id = admin_session.user["id"]  # type: ignore[index]
    assert all(item["owner_id"] == admin_id for item in items)


def test_t1_rbac_06_admin_cross_owner_detail_and_issue_actions(
    admin_session: ApiClient,
    user_a: ApiClient,
) -> None:
    rev_user = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"CrossAdm_{unique_suffix()}").json()
    detail = user_a.wait_for_review_completion(rev_user["id"])
    assert detail["issues"], "Expected at least 1 issue for SQLi diff"
    issue_id = detail["issues"][0]["id"]

    adm_detail = admin_session.get_review(rev_user["id"], view="admin")
    assert adm_detail.status_code == 200
    assert adm_detail.json()["id"] == rev_user["id"]

    adm_fix = admin_session.fix_prompt(issue_id, view="admin")
    assert adm_fix.status_code == 200
    assert adm_fix.json()["issue_id"] == issue_id

    adm_patch = admin_session.patch_issue(issue_id, status="resolved", view="admin")
    assert adm_patch.status_code == 200
    assert adm_patch.json()["issue"]["status"] == "resolved"


# ---------------------------------------------------------------------------
# Area D: Manual Review Submission, Preprocessing & Analysis (T1-REV-01..08)
# ---------------------------------------------------------------------------


def test_t1_rev_01_submit_manual_diff_returns_201(user_a: ApiClient) -> None:
    resp = user_a.create_review(
        CANONICAL_SQLI_DIFF,
        title=f"Manual SQLi {unique_suffix()}",
        repo_name="acme/argus-service",
        branch="feat/login",
        commit_sha="deadbeef12345678",
    )
    assert resp.status_code == 201
    body = resp.json()
    assert is_valid_uuid(body["id"])
    assert body["deduplicated"] is False
    assert body["source"] == "manual"
    assert body["status"] in VALID_REVIEW_STATUSES
    assert body["repo_name"] == "acme/argus-service"
    assert body["branch"] == "feat/login"


def test_t1_rev_02_idempotency_key_in_body(user_a: ApiClient) -> None:
    idem_key = f"body-idem-{unique_suffix()}"
    r1 = user_a.create_review(
        CANONICAL_CLEAN_DIFF,
        title=f"IdemBody {unique_suffix()}",
        idempotency_key=idem_key,
    )
    assert r1.status_code == 201
    d1 = r1.json()
    assert d1["deduplicated"] is False

    r2 = user_a.create_review(
        CANONICAL_CLEAN_DIFF,
        title="Different Title Ignored On Dedupe",
        idempotency_key=idem_key,
    )
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["deduplicated"] is True
    assert d2["id"] == d1["id"]

    listed = user_a.list_reviews().json()
    matching = [item for item in listed["items"] if item["id"] == d1["id"]]
    assert len(matching) == 1
    assert listed["total"] == 1


def test_t1_rev_03_idempotency_key_in_header(user_a: ApiClient) -> None:
    hdr_key = f"hdr-key-{unique_suffix()}"
    r1 = user_a.create_review(
        CANONICAL_CLEAN_DIFF,
        title=f"IdemHdr {unique_suffix()}",
        header_idempotency_key=hdr_key,
    )
    assert r1.status_code == 201
    d1 = r1.json()

    r2 = user_a.create_review(
        CANONICAL_CLEAN_DIFF,
        title=f"IdemHdrRepeat {unique_suffix()}",
        header_idempotency_key=hdr_key,
    )
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["deduplicated"] is True
    assert d2["id"] == d1["id"]


def test_t1_rev_04_preprocessing_ignores_lockfiles_and_min_js(user_a: ApiClient) -> None:
    mixed_diff = (
        build_file_diff("package-lock.json", ['{"lockfileVersion": 3}'])
        + build_file_diff("yarn.lock", ["# yarn lockfile v1"])
        + build_file_diff("static/app.min.js", ["!function(a){return a+1}(1);"])
        + build_file_diff(
            "app/main.py",
            [
                "def get_account(cursor, acct_id: str):",
                "    sql = f\"SELECT * FROM accounts WHERE id = '{acct_id}'\"",
                "    return cursor.execute(sql).fetchall()",
            ],
        )
    )
    r = user_a.create_review(mixed_diff, title=f"IgnoreLockMin {unique_suffix()}")
    assert r.status_code == 201
    detail = user_a.wait_for_review_completion(r.json()["id"])
    assert detail["status"] == "completed"

    ignored = detail["ignored_files"]
    assert "package-lock.json" in ignored
    assert "yarn.lock" in ignored
    assert "static/app.min.js" in ignored
    assert len(detail["preprocessing_notes"]) >= 1

    for issue in detail["issues"]:
        assert not issue["file_path"].endswith(".min.js")
        assert "package-lock.json" not in issue["file_path"]
        assert "yarn.lock" not in issue["file_path"]


def test_t1_rev_05_preprocessing_truncates_over_60000_chars(user_a: ApiClient) -> None:
    oversized = build_oversized_diff(min_chars=61_000)
    r = user_a.create_review(oversized, title=f"Truncate60k {unique_suffix()}")
    assert r.status_code == 201
    detail = user_a.wait_for_review_completion(r.json()["id"])
    assert detail["status"] == "completed"
    assert detail["diff_truncated"] is True
    assert detail["original_diff_chars"] > 60000
    assert detail["processed_diff_chars"] <= 60000
    assert len(detail["preprocessing_notes"]) >= 1


@pytest.mark.parametrize(
    ("case_name", "diff_text", "expected_categories"),
    [
        pytest.param("sqli", CANONICAL_SQLI_DIFF, {"security"}, id="sqli"),
        pytest.param("secret", CANONICAL_SECRET_DIFF, {"security"}, id="secret"),
        pytest.param("div_zero", CANONICAL_DIV_ZERO_DIFF, {"bug", "maintainability"}, id="div_zero"),
        pytest.param("n_plus_one", CANONICAL_N_PLUS_ONE_DIFF, {"performance", "maintainability", "bug"}, id="n_plus_one"),
    ],
)
def test_t1_rev_06_canonical_defect_classes(
    user_a: ApiClient,
    case_name: str,
    diff_text: str,
    expected_categories: set[str],
) -> None:
    r = user_a.create_review(diff_text, title=f"Eval_{case_name}_{unique_suffix()}")
    assert r.status_code == 201
    detail = user_a.wait_for_review_completion(r.json()["id"])

    assert detail["status"] == "completed"
    assert detail["verdict"] in {"request_changes", "comment"}
    assert detail["verdict"] in VALID_VERDICTS
    assert isinstance(detail["score"], int) and 0 <= detail["score"] <= 100
    assert isinstance(detail["summary"], str) and len(detail["summary"].strip()) > 0
    assert len(detail["issues"]) >= 1, f"Expected >=1 issue for canonical {case_name} diff"

    for issue in detail["issues"]:
        assert issue["severity"] in VALID_SEVERITIES
        assert issue["category"] in VALID_CATEGORIES
        assert issue["status"] in VALID_ISSUE_STATUSES
        assert isinstance(issue["file_path"], str) and len(issue["file_path"]) > 0
        assert isinstance(issue["evidence_snippet"], str) and len(issue["evidence_snippet"]) > 0
        assert issue["line_number"] is None or isinstance(issue["line_number"], int)

    observed_cats = {issue["category"] for issue in detail["issues"]}
    assert observed_cats & expected_categories, (
        f"For {case_name}, expected category in {expected_categories}, got {observed_cats}"
    )
    assert detail["total_tokens"] >= 0
    assert detail["duration_ms"] >= 0
    assert isinstance(detail["model_used"], str) and len(detail["model_used"]) > 0


def test_t1_rev_07_clean_code_diff_approval(user_a: ApiClient) -> None:
    r = user_a.create_review(CANONICAL_CLEAN_DIFF, title=f"CleanPass_{unique_suffix()}")
    assert r.status_code == 201
    detail = user_a.wait_for_review_completion(r.json()["id"])
    assert detail["status"] == "completed"
    assert detail["verdict"] == "approve"
    assert detail["score"] >= 85
    assert detail["issues"] == []


def test_t1_rev_08_list_reviews_filters_and_pagination(user_a: ApiClient) -> None:
    tag = unique_suffix()
    r_clean = user_a.create_review(CANONICAL_CLEAN_DIFF, title=f"FilterClean_{tag}").json()
    r_sqli = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"FilterSQLi_{tag}").json()
    user_a.wait_for_review_completion(r_clean["id"])
    user_a.wait_for_review_completion(r_sqli["id"])

    filtered = user_a.list_reviews(
        status="completed",
        verdict="approve",
        q=f"FilterClean_{tag}",
        limit=5,
        offset=0,
    )
    assert filtered.status_code == 200
    body = filtered.json()
    assert body["total"] == 1
    assert len(body["items"]) == 1
    assert body["items"][0]["id"] == r_clean["id"]
    assert isinstance(body["active_count"], int)

    paged = user_a.list_reviews(limit=1, offset=1)
    assert paged.status_code == 200
    assert paged.json()["total"] == 2
    assert len(paged.json()["items"]) == 1


# ---------------------------------------------------------------------------
# Area E: Review State Machine, SSE Streaming & Active Status (T1-SSE-01..05)
# ---------------------------------------------------------------------------


def test_t1_sse_01_four_step_event_lifecycle(user_a: ApiClient) -> None:
    create_resp = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"SSE4Step_{unique_suffix()}")
    assert create_resp.status_code == 201
    review_id = create_resp.json()["id"]

    collected = user_a.stream_review(review_id)
    assert collected.events, "Expected SSE events from /stream"
    terminal = collected.terminal_event
    assert terminal is not None and terminal.event == "completed"
    assert terminal.data_json is not None
    tjson = terminal.data_json
    assert tjson["review_id"] == review_id
    assert tjson["status"] == "completed"
    assert tjson["step"] == "completed"
    assert tjson["step_status"] == "completed"
    assert tjson["progress"] == 100

    meta = tjson["meta"]
    for key in (
        "verdict",
        "score",
        "issues_count",
        "total_tokens",
        "estimated_cost_usd",
        "duration_ms",
        "diff_truncated",
        "ignored_files",
        "preprocessing_notes",
    ):
        assert key in meta, f"Missing {key} in SSE completed meta: {meta}"

    stage_events = [e for e in collected.events if e.event == "stage" and e.data_json]
    for ev in stage_events:
        d = ev.data_json
        assert d is not None
        for key in ("review_id", "status", "step", "step_status", "progress", "message", "meta", "timestamp"):
            assert key in d, f"Missing {key} in SSE stage payload: {d}"

    assert len(stage_events) >= 3, (
        f"Expected at least 3 SSE stage events (parsing, llm_review, persisting), got {len(stage_events)}"
    )
    observed_steps = [e.data_json["step"] for e in stage_events if e.data_json]
    assert {"parsing", "llm_review", "persisting"} <= set(observed_steps), (
        f"Expected parsing/llm_review/persisting stages, got observed_steps={observed_steps}"
    )


def test_t1_sse_02_sse_auth_via_query_token(user_a: ApiClient) -> None:
    review_id = user_a.create_review(CANONICAL_CLEAN_DIFF, title=f"SSEQueryTok_{unique_suffix()}").json()["id"]
    collected = user_a.stream_review(review_id, use_query_token=True, use_bearer=False)
    assert collected.status_code == 200
    assert collected.terminal_event is not None
    assert collected.terminal_event.event == "completed"


def test_t1_sse_03_sse_replay_for_completed_review(user_a: ApiClient) -> None:
    review_id = user_a.create_review(CANONICAL_CLEAN_DIFF, title=f"SSEReplay_{unique_suffix()}").json()["id"]
    detail = user_a.wait_for_review_completion(review_id)
    assert detail["status"] == "completed"

    collected = user_a.stream_review(review_id, timeout=10.0)
    assert collected.terminal_event is not None
    assert collected.terminal_event.event == "completed"
    assert collected.elapsed_seconds < 5.0


def test_t1_sse_04_active_status_lifecycle(user_a: ApiClient) -> None:
    review_id = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"ActiveStatus_{unique_suffix()}").json()["id"]
    immediate = user_a.active_status()
    assert immediate.status_code == 200
    imm_body = immediate.json()
    assert isinstance(imm_body["running"], bool)
    assert isinstance(imm_body["active_count"], int)
    assert isinstance(imm_body["active_review_ids"], list)

    user_a.wait_for_review_completion(review_id)

    deadline = time.monotonic() + 5.0
    settled: dict[str, object] = {}
    while time.monotonic() < deadline:
        after = user_a.active_status()
        assert after.status_code == 200
        settled = after.json()
        if not settled["running"] and settled["active_count"] == 0:
            break
        time.sleep(0.15)
    assert settled["running"] is False
    assert settled["active_count"] == 0
    assert settled["active_review_ids"] == []


def test_t1_sse_05_monotonic_progress_and_valid_json_payloads(user_a: ApiClient) -> None:
    review_id = user_a.create_review(CANONICAL_SECRET_DIFF, title=f"SSEMonotonic_{unique_suffix()}").json()["id"]
    collected = user_a.stream_review(review_id)
    assert collected.events

    last_progress = -1
    for ev in collected.events:
        assert ev.data_json is not None, f"SSE event {ev.event} had non-JSON data: {ev.data_raw!r}"
        assert ev.data_json["review_id"] == review_id
        progress = ev.data_json["progress"]
        assert isinstance(progress, (int, float))
        assert 0 <= progress <= 100
        assert progress >= last_progress, f"Progress decreased from {last_progress} to {progress}"
        last_progress = progress


# ---------------------------------------------------------------------------
# Area F: Issue Center & AI Fix Prompt (T1-ISS-01..06)
# ---------------------------------------------------------------------------


def test_t1_iss_01_list_issues_structure_and_counts(user_a: ApiClient) -> None:
    rev = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"IssuesStruct_{unique_suffix()}").json()
    user_a.wait_for_review_completion(rev["id"])

    resp = user_a.list_issues()
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == body["open_count"] + body["resolved_count"]
    assert body["total"] >= 1
    for item in body["items"]:
        for key in (
            "id",
            "review_id",
            "title",
            "severity",
            "category",
            "status",
            "file_path",
            "evidence_snippet",
            "description",
            "suggestion",
            "needs_manual_confirmation",
        ):
            assert key in item, f"Missing {key} in issue item: {item}"


def test_t1_iss_02_filter_issues_by_all_query_params(user_a: ApiClient) -> None:
    rev = user_a.create_review(
        CANONICAL_SQLI_DIFF + CANONICAL_DIV_ZERO_DIFF,
        title=f"IssuesFilter_{unique_suffix()}",
    ).json()
    detail = user_a.wait_for_review_completion(rev["id"])
    assert len(detail["issues"]) >= 1
    sample = detail["issues"][0]

    by_rev = user_a.list_issues(review_id=rev["id"]).json()
    assert by_rev["total"] == len(detail["issues"])
    assert all(i["review_id"] == rev["id"] for i in by_rev["items"])

    by_status = user_a.list_issues(status="open").json()
    assert all(i["status"] == "open" for i in by_status["items"])

    by_sev = user_a.list_issues(severity=sample["severity"]).json()
    assert len(by_sev["items"]) >= 1
    assert all(i["severity"] == sample["severity"] for i in by_sev["items"])

    by_cat = user_a.list_issues(category=sample["category"]).json()
    assert len(by_cat["items"]) >= 1
    assert all(i["category"] == sample["category"] for i in by_cat["items"])

    keyword = sample["file_path"].split("/")[-1].split(".")[0]
    by_q = user_a.list_issues(q=keyword).json()
    assert len(by_q["items"]) >= 1


def test_t1_iss_03_resolve_issue_updates_counts(user_a: ApiClient) -> None:
    rev = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"ResolveIss_{unique_suffix()}").json()
    detail = user_a.wait_for_review_completion(rev["id"])
    issue_id = detail["issues"][0]["id"]
    initial_open = len(detail["issues"])

    patch_resp = user_a.patch_issue(issue_id, status="resolved")
    assert patch_resp.status_code == 200
    body = patch_resp.json()
    assert body["issue"]["status"] == "resolved"
    assert body["issue"]["resolved_at"] is not None
    assert body["review_open_count"] == initial_open - 1
    assert body["scope_open_count"] == initial_open - 1


def test_t1_iss_04_reopen_resolved_issue_updates_counts(user_a: ApiClient) -> None:
    rev = user_a.create_review(CANONICAL_SECRET_DIFF, title=f"ReopenIss_{unique_suffix()}").json()
    detail = user_a.wait_for_review_completion(rev["id"])
    issue_id = detail["issues"][0]["id"]
    initial_open = len(detail["issues"])

    assert user_a.patch_issue(issue_id, status="resolved").status_code == 200
    reopen_resp = user_a.patch_issue(issue_id, status="open")
    assert reopen_resp.status_code == 200
    body = reopen_resp.json()
    assert body["issue"]["status"] == "open"
    assert body["review_open_count"] == initial_open
    assert body["scope_open_count"] == initial_open


def test_t1_iss_05_fix_prompt_returns_200_structured_payload(user_a: ApiClient) -> None:
    rev = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"FixPrompt_{unique_suffix()}").json()
    detail = user_a.wait_for_review_completion(rev["id"])
    issue_id = detail["issues"][0]["id"]

    resp = user_a.fix_prompt(issue_id)
    assert resp.status_code == 200
    body = resp.json()
    assert body["issue_id"] == issue_id
    assert isinstance(body["prompt_markdown"], str) and len(body["prompt_markdown"].strip()) > 0
    assert isinstance(body["verification_steps"], list) and len(body["verification_steps"]) >= 1
    assert isinstance(body["model"], str) and len(body["model"]) > 0
    assert isinstance(body["is_fallback"], bool)
    assert isinstance(body["generated_at"], str) and len(body["generated_at"]) > 0


def test_t1_iss_06_fix_prompt_repeated_call_consistent(user_a: ApiClient) -> None:
    rev = user_a.create_review(CANONICAL_DIV_ZERO_DIFF, title=f"FixPrompt2x_{unique_suffix()}").json()
    detail = user_a.wait_for_review_completion(rev["id"])
    issue_id = detail["issues"][0]["id"]

    r1 = user_a.fix_prompt(issue_id)
    r2 = user_a.fix_prompt(issue_id)
    assert r1.status_code == 200 and r2.status_code == 200
    b1, b2 = r1.json(), r2.json()
    assert b1["issue_id"] == b2["issue_id"] == issue_id
    assert len(b1["prompt_markdown"].strip()) > 0
    assert len(b2["prompt_markdown"].strip()) > 0


# ---------------------------------------------------------------------------
# Area G: Dashboard & Statistics (T1-STAT-01..05)
# ---------------------------------------------------------------------------


def test_t1_stat_01_dashboard_contract(user_a: ApiClient) -> None:
    resp = user_a.dashboard()
    assert resp.status_code == 200
    body = resp.json()
    for key in (
        "open_issues_count",
        "resolved_issues_count",
        "total_issues_count",
        "recent_scores",
        "recent_activities",
        "active_reviews_count",
    ):
        assert key in body, f"Missing {key} in /api/dashboard: {body}"
    assert isinstance(body["recent_scores"], list)
    assert isinstance(body["recent_activities"], list)
    assert body["total_issues_count"] == body["open_issues_count"] + body["resolved_issues_count"]


def test_t1_stat_02_stats_contract(user_a: ApiClient) -> None:
    resp = user_a.stats()
    assert resp.status_code == 200
    body = resp.json()
    for key in (
        "total_reviews",
        "completed_reviews",
        "failed_reviews",
        "average_score",
        "total_issues",
        "open_issues",
        "resolved_issues",
        "severity_distribution",
        "category_distribution",
        "total_tokens",
        "total_cost_usd",
        "average_duration_ms",
    ):
        assert key in body, f"Missing {key} in /api/stats: {body}"
    assert isinstance(body["severity_distribution"], dict)
    assert isinstance(body["category_distribution"], dict)


def test_t1_stat_03_dashboard_and_stats_reflect_completed_review(user_a: ApiClient) -> None:
    dash_before = user_a.dashboard().json()
    stats_before = user_a.stats().json()

    rev = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"StatReflect_{unique_suffix()}").json()
    detail = user_a.wait_for_review_completion(rev["id"])
    created_issues = len(detail["issues"])
    assert created_issues >= 1

    dash_after = user_a.dashboard().json()
    stats_after = user_a.stats().json()

    assert dash_after["total_issues_count"] == dash_before["total_issues_count"] + created_issues
    assert dash_after["open_issues_count"] == dash_before["open_issues_count"] + created_issues
    assert len(dash_after["recent_scores"]) >= 1
    assert len(dash_after["recent_activities"]) >= 1

    assert stats_after["total_reviews"] == stats_before["total_reviews"] + 1
    assert stats_after["completed_reviews"] == stats_before["completed_reviews"] + 1


def test_t1_stat_04_severity_and_category_distribution_sums(user_a: ApiClient) -> None:
    rev = user_a.create_review(
        CANONICAL_SQLI_DIFF + CANONICAL_N_PLUS_ONE_DIFF,
        title=f"StatDist_{unique_suffix()}",
    ).json()
    user_a.wait_for_review_completion(rev["id"])

    stats = user_a.stats().json()
    sev_sum = sum(stats["severity_distribution"].values())
    cat_sum = sum(stats["category_distribution"].values())
    assert sev_sum == stats["total_issues"]
    assert cat_sum == stats["total_issues"]


def test_t1_stat_05_stats_non_negative_metrics(user_a: ApiClient) -> None:
    rev = user_a.create_review(CANONICAL_CLEAN_DIFF, title=f"StatMetrics_{unique_suffix()}").json()
    user_a.wait_for_review_completion(rev["id"])

    stats = user_a.stats().json()
    assert stats["completed_reviews"] >= 1
    assert stats["total_tokens"] >= 0
    assert float(stats["total_cost_usd"]) >= 0.0
    assert stats["average_duration_ms"] >= 0
    assert 0 <= float(stats["average_score"]) <= 100


# ---------------------------------------------------------------------------
# Area H: GitHub Webhook Integration (T1-WH-01..05)
# ---------------------------------------------------------------------------


def test_t1_wh_01_ping_event_valid_hmac(
    server_ready: str,
    e2e_config: E2EConfig,
    http_client: httpx.Client,
) -> None:
    secret = _require_webhook_secret(e2e_config)
    anon = ApiClient(http=http_client, config=e2e_config)
    resp = anon.send_webhook("ping", {"zen": "Keep it logically awesome."}, secret=secret)
    assert resp.status_code == 200


@pytest.mark.parametrize(
    ("test_tag", "action"),
    [
        ("T1-WH-02", "opened"),
        ("T1-WH-03", "synchronize"),
        ("T1-WH-04", "reopened"),
    ],
)
def test_t1_wh_02_to_04_pull_request_events_accepted(
    server_ready: str,
    e2e_config: E2EConfig,
    http_client: httpx.Client,
    test_tag: str,
    action: str,
) -> None:
    secret = _require_webhook_secret(e2e_config)
    anon = ApiClient(http=http_client, config=e2e_config)
    payload = make_github_pr_payload(action, pr_number=205, repo_full_name="octocat/argus-e2e")
    resp = anon.send_webhook("pull_request", payload, secret=secret)
    assert resp.status_code == 202, f"{test_tag}: expected 202, got {resp.status_code}: {resp.text}"
    body = resp.json()
    assert body["status"] == "accepted"
    assert is_valid_uuid(body["review_id"])
    assert body["pr_number"] == 205
    assert body["repo"] == "octocat/argus-e2e"


def test_t1_wh_05_webhook_review_visible_to_admin(
    admin_session: ApiClient,
    e2e_config: E2EConfig,
) -> None:
    secret = _require_webhook_secret(e2e_config)
    payload = make_github_pr_payload("opened", pr_number=309, repo_full_name="octocat/argus-admin-vis")
    resp = admin_session.send_webhook("pull_request", payload, secret=secret)
    assert resp.status_code == 202
    review_id = resp.json()["review_id"]

    # Poll admin detail endpoint until review exists & settles cleanly
    detail_resp = admin_session.get_review(review_id, view="admin")
    assert detail_resp.status_code == 200
    detail = detail_resp.json()
    assert detail["id"] == review_id
    assert detail["source"] == "github_webhook"
    assert detail["pr_number"] == 309
    assert detail["repo_name"] == "octocat/argus-admin-vis"
    assert isinstance(detail["github_comment_posted"], bool)


# ---------------------------------------------------------------------------
# Area BYOK: LLM Provider configuration (T1-BYOK-01..03)
# ---------------------------------------------------------------------------


def _byok_headers(user: ApiClient) -> dict[str, str]:
    assert user.token
    return {"Authorization": f"Bearer {user.token}"}


def test_t1_byok_01_provider_crud_activation_and_masking(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("byokdev")
    headers = _byok_headers(user)

    created = http_client.post(
        "/api/llm-providers",
        headers=headers,
        json={
            "name": "DeepSeek E2E",
            "base_url": "https://api.deepseek.com/v1",
            "api_key": "sk-e2e-secret-9999",
            "model": "deepseek-chat",
        },
    )
    assert created.status_code == 201
    provider = created.json()
    assert provider["is_active"] is True
    assert provider["model"] == "deepseek-chat"
    # The raw key must never be echoed back.
    assert "sk-e2e-secret-9999" not in created.text
    assert provider["api_key_masked"].startswith("sk-e")

    dup = http_client.post(
        "/api/llm-providers",
        headers=headers,
        json={"name": "DeepSeek E2E", "base_url": "https://x/v1", "model": "m"},
    )
    assert dup.status_code == 400

    second = http_client.post(
        "/api/llm-providers",
        headers=headers,
        json={"name": "Ollama", "base_url": "http://host.docker.internal:11434/v1", "model": "qwen2.5-coder"},
    )
    assert second.status_code == 201
    listing = http_client.get("/api/llm-providers", headers=headers).json()
    assert listing["total"] == 2
    assert sum(1 for p in listing["items"] if p["is_active"]) == 1

    activate_first = http_client.post(f"/api/llm-providers/{provider['id']}/activate", headers=headers)
    assert activate_first.status_code == 200

    patched = http_client.patch(
        f"/api/llm-providers/{provider['id']}",
        headers=headers,
        json={"model": "deepseek-reasoner"},
    )
    assert patched.status_code == 200
    assert patched.json()["model"] == "deepseek-reasoner"
    # api_key untouched -> mask unchanged
    assert patched.json()["api_key_masked"] == provider["api_key_masked"]

    deleted = http_client.delete(f"/api/llm-providers/{provider['id']}", headers=headers)
    assert deleted.status_code == 200


def test_t1_byok_02_active_endpoint_reports_effective_model(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("byokactive")
    headers = _byok_headers(user)

    empty = http_client.get("/api/llm-providers/active", headers=headers)
    assert empty.status_code == 200
    assert empty.json()["source"] == "global"

    http_client.post(
        "/api/llm-providers",
        headers=headers,
        json={
            "name": "Kimi E2E",
            "base_url": "https://api.moonshot.cn/v1",
            "api_key": "sk-kimi-e2e",
            "model": "moonshot-v1-8k",
        },
    )
    active = http_client.get("/api/llm-providers/active", headers=headers)
    assert active.status_code == 200
    body = active.json()
    assert body["source"] == "user"
    assert body["name"] == "Kimi E2E"
    assert body["model"] == "moonshot-v1-8k"
    assert body["base_url"] == "https://api.moonshot.cn/v1"


def test_t1_byok_03_owner_isolation(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    owner = register_unique_user("byokowner")
    other = register_unique_user("byokintruder")
    created = http_client.post(
        "/api/llm-providers",
        headers=_byok_headers(owner),
        json={"name": "Private", "base_url": "https://private/v1", "model": "pm"},
    )
    assert created.status_code == 201
    pid = created.json()["id"]

    forbidden = http_client.patch(
        f"/api/llm-providers/{pid}", headers=_byok_headers(other), json={"model": "steal"}
    )
    assert forbidden.status_code == 403
    listing = http_client.get("/api/llm-providers", headers=_byok_headers(other)).json()
    assert all(p["id"] != pid for p in listing["items"])


# ---------------------------------------------------------------------------
# Area: Workspace folder import (T1-WS-01..03)
# ---------------------------------------------------------------------------


def test_t1_ws_01_folder_batch_import_and_tree_paths(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("wsdirdev")
    headers = _byok_headers(user)

    payload = {
        "files": [
            {"path": "", "filename": "README.md", "language": "markdown", "content": "# proj\n"},
            {"path": "backend/app", "filename": "main.py", "language": "python", "content": "print('hi')\n"},
            {"path": "backend/app", "filename": "utils.py", "language": "python", "content": "def g():\n    return 2\n"},
            {"path": "frontend/src", "filename": "app.ts", "language": "typescript", "content": "export const x = 1;\n"},
        ]
    }
    created = http_client.post("/api/workspace/files/batch", headers=headers, json=payload)
    assert created.status_code == 201
    assert created.json() == {"created": 4, "updated": 0, "total": 4}

    listing = http_client.get("/api/workspace/files", headers=headers).json()
    assert listing["total"] == 4
    by_key = {f"{f['path']}/{f['filename']}": f for f in listing["items"]}
    assert "backend/app/main.py" in by_key
    assert "frontend/src/app.ts" in by_key
    assert by_key["backend/app/main.py"]["path"] == "backend/app"

    # Re-import -> upsert without duplication.
    payload["files"][1]["content"] = "print('changed')\n"
    again = http_client.post("/api/workspace/files/batch", headers=headers, json=payload)
    assert again.status_code == 201
    assert again.json() == {"created": 0, "updated": 4, "total": 4}

    listing2 = http_client.get("/api/workspace/files", headers=headers).json()
    assert listing2["total"] == 4
    main_file = [f for f in listing2["items"] if f["filename"] == "main.py"][0]
    assert "changed" in main_file["content"]

    # Search matches on directory path.
    search = http_client.get(
        "/api/workspace/files", headers=headers, params={"q": "frontend/src"}
    ).json()
    assert search["total"] == 1
    assert search["items"][0]["filename"] == "app.ts"

    # Editor save round-trips the path.
    saved = http_client.put(
        f"/api/workspace/files/{main_file['id']}",
        headers=headers,
        json={"content": "print('saved')\n"},
    )
    assert saved.status_code == 200
    assert saved.json()["path"] == "backend/app"


def test_t1_ws_02_folder_import_rejects_traversal_and_oversize(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("wsdirsafe")
    headers = _byok_headers(user)

    traversal = http_client.post(
        "/api/workspace/files/batch",
        headers=headers,
        json={"files": [{"path": "../etc", "filename": "x.py", "language": "python", "content": ""}]},
    )
    assert traversal.status_code == 422

    absolute = http_client.post(
        "/api/workspace/files/batch",
        headers=headers,
        json={"files": [{"path": "/etc", "filename": "x.py", "language": "python", "content": ""}]},
    )
    assert absolute.status_code == 422

    oversized = http_client.post(
        "/api/workspace/files/batch",
        headers=headers,
        json={
            "files": [
                {"path": f"d{i}", "filename": f"f{i}.py", "language": "python", "content": "x"}
                for i in range(201)
            ]
        },
    )
    assert oversized.status_code == 422

    listing = http_client.get("/api/workspace/files", headers=headers).json()
    assert listing["total"] == 0


def test_t1_ws_03_folder_import_is_owner_scoped(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    owner = register_unique_user("wsdirown")
    intruder = register_unique_user("wsdintru")

    res = http_client.post(
        "/api/workspace/files/batch",
        headers=_byok_headers(owner),
        json={
            "files": [
                {"path": "src", "filename": "a.py", "language": "python", "content": "a = 1\n"}
            ]
        },
    )
    assert res.status_code == 201

    intruder_listing = http_client.get(
        "/api/workspace/files", headers=_byok_headers(intruder)
    ).json()
    assert intruder_listing["total"] == 0
    owner_listing = http_client.get(
        "/api/workspace/files", headers=_byok_headers(owner)
    ).json()
    assert owner_listing["total"] == 1


# ---------------------------------------------------------------------------
# Area: Workspace agent tool loop (T1-AG-01..02)
# ---------------------------------------------------------------------------


def test_t1_agent_01_fallback_finishes_without_tool_call(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("agentdev")
    headers = _byok_headers(user)

    session = http_client.post(
        "/api/chat/sessions", headers=headers, json={"context_type": "general"}
    )
    assert session.status_code == 201
    session_id = session.json()["id"]

    sent = http_client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={
            "content": "帮我看看项目结构",
            "agent": True,
            "tools": ["read_file", "write_file"],
        },
    )
    assert sent.status_code == 200
    body = sent.json()
    # Without a configured LLM provider the reply degrades gracefully and the
    # agent loop finishes immediately with no tool call.
    assert body["agent_finished"] is True
    assert body["tool_call"] is None
    assert body["assistant_message"]["tool_call"] is None
    assert body["assistant_message"]["tool_status"] == ""

    detail = http_client.get(f"/api/chat/sessions/{session_id}", headers=headers).json()
    roles = [m["role"] for m in detail["messages"]]
    assert "tool" not in roles


def test_t1_agent_02_tool_result_endpoint_guards(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    owner = register_unique_user("agentown")
    intruder = register_unique_user("agentintr")
    session = http_client.post(
        "/api/chat/sessions", headers=_byok_headers(owner), json={"context_type": "general"}
    )
    assert session.status_code == 201
    session_id = session.json()["id"]

    bogus = http_client.post(
        f"/api/chat/sessions/{session_id}/tools/result",
        headers=_byok_headers(owner),
        json={
            "assistant_message_id": "00000000-0000-0000-0000-000000000000",
            "tool": "read_file",
            "ok": True,
            "output": "x",
        },
    )
    assert bogus.status_code == 404

    cross = http_client.post(
        f"/api/chat/sessions/{session_id}/tools/result",
        headers=_byok_headers(intruder),
        json={
            "assistant_message_id": "00000000-0000-0000-0000-000000000000",
            "tool": "read_file",
            "ok": True,
            "output": "x",
        },
    )
    assert cross.status_code == 403


# ---------------------------------------------------------------------------
# Area: v0.15.0 commit-message + skill import/export (T1-V15-01..03)
# ---------------------------------------------------------------------------


def test_t1_v15_01_commit_message_guards(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    headers = _byok_headers(register_unique_user("commitdev"))

    # Blank diff after strip is rejected.
    blank = http_client.post(
        "/api/chat/commit-message", headers=headers, json={"diff": "   "}
    )
    assert blank.status_code == 422

    # Without a configured LLM provider the endpoint returns a clear 409.
    no_provider = http_client.post(
        "/api/chat/commit-message", headers=headers, json={"diff": "+changed line"}
    )
    assert no_provider.status_code == 409
    assert "LLM Provider" in no_provider.json()["detail"]


def test_t1_v15_02_skills_export_import_roundtrip(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    headers = _byok_headers(register_unique_user("sklexport"))

    listing = http_client.get("/api/skills", headers=headers).json()
    assert listing["total"] == 3  # presets seeded on first access

    bundle = http_client.get("/api/skills/export", headers=headers)
    assert bundle.status_code == 200
    payload = bundle.json()
    assert payload["version"] == 1
    assert payload["total"] == 3
    assert {s["name"] for s in payload["skills"]} == {
        "简洁中文回复",
        "高危命令双确认",
        "SRE 排障流程",
    }

    # Re-importing into the same account skips every same-name skill.
    imported = http_client.post("/api/skills/import", headers=headers, json=payload)
    assert imported.status_code == 201
    result = imported.json()
    assert result["imported"] == 0
    assert result["skipped"] == 3


def test_t1_v15_03_skills_import_validation(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    headers = _byok_headers(register_unique_user("sklimp"))

    empty = http_client.post("/api/skills/import", headers=headers, json={"skills": []})
    assert empty.status_code == 422

    bad = http_client.post(
        "/api/skills/import",
        headers=headers,
        json={"skills": [{"name": "空提示", "prompt": ""}]},
    )
    assert bad.status_code == 422


# ---------------------------------------------------------------------------
# Area: v0.16.0 notification / alert center (T1-V16-01..02)
# ---------------------------------------------------------------------------

_REVIEW_DIFF = (
    "diff --git a/app/mod.py b/app/mod.py\n"
    "--- a/app/mod.py\n"
    "+++ b/app/mod.py\n"
    "@@ -1,1 +1,2 @@\n"
    "+def helper(x):\n"
    "+    return x + 1\n"
)


def test_t1_v16_01_review_generates_notification_and_read_flow(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("notifydev")
    headers = _byok_headers(user)

    created = http_client.post(
        "/api/reviews",
        headers=headers,
        json={"title": "E2E notification review", "raw_diff": _REVIEW_DIFF},
    )
    assert created.status_code == 201
    review_id = created.json()["id"]

    final = user.wait_for_review_completion(review_id, timeout=60)
    assert final["status"] == "completed"

    listed = http_client.get("/api/notifications", headers=headers)
    assert listed.status_code == 200
    body = listed.json()
    assert body["total"] >= 1
    review_alerts = [n for n in body["items"] if n["source"] == "review"]
    assert review_alerts
    alert = review_alerts[0]
    assert alert["title"].startswith("审查")
    assert alert["type"] in ("info", "success", "warning", "critical")

    # Mark read then read-all; unread counter drops to zero.
    read = http_client.patch(f"/api/notifications/{alert['id']}/read", headers=headers)
    assert read.status_code == 200
    assert read.json()["is_read"] is True

    read_all = http_client.post("/api/notifications/read-all", headers=headers)
    assert read_all.status_code == 200
    after = http_client.get("/api/notifications", headers=headers).json()
    assert after["unread"] == 0


def test_t1_v16_02_notification_isolation_and_guards(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user_a = register_unique_user("notifya")
    user_b = register_unique_user("notifyb")
    headers_a = _byok_headers(user_a)
    headers_b = _byok_headers(user_b)

    created = http_client.post(
        "/api/reviews",
        headers=headers_a,
        json={"title": "Isolation review", "raw_diff": _REVIEW_DIFF},
    )
    review_id = created.json()["id"]
    user_a.wait_for_review_completion(review_id, timeout=60)

    # User B cannot see A's alerts nor read them.
    listed_b = http_client.get("/api/notifications", headers=headers_b).json()
    assert listed_b["total"] == 0

    listed_a = http_client.get("/api/notifications", headers=headers_a).json()
    alerts = [n for n in listed_a["items"] if n["source"] == "review"]
    assert alerts
    forbidden = http_client.patch(
        f"/api/notifications/{alerts[0]['id']}/read", headers=headers_b
    )
    assert forbidden.status_code == 403

    missing = http_client.patch(
        "/api/notifications/00000000-0000-0000-0000-000000000000/read",
        headers=headers_a,
    )
    assert missing.status_code == 404


# ---------------------------------------------------------------------------
# Area: v0.17.0 closure endpoints (T1-V17-01..05)
# ---------------------------------------------------------------------------

_RUNNING_DEPLOYMENT_STATUSES = {"pending", "building", "testing", "deploying"}


def _wait_deployment_settled(
    http_client: httpx.Client,
    headers: dict[str, str],
    deployment_id: str,
    timeout: float = 60.0,
) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        resp = http_client.get(f"/api/deployments/{deployment_id}", headers=headers)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        if body["status"] not in _RUNNING_DEPLOYMENT_STATUSES:
            return body
        time.sleep(1.0)
    pytest.fail(f"Deployment {deployment_id} did not settle within {timeout}s")


def test_t1_v17_01_review_export_rerun_and_delete(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("v17dev")
    headers = _byok_headers(user)

    created = http_client.post(
        "/api/reviews",
        headers=headers,
        json={"title": "E2E v017 closure review", "raw_diff": _REVIEW_DIFF},
    )
    assert created.status_code == 201
    review_id = created.json()["id"]
    final = user.wait_for_review_completion(review_id, timeout=60)
    assert final["status"] == "completed"

    # 1) Markdown export: attachment headers + full report structure.
    exported = http_client.get(f"/api/reviews/{review_id}/export/markdown", headers=headers)
    assert exported.status_code == 200
    assert "text/markdown" in exported.headers.get("content-type", "")
    disposition = exported.headers.get("content-disposition", "")
    assert "attachment" in disposition and ".md" in disposition
    report = exported.text
    assert report.startswith("# 代码审查报告")
    assert "E2E v017 closure review" in report
    assert "## 问题清单" in report

    # 2) Rerun resets verdict/score and re-queues the review task.
    rerun = http_client.post(f"/api/reviews/{review_id}/rerun", headers=headers)
    assert rerun.status_code == 200
    assert rerun.json()["status"] == "pending"
    again = user.wait_for_review_completion(review_id, timeout=60)
    assert again["status"] == "completed"

    # 3) Delete removes the review; detail then 404s.
    deleted = http_client.delete(f"/api/reviews/{review_id}", headers=headers)
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    assert http_client.get(f"/api/reviews/{review_id}", headers=headers).status_code == 404


def test_t1_v17_02_issue_bulk_update_scoping(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("v17bulk")
    headers = _byok_headers(user)

    created = http_client.post(
        "/api/reviews",
        headers=headers,
        json={"title": "E2E v017 bulk review", "raw_diff": CANONICAL_SQLI_DIFF},
    )
    assert created.status_code == 201
    detail = user.wait_for_review_completion(created.json()["id"], timeout=60)
    issues = detail["issues"]
    assert issues
    ids = [item["id"] for item in issues]

    bulk = http_client.post(
        "/api/issues/bulk", headers=headers, json={"ids": ids, "status": "resolved"}
    )
    assert bulk.status_code == 200
    body = bulk.json()
    assert body["updated"] == len(ids)
    assert body["missing"] == 0
    assert body["scope_open_count"] == 0

    # Idempotent: re-resolving already-resolved issues updates nothing.
    again = http_client.post(
        "/api/issues/bulk", headers=headers, json={"ids": ids, "status": "resolved"}
    )
    assert again.json()["updated"] == 0

    # Reopen brings them all back to open.
    reopened = http_client.post(
        "/api/issues/bulk", headers=headers, json={"ids": ids, "status": "open"}
    )
    assert reopened.json()["updated"] == len(ids)

    # A stranger cannot see these issues: everything lands in `missing`.
    stranger = register_unique_user("v17stranger")
    steal = http_client.post(
        "/api/issues/bulk",
        headers=_byok_headers(stranger),
        json={"ids": ids, "status": "resolved"},
    )
    assert steal.status_code == 200
    assert steal.json()["updated"] == 0
    assert steal.json()["missing"] == len(ids)

    # Validation: empty id list is rejected.
    invalid = http_client.post(
        "/api/issues/bulk", headers=headers, json={"ids": [], "status": "resolved"}
    )
    assert invalid.status_code == 422


def test_t1_v17_03_deployment_retry_semantics(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("v17retry")
    headers = _byok_headers(user)

    created = http_client.post(
        "/api/deployments",
        headers=headers,
        json={"title": "E2E v017 retry deployment", "environment": "dev"},
    )
    assert created.status_code == 201
    deployment_id = created.json()["id"]

    settled = _wait_deployment_settled(http_client, headers, deployment_id)
    assert settled["status"] == "succeeded"

    # Succeeded pipelines cannot be retried (409).
    blocked = http_client.post(f"/api/deployments/{deployment_id}/retry", headers=headers)
    assert blocked.status_code == 409

    # Cross-user retry is forbidden (403).
    stranger = register_unique_user("v17retryb")
    forbidden = http_client.post(
        f"/api/deployments/{deployment_id}/retry", headers=_byok_headers(stranger)
    )
    assert forbidden.status_code == 403

    # Unknown deployment id 404s.
    missing = http_client.post(
        "/api/deployments/00000000-0000-0000-0000-000000000000/retry", headers=headers
    )
    assert missing.status_code == 404


def test_t1_v17_04_notification_delete_and_clear_read(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("v17notify")
    headers = _byok_headers(user)

    # Two completed reviews => at least two notifications.
    for idx in range(2):
        created = http_client.post(
            "/api/reviews",
            headers=headers,
            json={"title": f"E2E v017 notify review {idx}", "raw_diff": _REVIEW_DIFF},
        )
        assert created.status_code == 201
        user.wait_for_review_completion(created.json()["id"], timeout=60)

    listed = http_client.get("/api/notifications", headers=headers).json()
    alerts = [n for n in listed["items"] if n["source"] == "review"]
    assert len(alerts) >= 2

    # Mark one read, then delete it.
    first = alerts[0]
    read = http_client.patch(f"/api/notifications/{first['id']}/read", headers=headers)
    assert read.status_code == 200
    deleted = http_client.delete(f"/api/notifications/{first['id']}", headers=headers)
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    after_delete = http_client.get("/api/notifications", headers=headers).json()
    assert all(n["id"] != first["id"] for n in after_delete["items"])

    # Deleting an already-deleted notification 404s.
    assert (
        http_client.delete(f"/api/notifications/{first['id']}", headers=headers).status_code
        == 404
    )

    # clear-read wipes every read notification, unread stays.
    http_client.post("/api/notifications/read-all", headers=headers)
    cleared = http_client.post("/api/notifications/clear-read", headers=headers)
    assert cleared.status_code == 200
    assert cleared.json()["deleted"] >= 1
    final_list = http_client.get("/api/notifications", headers=headers).json()
    assert all(n["is_read"] is False for n in final_list["items"])


def test_t1_v17_05_skill_and_admin_user_keyword_search(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
    admin_session: ApiClient,
) -> None:
    user = register_unique_user("v17skill")
    headers = _byok_headers(user)

    created = http_client.post(
        "/api/skills",
        headers=headers,
        json={
            "name": "E2E 排查专家",
            "description": "v017 关键词搜索冒烟技能",
            "category": "universal",
            "prompt": "排查时先看日志，再看指标，最后给结论。",
        },
    )
    assert created.status_code == 201, created.text
    skill_id = created.json()["id"]

    hit = http_client.get("/api/skills", headers=headers, params={"q": "排查专家"})
    assert hit.status_code == 200
    assert any(s["id"] == skill_id for s in hit.json()["items"])

    miss = http_client.get(
        "/api/skills", headers=headers, params={"q": "zzz-never-match"}
    )
    assert miss.status_code == 200
    assert miss.json()["items"] == []

    # Admin user keyword search matches by username.
    admin_headers = {"Authorization": f"Bearer {admin_session.token}"}
    username = user.user["username"] if user.user else ""
    assert username
    users_hit = http_client.get(
        "/api/admin/users", headers=admin_headers, params={"q": username}
    )
    assert users_hit.status_code == 200
    assert any(u["username"] == username for u in users_hit.json()["items"])

    users_miss = http_client.get(
        "/api/admin/users", headers=admin_headers, params={"q": "zzz-no-user"}
    )
    assert users_miss.status_code == 200
    assert users_miss.json()["items"] == []


# ---------------------------------------------------------------------------
# Area: v0.18.0 AI auto-fix (T1-V18-01..03)
# ---------------------------------------------------------------------------

_AUTO_FIX_TERMINAL = {"completed", "failed"}


def _wait_auto_fix_settled(
    http_client: httpx.Client,
    headers: dict[str, str],
    issue_id: str,
    timeout: float = 60.0,
) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        resp = http_client.get(f"/api/issues/{issue_id}/auto-fix", headers=headers)
        assert resp.status_code == 200, resp.text
        fix = resp.json()["fix"]
        if fix["status"] in _AUTO_FIX_TERMINAL:
            return fix
        time.sleep(1.0)
    pytest.fail(f"Auto-fix for issue {issue_id} did not settle within {timeout}s")


def test_t1_v18_01_auto_fix_generate_poll_apply_idempotent(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("v18autofix")
    headers = _byok_headers(user)

    created = http_client.post(
        "/api/reviews",
        headers=headers,
        json={"title": "E2E v018 auto-fix review", "raw_diff": CANONICAL_SQLI_DIFF},
    )
    assert created.status_code == 201
    detail = user.wait_for_review_completion(created.json()["id"], timeout=60)
    issues = detail["issues"]
    assert issues
    issue = issues[0]
    issue_id = issue["id"]

    # Not generated yet: polling 404s.
    missing = http_client.get(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert missing.status_code == 404

    # Kick off generation, then poll to a terminal state.
    started = http_client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert started.status_code == 200, started.text
    assert started.json()["fix"]["status"] in ("pending", "running")

    fix = _wait_auto_fix_settled(http_client, headers, issue_id)
    assert fix["status"] == "completed", fix
    assert (fix["patch_code"] or "").strip()
    assert fix["context_mode"] in ("snippet", "full_file")

    # v0.19 gate: applying before human approval is blocked with 409.
    blocked = http_client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert blocked.status_code == 409
    approved_review = http_client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "approved", "comment": "e2e gate check"},
    )
    assert approved_review.status_code == 200, approved_review.text
    assert approved_review.json()["fix"]["review_status"] == "approved"

    # Apply writes the patch into the AI workspace and resolves the issue.
    applied = http_client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert applied.status_code == 200, applied.text
    body = applied.json()
    assert body["created"] is True
    assert body["filename"]
    assert body["issue"]["status"] == "resolved"
    assert body["fix"]["applied_at"]

    # Idempotent re-apply reports the previous result.
    again = http_client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert again.status_code == 200
    assert again.json()["created"] is False
    assert again.json()["filename"] == body["filename"]

    # The issue list reflects the resolution, and a notification was queued.
    listed = http_client.get(
        "/api/issues", headers=headers, params={"status": "resolved"}
    ).json()
    assert any(i["id"] == issue_id for i in listed["items"])
    notifications = http_client.get("/api/notifications", headers=headers).json()
    assert any(n["source"] == "autofix" for n in notifications["items"])


def test_t1_v18_02_auto_fix_guards_and_regenerate(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("v18guard")
    headers = _byok_headers(user)

    created = http_client.post(
        "/api/reviews",
        headers=headers,
        json={"title": "E2E v018 guard review", "raw_diff": CANONICAL_SQLI_DIFF},
    )
    assert created.status_code == 201
    detail = user.wait_for_review_completion(created.json()["id"], timeout=60)
    issue_id = detail["issues"][0]["id"]

    # Ghost issue 404s everywhere.
    ghost = "00000000-0000-0000-0000-000000000000"
    assert (
        http_client.post(f"/api/issues/{ghost}/auto-fix", headers=headers).status_code == 404
    )
    assert (
        http_client.get(f"/api/issues/{ghost}/auto-fix", headers=headers).status_code == 404
    )
    assert (
        http_client.post(f"/api/issues/{ghost}/auto-fix/apply", headers=headers).status_code
        == 404
    )

    # A stranger cannot generate / poll / apply another user's fix.
    stranger = register_unique_user("v18stranger")
    stranger_headers = _byok_headers(stranger)
    assert (
        http_client.post(
            f"/api/issues/{issue_id}/auto-fix", headers=stranger_headers
        ).status_code
        == 403
    )
    assert (
        http_client.get(
            f"/api/issues/{issue_id}/auto-fix", headers=stranger_headers
        ).status_code
        == 403
    )
    assert (
        http_client.post(
            f"/api/issues/{issue_id}/auto-fix/apply", headers=stranger_headers
        ).status_code
        == 403
    )

    # Regeneration after completion produces a fresh record with no patch applied.
    started = http_client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert started.status_code == 200
    fix = _wait_auto_fix_settled(http_client, headers, issue_id)
    assert fix["status"] == "completed"
    regenerated = http_client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert regenerated.status_code == 200
    fresh = regenerated.json()["fix"]
    assert fresh["status"] in ("pending", "running")
    assert fresh["applied_at"] is None

    final_fix = _wait_auto_fix_settled(http_client, headers, issue_id)
    assert final_fix["status"] == "completed"
    assert final_fix["applied_at"] is None


# ---------------------------------------------------------------------------
# Area: v0.19.0 human review gates (T1-V19-01..02)
# ---------------------------------------------------------------------------


def test_t1_v19_01_auto_fix_review_gate_before_apply(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("v19gate")
    headers = _byok_headers(user)

    created = http_client.post(
        "/api/reviews",
        headers=headers,
        json={"title": "E2E v019 review gate", "raw_diff": CANONICAL_SQLI_DIFF},
    )
    assert created.status_code == 201
    detail = user.wait_for_review_completion(created.json()["id"], timeout=60)
    issue_id = detail["issues"][0]["id"]

    started = http_client.post(f"/api/issues/{issue_id}/auto-fix", headers=headers)
    assert started.status_code == 200, started.text
    fix = _wait_auto_fix_settled(http_client, headers, issue_id)
    assert fix["status"] == "completed"
    assert fix["review_status"] == "unreviewed"

    # Applying before human approval is blocked with 409.
    blocked = http_client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert blocked.status_code == 409

    # A rejected patch stays locked.
    rejected = http_client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "rejected", "comment": "修复不完整，请重新生成"},
    )
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["fix"]["review_status"] == "rejected"
    still_blocked = http_client.post(
        f"/api/issues/{issue_id}/auto-fix/apply", headers=headers
    )
    assert still_blocked.status_code == 409

    # Approval unlocks apply, which resolves the issue.
    approved = http_client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "approved", "comment": "LGTM"},
    )
    assert approved.status_code == 200
    assert approved.json()["fix"]["review_status"] == "approved"

    applied = http_client.post(f"/api/issues/{issue_id}/auto-fix/apply", headers=headers)
    assert applied.status_code == 200, applied.text
    assert applied.json()["issue"]["status"] == "resolved"

    # After the patch is applied, further reviews are refused.
    after = http_client.post(
        f"/api/issues/{issue_id}/auto-fix/review",
        headers=headers,
        json={"verdict": "rejected"},
    )
    assert after.status_code == 409

    # Invalid verdict is a 422 and a ghost issue 404s.
    assert (
        http_client.post(
            f"/api/issues/{issue_id}/auto-fix/review",
            headers=headers,
            json={"verdict": "maybe"},
        ).status_code
        == 422
    )
    ghost = "00000000-0000-0000-0000-000000000000"
    assert (
        http_client.post(
            f"/api/issues/{ghost}/auto-fix/review",
            headers=headers,
            json={"verdict": "approved"},
        ).status_code
        == 404
    )


def test_t1_v19_02_manual_review_of_report_flow(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("v19manual")
    headers = _byok_headers(user)

    created = http_client.post(
        "/api/reviews",
        headers=headers,
        json={"title": "E2E v019 manual review", "raw_diff": CANONICAL_SQLI_DIFF},
    )
    assert created.status_code == 201
    review_id = created.json()["id"]
    user.wait_for_review_completion(review_id, timeout=60)

    # Approve, then overwrite with a rejection.
    first = http_client.post(
        f"/api/reviews/{review_id}/manual-review",
        headers=headers,
        json={"verdict": "approved", "comment": "结论合理"},
    )
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["manual_review_status"] == "approved"
    assert body["manual_review_comment"] == "结论合理"
    assert body["manual_reviewed_at"]

    second = http_client.post(
        f"/api/reviews/{review_id}/manual-review",
        headers=headers,
        json={"verdict": "rejected", "comment": "第 2 条属于误报"},
    )
    assert second.status_code == 200
    assert second.json()["manual_review_status"] == "rejected"

    # The list view exposes the manual review state.
    listed = http_client.get("/api/reviews", headers=headers).json()
    mine = next(r for r in listed["items"] if r["id"] == review_id)
    assert mine["manual_review_status"] == "rejected"

    # Guard: invalid verdict is 422, ghost review 404s.
    assert (
        http_client.post(
            f"/api/reviews/{review_id}/manual-review",
            headers=headers,
            json={"verdict": "maybe"},
        ).status_code
        == 422
    )
    ghost = "00000000-0000-0000-0000-000000000000"
    assert (
        http_client.post(
            f"/api/reviews/{ghost}/manual-review",
            headers=headers,
            json={"verdict": "approved"},
        ).status_code
        == 404
    )

    # Rerun resets the manual review state.
    rerun = http_client.post(f"/api/reviews/{review_id}/rerun", headers=headers)
    assert rerun.status_code == 200
    detail = user.wait_for_review_completion(review_id, timeout=60)
    assert detail["manual_review_status"] is None

    # Notifications were queued for the manual review verdicts.
    notifications = http_client.get("/api/notifications", headers=headers).json()
    assert any(
        n["source"] == "review" and n["type"] in ("success", "warning")
        for n in notifications["items"]
    )


# ---------------------------------------------------------------------------
# Area: v0.20.0 dual-form workspace (T1-V20-01..03)
# ---------------------------------------------------------------------------


def test_t1_v20_01_workspace_analyze_report_lifecycle(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    user = register_unique_user("v20analyze")
    headers = _byok_headers(user)

    imported = http_client.post(
        "/api/workspace/files/batch",
        headers=headers,
        json={
            "files": [
                {"path": "", "filename": "README.md", "language": "markdown", "content": "# proj\n"},
                {"path": "backend/app", "filename": "main.py", "language": "python", "content": "print('hi')\n"},
                {"path": "backend/app", "filename": "utils.py", "language": "python", "content": "def g():\n    return 2\n"},
                {"path": "frontend/src", "filename": "app.ts", "language": "typescript", "content": "export const x = 1;\n"},
            ]
        },
    )
    assert imported.status_code == 201

    first = http_client.post("/api/workspace/analyze", headers=headers, json={"save_to_workspace": True})
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["file_count"] == 4
    assert body["content"].strip()
    assert body["latency_ms"] >= 0
    # Deterministic fallback report: language stats + directory tree skeleton.
    assert "python" in body["content"].lower()
    assert "backend/app" in body["content"]
    assert body["saved_file_path"] == "analysis/PROJECT_ANALYSIS.md"
    assert body["saved_file_id"]

    listing = http_client.get("/api/workspace/files", headers=headers).json()
    assert listing["total"] == 5
    report = next(f for f in listing["items"] if f["path"] == "analysis")
    assert report["filename"] == "PROJECT_ANALYSIS.md"
    assert report["language"] == "markdown"
    assert "项目分析报告" in report["content"]

    # Re-run upserts (no duplicate) and the report file is excluded from its
    # own analysis (file_count stays 4).
    second = http_client.post("/api/workspace/analyze", headers=headers, json={})
    assert second.status_code == 200
    assert second.json()["file_count"] == 4
    listing2 = http_client.get("/api/workspace/files", headers=headers).json()
    assert listing2["total"] == 5


def test_t1_v20_02_analyze_guards_empty_and_isolated(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    empty_user = register_unique_user("v20empty")
    empty_headers = _byok_headers(empty_user)

    conflict = http_client.post("/api/workspace/analyze", headers=empty_headers, json={})
    assert conflict.status_code == 409
    assert "项目文件" in conflict.json()["detail"]

    owner = register_unique_user("v20owner")
    owner_headers = _byok_headers(owner)
    seeded = http_client.post(
        "/api/workspace/files/batch",
        headers=owner_headers,
        json={
            "files": [
                {"path": "src", "filename": "a.py", "language": "python", "content": "a = 1\n"}
            ]
        },
    )
    assert seeded.status_code == 201
    done = http_client.post("/api/workspace/analyze", headers=owner_headers, json={})
    assert done.status_code == 200

    # Another user still has no files and no access to the owner's report.
    intruder = register_unique_user("v20intru")
    intruder_headers = _byok_headers(intruder)
    intruder_conflict = http_client.post("/api/workspace/analyze", headers=intruder_headers, json={})
    assert intruder_conflict.status_code == 409
    intruder_listing = http_client.get("/api/workspace/files", headers=intruder_headers).json()
    assert intruder_listing["total"] == 0


def test_t1_v20_03_chat_mode_session_without_file_context(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    """Chat mode sends messages without an opened workspace file (v0.20.0)."""
    user = register_unique_user("v20chat")
    headers = _byok_headers(user)

    session = http_client.post(
        "/api/chat/sessions", headers=headers, json={"context_type": "general"}
    )
    assert session.status_code == 201
    session_id = session.json()["id"]

    sent = http_client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={"content": "请总结这个项目的整体结构", "agent": True},
    )
    assert sent.status_code == 200, sent.text
    body = sent.json()
    assert body["user_message"]["content"].startswith("请总结这个项目")
    assert body["assistant_message"]["content"].strip()

    history = http_client.get(f"/api/chat/sessions/{session_id}", headers=headers)
    assert history.status_code == 200
    assert len(history.json()["messages"]) >= 2


# ---------------------------------------------------------------------------
# Area: v0.21.0 plugin market (T1-V21-01..02)
# ---------------------------------------------------------------------------


def test_t1_v21_01_market_browse_install_and_skill_center_linkage(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    """DSH-style market: browse catalog, transparent preview, one-click install
    creates skills that land in the skill center and inject into AI surfaces."""
    user = register_unique_user("v21market")
    headers = _byok_headers(user)

    # 1. Catalog: categories + a curated set of plugins.
    catalog = http_client.get("/api/market/plugins", headers=headers)
    assert catalog.status_code == 200
    body = catalog.json()
    assert body["total"] >= 10
    category_keys = {c["key"] for c in body["categories"]}
    assert {"review", "coding", "testing", "security"} <= category_keys

    # 2. Category filter + keyword query.
    security = http_client.get(
        "/api/market/plugins", headers=headers, params={"category": "security"}
    ).json()
    assert security["total"] >= 1
    assert all(p["slug"] != "commit-helper" for p in security["items"])
    pytest_hit = http_client.get(
        "/api/market/plugins", headers=headers, params={"q": "pytest"}
    ).json()
    assert any(p["slug"] == "test-generator" for p in pytest_hit["items"])

    # 3. Transparent preview before install: full skill prompts visible.
    detail = http_client.get("/api/market/plugins/test-generator", headers=headers)
    assert detail.status_code == 200
    detail_body = detail.json()
    assert detail_body["slug"] == "test-generator"
    assert detail_body["skills"]
    assert detail_body["skills"][0]["prompt"].strip()
    assert (
        http_client.get(
            "/api/market/plugins/does-not-exist", headers=headers
        ).status_code
        == 404
    )

    # 4. One-click install: skills created with source=market.
    install = http_client.post(
        "/api/market/plugins/test-generator/install", headers=headers
    )
    assert install.status_code == 201, install.text
    install_body = install.json()
    assert install_body["replaced"] is False
    assert install_body["install"]["plugin_slug"] == "test-generator"
    assert install_body["install"]["is_enabled"] is True
    created = install_body["created_skills"]
    assert len(created) >= 1
    assert all(s["source"] == "market" for s in created)

    # 5. Skills land in the skill center, visible and editable there.
    skills = http_client.get("/api/skills", headers=headers).json()["items"]
    created_names = {s["name"] for s in created}
    assert created_names <= {s["name"] for s in skills}

    # 6. Same-version reinstall is rejected with a friendly 409.
    again = http_client.post(
        "/api/market/plugins/test-generator/install", headers=headers
    )
    assert again.status_code == 409
    assert "已安装" in again.json()["detail"]

    # 7. Catalog reflects the installed state.
    listing = http_client.get("/api/market/plugins", headers=headers).json()
    item = next(p for p in listing["items"] if p["slug"] == "test-generator")
    assert item["installed"] is True
    assert item["enabled"] is True
    assert item["update_available"] is False

    # 8. Unknown plugin 404s.
    assert (
        http_client.post(
            "/api/market/plugins/nope/install", headers=headers
        ).status_code
        == 404
    )


def test_t1_v21_02_market_ai_search_fallback_and_lifecycle(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    """AI search degrades to keyword ranking without a provider; installs can
    be toggled off (skills stop injecting) and uninstalled (skills removed)."""
    user = register_unique_user("v21life")
    headers = _byok_headers(user)

    # 1. AI search without a provider falls back to keyword ranking.
    search = http_client.post(
        "/api/market/search", headers=headers, json={"query": "提交 commit 信息规范"}
    )
    assert search.status_code == 200
    search_body = search.json()
    assert search_body["used_ai"] is False
    assert "关键词" in search_body["message"]
    assert any(p["slug"] == "commit-helper" for p in search_body["items"])
    blank = http_client.post(
        "/api/market/search", headers=headers, json={"query": "   "}
    )
    assert blank.status_code == 200
    assert blank.json()["items"] == []

    # 2. Install + toggle off: install and bundled skills switch together.
    install = http_client.post(
        "/api/market/plugins/sre-troubleshoot/install", headers=headers
    ).json()
    install_id = install["install"]["id"]
    skill_count = install["install"]["skill_count"]
    assert skill_count == len(install["created_skills"]) >= 1

    off = http_client.patch(
        f"/api/market/installs/{install_id}", headers=headers, json={"is_enabled": False}
    )
    assert off.status_code == 200
    assert off.json()["is_enabled"] is False

    installs = http_client.get("/api/market/installs", headers=headers).json()["items"]
    mine = next(i for i in installs if i["id"] == install_id)
    assert mine["is_enabled"] is False

    # Disabled install is reflected in the catalog as 已停用-style state.
    listing = http_client.get("/api/market/plugins", headers=headers).json()
    item = next(p for p in listing["items"] if p["slug"] == "sre-troubleshoot")
    assert item["installed"] is True
    assert item["enabled"] is False

    # 3. Uninstall removes the install and exactly its bundled skills.
    removed = http_client.delete(
        f"/api/market/installs/{install_id}", headers=headers
    )
    assert removed.status_code == 200
    assert removed.json()["deleted"] is True
    assert removed.json()["removed_skills"] == skill_count

    remaining = http_client.get("/api/market/installs", headers=headers).json()["items"]
    assert all(i["id"] != install_id for i in remaining)
    skills_after = http_client.get("/api/skills", headers=headers).json()["items"]
    removed_names = {s["name"] for s in install["created_skills"]}
    assert not (removed_names & {s["name"] for s in skills_after})


# ---------------------------------------------------------------------------
# Area: v0.22.0 agent platform + multimodal chat + sandbox (T1-V22-01..03)
# ---------------------------------------------------------------------------


def test_t1_v22_01_agent_platform_crud_and_chat_selection(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    """Agent platform: presets are always selectable, custom agents can be
    created/toggled/deleted, and chat messages record the chosen agent_key."""
    user = register_unique_user("v22agent")
    headers = _byok_headers(user)

    # 1. Preset agents ship with the platform and expose the sandbox tool.
    agents = http_client.get("/api/agents", headers=headers).json()
    assert agents["total"] >= 4
    presets = [a for a in agents["items"] if a["source"] == "preset"]
    assert len(presets) >= 4
    assert all(a["key"].startswith("preset:") for a in presets)
    sandbox_agents = [a for a in presets if "sandbox_run" in a["tools"]]
    assert len(sandbox_agents) >= 3

    # 2. Create a custom agent (persona + tool set).
    created = http_client.post(
        "/api/agents",
        headers=headers,
        json={
            "name": "SQL 优化专家",
            "description": "数据库查询优化与索引建议",
            "icon": "🧮",
            "system_prompt": "你是资深 DBA，专注慢查询优化。",
            "tools": ["sandbox_run"],
        },
    )
    assert created.status_code == 201, created.text
    profile = created.json()
    profile_id = profile["id"]
    assert profile["source"] == "custom"
    assert profile["is_enabled"] is True
    assert "sandbox_run" in profile["tools"]

    # 3. The custom agent appears in the selectable list with its profile id.
    listing = http_client.get("/api/agents", headers=headers).json()["items"]
    mine = next(a for a in listing if a["profile_id"] == profile_id)
    assert mine["key"] == profile_id
    assert mine["name"] == "SQL 优化专家"

    # 4. Toggle off: hidden from the default list, visible with include_disabled.
    off = http_client.patch(
        f"/api/agents/{profile_id}", headers=headers, json={"is_enabled": False}
    )
    assert off.status_code == 200
    assert off.json()["is_enabled"] is False
    default_list = http_client.get("/api/agents", headers=headers).json()["items"]
    assert all(a["profile_id"] != profile_id for a in default_list)
    full_list = http_client.get(
        "/api/agents", headers=headers, params={"include_disabled": True}
    ).json()["items"]
    assert any(a["profile_id"] == profile_id for a in full_list)

    # 5. Chat with a disabled agent is rejected.
    session = http_client.post(
        "/api/chat/sessions", headers=headers, json={"context_type": "general"}
    ).json()
    blocked = http_client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={"content": "帮我优化这条 SQL", "agent_key": profile_id},
    )
    assert blocked.status_code == 404

    # 6. Re-enable and chat: the user message records the agent selection.
    http_client.patch(
        f"/api/agents/{profile_id}", headers=headers, json={"is_enabled": True}
    )
    sent = http_client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={"content": "帮我优化这条 SQL", "agent_key": profile_id},
    )
    assert sent.status_code == 200, sent.text
    user_msg = sent.json()["user_message"]
    assert user_msg["agent_key"] == profile_id

    # 7. Unknown agent keys 404; preset agents also selectable.
    missing = http_client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={"content": "换个角色", "agent_key": "no-such-agent"},
    )
    assert missing.status_code == 404
    preset_key = presets[0]["key"]
    preset_chat = http_client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={"content": "请用这个预置角色回答", "agent_key": preset_key},
    )
    assert preset_chat.status_code == 200
    assert preset_chat.json()["user_message"]["agent_key"] == preset_key

    # 8. Delete the custom agent; it leaves the platform.
    deleted = http_client.delete(f"/api/agents/{profile_id}", headers=headers)
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    after = http_client.get(
        "/api/agents", headers=headers, params={"include_disabled": True}
    ).json()["items"]
    assert all(a["profile_id"] != profile_id for a in after)


def test_t1_v22_02_chat_attachments_multimodal_and_fallback(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    """Multimodal chat: text attachments are acknowledged, image attachments
    pass through as vision parts metadata, and the fallback reply (no provider)
    mentions the received files."""
    user = register_unique_user("v22multi")
    headers = _byok_headers(user)

    session = http_client.post(
        "/api/chat/sessions", headers=headers, json={"context_type": "general"}
    ).json()

    # 1. Send one text attachment + one image attachment.
    tiny_png = (
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg"
        "YGBgAAAABQABh6FO1AAAAABJRU5ErkJggg=="
    )
    sent = http_client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={
            "content": "帮我看看这两个文件",
            "attachments": [
                {
                    "filename": "note.md",
                    "mime_type": "text/markdown",
                    "size": 24,
                    "text": "# 项目笔记\n这是一个测试文件。",
                },
                {
                    "filename": "diagram.png",
                    "mime_type": "image/png",
                    "size": 95,
                    "data_base64": tiny_png,
                },
            ],
        },
    )
    assert sent.status_code == 200, sent.text
    body = sent.json()
    user_msg = body["user_message"]
    assert "[附件] note.md、diagram.png" in user_msg["content"]
    assert {a["filename"] for a in user_msg["attachments"]} == {"note.md", "diagram.png"}
    assert user_msg["agent_key"] == ""
    # Fallback reply without a provider acknowledges the received files.
    assert "已收到附件" in body["assistant_message"]["content"]

    # 2. History persists the attachment metadata.
    history = http_client.get(
        f"/api/chat/sessions/{session['id']}", headers=headers
    ).json()
    stored_user = next(m for m in history["messages"] if m["role"] == "user")
    assert len(stored_user["attachments"]) == 2

    # 3. More than 4 attachments is rejected.
    too_many = http_client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={
            "content": "超限测试",
            "attachments": [
                {"filename": f"f{i}.txt", "mime_type": "text/plain", "size": 1, "text": "x"}
                for i in range(5)
            ],
        },
    )
    assert too_many.status_code == 422

    # 4. An agent persona + attachments can be combined in one message.
    agents = http_client.get("/api/agents", headers=headers).json()["items"]
    preset_key = next(a["key"] for a in agents if a["source"] == "preset")
    combined = http_client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={
            "content": "结合附件回答",
            "agent_key": preset_key,
            "attachments": [
                {"filename": "a.txt", "mime_type": "text/plain", "size": 2, "text": "hi"}
            ],
        },
    )
    assert combined.status_code == 200
    assert combined.json()["user_message"]["agent_key"] == preset_key


def test_t1_v22_03_market_agent_plugin_lifecycle(
    register_unique_user: Callable[..., ApiClient],
    http_client: httpx.Client,
) -> None:
    """Marketplace agent plugins: catalog category, transparent persona preview,
    install creates an AgentProfile that enters the chat dropdown, and market
    agents are uninstalled through the market (409 on direct delete)."""
    user = register_unique_user("v22mkt")
    headers = _byok_headers(user)

    # 1. The agents category exists with type=agent plugins.
    catalog = http_client.get(
        "/api/market/plugins", headers=headers, params={"category": "agents"}
    ).json()
    assert catalog["total"] >= 1
    agent_plugins = catalog["items"]
    assert all(p["type"] == "agent" for p in agent_plugins)
    slug = agent_plugins[0]["slug"]

    # 2. Detail exposes the persona preview before installing.
    detail = http_client.get(f"/api/market/plugins/{slug}", headers=headers).json()
    assert detail["type"] == "agent"
    assert detail["agent"]["system_prompt"].strip()
    assert "sandbox_run" in detail["agent"]["tools"]
    assert detail["skills"] == []

    # 3. Install creates an agent profile and reports it back.
    install = http_client.post(
        f"/api/market/plugins/{slug}/install", headers=headers
    )
    assert install.status_code == 201, install.text
    install_body = install.json()
    created_agent = install_body["created_agent"]
    assert created_agent is not None
    assert created_agent["source"] == "market"
    agent_id = created_agent["profile_id"]
    assert install_body["install"]["type"] == "agent"
    assert install_body["install"]["agent_id"] == agent_id
    assert install_body["created_skills"] == []

    # 4. The market agent lands in the chat dropdown list.
    agents = http_client.get("/api/agents", headers=headers).json()["items"]
    mine = next(a for a in agents if a["profile_id"] == agent_id)
    assert mine["source"] == "market"
    assert mine["key"] == agent_id

    # 5. Direct deletion of a market agent is rejected with guidance.
    conflict = http_client.delete(f"/api/agents/{agent_id}", headers=headers)
    assert conflict.status_code == 409
    assert "插件市场" in conflict.json()["detail"]

    # 6. Chat selecting the market agent (dropdown key = profile id).
    session = http_client.post(
        "/api/chat/sessions", headers=headers, json={"context_type": "general"}
    ).json()
    sent = http_client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={"content": "用市场智能体回答", "agent_key": agent_id},
    )
    assert sent.status_code == 200
    assert sent.json()["user_message"]["agent_key"] == agent_id

    # 7. Disabling the install removes the agent from the dropdown.
    install_id = install_body["install"]["id"]
    off = http_client.patch(
        f"/api/market/installs/{install_id}", headers=headers, json={"is_enabled": False}
    )
    assert off.status_code == 200
    default_agents = http_client.get("/api/agents", headers=headers).json()["items"]
    assert all(a["profile_id"] != agent_id for a in default_agents)
    blocked = http_client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={"content": "再试一次", "agent_key": agent_id},
    )
    assert blocked.status_code == 404

    # 8. Uninstalling through the market removes the agent profile entirely.
    removed = http_client.delete(
        f"/api/market/installs/{install_id}", headers=headers
    )
    assert removed.status_code == 200
    all_agents = http_client.get(
        "/api/agents", headers=headers, params={"include_disabled": True}
    ).json()["items"]
    assert all(a["profile_id"] != agent_id for a in all_agents)
    installs = http_client.get("/api/market/installs", headers=headers).json()["items"]
    assert all(i["id"] != install_id for i in installs)
