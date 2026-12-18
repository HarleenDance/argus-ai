from __future__ import annotations

import uuid

import httpx
import pytest

from helpers import (
    CANONICAL_CLEAN_DIFF,
    CANONICAL_SQLI_DIFF,
    LOCKFILE_ONLY_DIFF,
    ApiClient,
    E2EConfig,
    build_exact_length_diff,
    build_oversized_diff,
    make_github_pr_payload,
    make_tampered_jwt,
    serialize_json_bytes,
    sign_github_payload,
    unique_suffix,
)


pytestmark = pytest.mark.tier2


def _require_webhook_secret(config: E2EConfig) -> str:
    if not config.github_webhook_secret:
        pytest.skip(
            "GITHUB_WEBHOOK_SECRET is not configured in env or .env; "
            "set ARGUS_GITHUB_WEBHOOK_SECRET to run signed webhook tests."
        )
    return config.github_webhook_secret


# ---------------------------------------------------------------------------
# Auth Boundaries (T2-AUTH-01..05)
# ---------------------------------------------------------------------------


def test_t2_auth_01_unauthenticated_business_endpoints_return_401(
    server_ready: str,
    http_client: httpx.Client,
) -> None:
    dummy_id = str(uuid.uuid4())
    requests = [
        ("GET", "/api/auth/me", None),
        ("PATCH", "/api/auth/me", {"display_name": "Nope"}),
        ("POST", "/api/reviews", {"raw_diff": CANONICAL_CLEAN_DIFF}),
        ("GET", "/api/reviews", None),
        ("GET", "/api/reviews/active-status", None),
        ("GET", f"/api/reviews/{dummy_id}", None),
        ("GET", f"/api/reviews/{dummy_id}/stream", None),
        ("GET", "/api/issues", None),
        ("PATCH", f"/api/issues/{dummy_id}", {"status": "resolved"}),
        ("POST", f"/api/issues/{dummy_id}/fix-prompt", None),
        ("GET", "/api/dashboard", None),
        ("GET", "/api/stats", None),
    ]
    for method, path, json_body in requests:
        resp = http_client.request(method, path, json=json_body)
        assert resp.status_code == 401, f"{method} {path} returned {resp.status_code}, expected 401"


@pytest.mark.parametrize(
    "bad_token",
    [
        "not.a.jwt",
        make_tampered_jwt(secret="wrong-signature-secret", expired=False),
        make_tampered_jwt(secret="wrong-signature-secret", expired=True),
    ],
)
def test_t2_auth_02_malformed_tampered_or_expired_jwt_returns_401(
    server_ready: str,
    http_client: httpx.Client,
    bad_token: str,
) -> None:
    dummy_id = str(uuid.uuid4())
    headers = {"Authorization": f"Bearer {bad_token}"}

    for method, path in (
        ("GET", "/api/auth/me"),
        ("GET", "/api/reviews"),
        ("GET", "/api/issues"),
        ("GET", "/api/dashboard"),
        ("GET", "/api/stats"),
    ):
        resp = http_client.request(method, path, headers=headers)
        assert resp.status_code == 401, f"{method} {path} with bad JWT returned {resp.status_code}"

    stream_resp = http_client.get(f"/api/reviews/{dummy_id}/stream", params={"token": bad_token})
    assert stream_resp.status_code == 401


def test_t2_auth_03_duplicate_username_registration_returns_409(
    user_a: ApiClient,
    e2e_config: E2EConfig,
    http_client: httpx.Client,
) -> None:
    assert user_a.user is not None
    existing_username = user_a.user["username"]
    anon = ApiClient(http=http_client, config=e2e_config)
    resp = anon.register(
        username=existing_username,
        email=f"other_{unique_suffix()}@example.com",
        password="ValidPassword!2026",
    )
    assert resp.status_code == 409


def test_t2_auth_04_duplicate_email_registration_returns_409(
    user_a: ApiClient,
    e2e_config: E2EConfig,
    http_client: httpx.Client,
) -> None:
    assert user_a.user is not None
    existing_email = user_a.user["email"]
    anon = ApiClient(http=http_client, config=e2e_config)
    resp = anon.register(
        username=f"unique_{unique_suffix()}",
        email=existing_email,
        password="ValidPassword!2026",
    )
    assert resp.status_code == 409


def test_t2_auth_05_wrong_password_or_unknown_user_login_returns_401(
    user_a: ApiClient,
    e2e_config: E2EConfig,
    http_client: httpx.Client,
) -> None:
    assert user_a.user is not None
    anon = ApiClient(http=http_client, config=e2e_config)

    bad_pw = anon.login("DefinitelyWrongPassword!999", username_or_email=user_a.user["username"])
    assert bad_pw.status_code == 401

    unknown_user = anon.login("AnyPassword!2026", username_or_email=f"ghost_{unique_suffix()}")
    assert unknown_user.status_code == 401


# ---------------------------------------------------------------------------
# RBAC Boundaries (T2-RBAC-01..03)
# ---------------------------------------------------------------------------


def test_t2_rbac_01_non_admin_passing_view_admin_returns_403(
    user_a: ApiClient,
) -> None:
    rev = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"RBAC403_{unique_suffix()}").json()
    detail = user_a.wait_for_review_completion(rev["id"])
    issue_id = detail["issues"][0]["id"]

    calls = [
        user_a.create_review(CANONICAL_CLEAN_DIFF, view="admin"),
        user_a.list_reviews(view="admin"),
        user_a.active_status(view="admin"),
        user_a.get_review(rev["id"], view="admin"),
        user_a.stream_review_raw(rev["id"], view="admin"),
        user_a.list_issues(view="admin"),
        user_a.patch_issue(issue_id, status="resolved", view="admin"),
        user_a.fix_prompt(issue_id, view="admin"),
        user_a.dashboard(view="admin"),
        user_a.stats(view="admin"),
    ]
    for resp in calls:
        assert resp.status_code == 403, f"{resp.request.method} {resp.request.url} -> {resp.status_code}"


def test_t2_rbac_02_cross_user_resource_access_returns_403(
    user_a: ApiClient,
    user_b: ApiClient,
) -> None:
    rev_a = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"CrossOwner_{unique_suffix()}").json()
    detail_a = user_a.wait_for_review_completion(rev_a["id"])
    issue_a_id = detail_a["issues"][0]["id"]

    assert user_b.get_review(rev_a["id"], view="user").status_code == 403
    assert user_b.stream_review_raw(rev_a["id"], view="user").status_code == 403
    assert user_b.patch_issue(issue_a_id, status="resolved", view="user").status_code == 403
    assert user_b.fix_prompt(issue_a_id, view="user").status_code == 403


def test_t2_rbac_03_invalid_view_query_parameter_returns_422(user_a: ApiClient) -> None:
    resp = user_a.list_reviews(view="superadmin")
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Review & Diff Boundaries (T2-REV-01..07)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("empty_diff", ["", "   \n\t  \n"])
def test_t2_rev_01_empty_or_whitespace_raw_diff_returns_422(
    user_a: ApiClient,
    empty_diff: str,
) -> None:
    resp = user_a.create_review(empty_diff, title="Empty Diff")
    assert resp.status_code == 422


def test_t2_rev_02_malformed_non_diff_text_never_500(user_a: ApiClient) -> None:
    resp = user_a.create_review("not a valid git diff at all", title="Malformed Diff")
    assert resp.status_code != 500
    assert resp.status_code in {201, 422}
    if resp.status_code == 201:
        review_id = resp.json()["id"]
        collected = user_a.stream_review(review_id)
        assert collected.terminal_event is not None
        assert collected.terminal_event.event == "failed"
        detail = user_a.get_review(review_id).json()
        assert detail["status"] == "failed"


def test_t2_rev_03_exact_60000_char_diff_boundary(user_a: ApiClient) -> None:
    exact_diff = build_exact_length_diff(60000)
    assert len(exact_diff) == 60000

    resp = user_a.create_review(exact_diff, title=f"Exact60k_{unique_suffix()}")
    assert resp.status_code == 201
    detail = user_a.wait_for_review_completion(resp.json()["id"])
    assert detail["status"] == "completed"
    assert detail["diff_truncated"] is False
    assert detail["original_diff_chars"] == 60000
    assert detail["processed_diff_chars"] <= 60000


def test_t2_rev_04_over_60000_char_diff_truncation_boundary(user_a: ApiClient) -> None:
    oversized = build_oversized_diff(min_chars=60500)
    assert len(oversized) > 60000

    resp = user_a.create_review(oversized, title=f"Over60k_{unique_suffix()}")
    assert resp.status_code == 201
    detail = user_a.wait_for_review_completion(resp.json()["id"])
    assert detail["status"] == "completed"
    assert detail["diff_truncated"] is True
    assert detail["original_diff_chars"] > 60000
    assert detail["processed_diff_chars"] <= 60000
    assert len(detail["preprocessing_notes"]) >= 1


def test_t2_rev_05_all_ignored_lockfile_and_min_js_diff(user_a: ApiClient) -> None:
    resp = user_a.create_review(LOCKFILE_ONLY_DIFF, title=f"OnlyIgnored_{unique_suffix()}")
    assert resp.status_code == 201
    detail = user_a.wait_for_review_completion(resp.json()["id"])
    assert detail["status"] == "completed"
    ignored = set(detail["ignored_files"])
    assert {"package-lock.json", "pnpm-lock.yaml", "dist/vendor.min.js"} <= ignored
    assert detail["issues"] == []


def test_t2_rev_06_cross_user_idempotency_key_isolation(
    user_a: ApiClient,
    user_b: ApiClient,
) -> None:
    shared_key = f"shared-idem-{unique_suffix()}"
    ra = user_a.create_review(
        CANONICAL_CLEAN_DIFF,
        title="UserA Shared Key",
        idempotency_key=shared_key,
    )
    rb = user_b.create_review(
        CANONICAL_CLEAN_DIFF,
        title="UserB Shared Key",
        idempotency_key=shared_key,
    )
    assert ra.status_code == 201
    assert rb.status_code == 201
    da, db = ra.json(), rb.json()
    assert da["deduplicated"] is False
    assert db["deduplicated"] is False
    assert da["id"] != db["id"]


def test_t2_rev_07_nonexistent_and_malformed_uuids(user_a: ApiClient) -> None:
    missing_uuid = str(uuid.uuid4())
    assert user_a.get_review(missing_uuid).status_code == 404
    assert user_a.stream_review_raw(missing_uuid).status_code == 404
    assert user_a.patch_issue(missing_uuid, status="resolved").status_code == 404
    assert user_a.fix_prompt(missing_uuid).status_code == 404

    bad_uuid = "not-a-uuid"
    assert user_a.get_review(bad_uuid).status_code == 422
    assert user_a.stream_review_raw(bad_uuid).status_code == 422
    assert user_a.patch_issue(bad_uuid, status="resolved").status_code == 422
    assert user_a.fix_prompt(bad_uuid).status_code == 422


# ---------------------------------------------------------------------------
# Issue Center Boundaries (T2-ISS-01..02)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_status", ["ignored", ""])
def test_t2_iss_01_invalid_issue_status_returns_422(
    user_a: ApiClient,
    bad_status: str,
) -> None:
    rev = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"BadStatus_{unique_suffix()}").json()
    detail = user_a.wait_for_review_completion(rev["id"])
    issue_id = detail["issues"][0]["id"]

    resp = user_a.patch_issue(issue_id, status=bad_status)
    assert resp.status_code == 422


def test_t2_iss_02_fix_prompt_never_returns_500(user_a: ApiClient) -> None:
    rev = user_a.create_review(CANONICAL_SQLI_DIFF, title=f"SafeFixPrompt_{unique_suffix()}").json()
    detail = user_a.wait_for_review_completion(rev["id"])
    issue_id = detail["issues"][0]["id"]

    resp = user_a.fix_prompt(issue_id)
    assert resp.status_code == 200
    body = resp.json()
    assert body["issue_id"] == issue_id
    assert isinstance(body["prompt_markdown"], str) and len(body["prompt_markdown"].strip()) > 0
    assert isinstance(body["verification_steps"], list) and len(body["verification_steps"]) >= 1
    assert isinstance(body["is_fallback"], bool)


# ---------------------------------------------------------------------------
# Webhook Boundaries (T2-WH-01..03)
# ---------------------------------------------------------------------------


def test_t2_wh_01_webhook_missing_signature_returns_401(
    server_ready: str,
    e2e_config: E2EConfig,
    http_client: httpx.Client,
) -> None:
    anon = ApiClient(http=http_client, config=e2e_config)
    resp = anon.send_webhook(
        "pull_request",
        make_github_pr_payload("opened"),
        omit_signature=True,
    )
    assert resp.status_code == 401


def test_t2_wh_02_webhook_invalid_or_tampered_hmac_returns_403(
    server_ready: str,
    e2e_config: E2EConfig,
    http_client: httpx.Client,
) -> None:
    anon = ApiClient(http=http_client, config=e2e_config)
    payload = make_github_pr_payload("opened")

    # Wrong secret
    r_wrong = anon.send_webhook("pull_request", payload, secret="completely-wrong-secret")
    assert r_wrong.status_code == 403

    # Missing sha256= prefix
    raw_bytes = serialize_json_bytes(payload)
    valid_or_dummy = sign_github_payload(raw_bytes, e2e_config.github_webhook_secret or "dummy")
    no_prefix = valid_or_dummy.removeprefix("sha256=")
    r_no_prefix = anon.send_webhook("pull_request", payload, signature_override=no_prefix)
    assert r_no_prefix.status_code == 403

    # Tampered body byte with valid signature for original body
    if e2e_config.github_webhook_secret:
        sig_orig = sign_github_payload(raw_bytes, e2e_config.github_webhook_secret)
        tampered_bytes = raw_bytes.replace(b'"opened"', b'"reopen"')
        r_tampered = http_client.post(
            "/api/webhooks/github",
            content=tampered_bytes,
            headers={
                "Content-Type": "application/json",
                "X-GitHub-Event": "pull_request",
                "X-Hub-Signature-256": sig_orig,
            },
        )
        assert r_tampered.status_code == 403


def test_t2_wh_03_webhook_ignored_pr_actions_and_non_pr_events(
    admin_session: ApiClient,
    e2e_config: E2EConfig,
) -> None:
    secret = _require_webhook_secret(e2e_config)
    before_total = admin_session.list_reviews(view="admin").json()["total"]

    for action in ("closed", "labeled"):
        resp = admin_session.send_webhook(
            "pull_request",
            make_github_pr_payload(action, pr_number=999),
            secret=secret,
        )
        assert resp.status_code == 200
        assert resp.json().get("status") == "ignored"

    push_resp = admin_session.send_webhook(
        "push",
        {"ref": "refs/heads/main", "repository": {"full_name": "octocat/argus-demo"}},
        secret=secret,
    )
    assert push_resp.status_code == 200
    assert push_resp.json().get("status") == "ignored"

    after_total = admin_session.list_reviews(view="admin").json()["total"]
    assert after_total == before_total
