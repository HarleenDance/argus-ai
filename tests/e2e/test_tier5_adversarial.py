from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import re
from typing import Any, Callable

import httpx
import pytest

from conftest import UIPageSession
from helpers import (
    CANONICAL_DIV_ZERO_DIFF,
    CANONICAL_SECRET_DIFF,
    CANONICAL_SQLI_DIFF,
    ApiClient,
    E2EConfig,
    sign_github_payload,
    unique_suffix,
)


def _login_on_page(page: Any, base_url: str, username: str, password: str) -> None:
    page.goto(f"{base_url}/login", wait_until="networkidle")
    login_tab = page.get_by_role("button", name=re.compile(r"^(登录|Sign In|Login)$", re.I))
    if login_tab.count() > 0:
        login_tab.first.click()

    user_input = page.locator(
        'input[name="username"], input[name="username_or_email"], '
        'input[placeholder*="用户"], input[placeholder*="邮箱"], input[type="text"]'
    ).first
    pass_input = page.locator('input[type="password"]').first
    user_input.fill(username)
    pass_input.fill(password)
    page.locator('button[type="submit"]').first.click()
    page.wait_for_url(re.compile(r".*/(dashboard)?$"), timeout=15_000)
    page.locator("main").wait_for(state="visible", timeout=15_000)
    page.wait_for_load_state("networkidle")


def _assert_no_horizontal_overflow(page: Any, context_label: str) -> None:
    metrics = page.evaluate(
        """() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth
        })"""
    )
    assert metrics["scrollWidth"] <= metrics["innerWidth"], (
        f"Horizontal overflow at {context_label}: "
        f"scrollWidth={metrics['scrollWidth']} > innerWidth={metrics['innerWidth']}"
    )


@pytest.mark.tier5
def test_t5_auth_patch_me_edge_cases(
    user_a: ApiClient,
    user_b: ApiClient,
) -> None:
    assert user_a.user is not None and user_b.user is not None

    # Empty PATCH {} -> 200 no-op
    noop = user_a.http.patch("/api/auth/me", json={}, headers=user_a._auth_headers())
    assert noop.status_code == 200
    assert noop.json()["id"] == user_a.user["id"]

    # Blank display_name -> 422
    blank_name = user_a.patch_me(display_name="   ")
    assert blank_name.status_code == 422

    # Case-insensitive email collision -> 409
    collision = user_a.patch_me(email=user_b.user["email"].upper())
    assert collision.status_code == 409


@pytest.mark.tier5
def test_t5_validation_invalid_uuids_and_pagination_filters(user_a: ApiClient) -> None:
    bad_uuid = "not-a-valid-uuid"
    for method, path in (
        ("GET", f"/api/reviews/{bad_uuid}"),
        ("GET", f"/api/reviews/{bad_uuid}/stream"),
        ("PATCH", f"/api/issues/{bad_uuid}"),
        ("POST", f"/api/issues/{bad_uuid}/fix-prompt"),
        ("GET", f"/api/issues?review_id={bad_uuid}"),
    ):
        kwargs: dict[str, Any] = {"headers": user_a._auth_headers()}
        if method == "PATCH":
            kwargs["json"] = {"status": "resolved"}
        resp = user_a.http.request(method, path, **kwargs)
        assert resp.status_code == 422, f"{method} {path} -> {resp.status_code}"

    invalid_queries = [
        "/api/reviews?limit=0",
        "/api/reviews?limit=201",
        "/api/reviews?offset=-1",
        "/api/reviews?status=bogus",
        "/api/reviews?verdict=bogus",
        "/api/issues?limit=0",
        "/api/issues?limit=501",
        "/api/issues?offset=-1",
        "/api/issues?severity=bogus",
        "/api/issues?category=bogus",
    ]
    for path in invalid_queries:
        resp = user_a.http.get(path, headers=user_a._auth_headers())
        assert resp.status_code == 422, f"GET {path} -> {resp.status_code}"


@pytest.mark.tier5
def test_t5_concurrent_reviews_3way_sse_and_late_subscriber(
    user_a: ApiClient,
    e2e_config: E2EConfig,
) -> None:
    diffs = [
        (f"ConcSQLi_{unique_suffix()}", CANONICAL_SQLI_DIFF),
        (f"ConcSecret_{unique_suffix()}", CANONICAL_SECRET_DIFF),
        (f"ConcDiv_{unique_suffix()}", CANONICAL_DIV_ZERO_DIFF),
    ]
    created_ids: list[str] = []
    for title, diff_text in diffs:
        r = user_a.create_review(diff_text, title=title)
        assert r.status_code == 201
        created_ids.append(r.json()["id"])

    def _consume(rid: str) -> tuple[str, str | None, str | None]:
        with httpx.Client(
            base_url=e2e_config.base_url,
            timeout=httpx.Timeout(e2e_config.request_timeout, read=e2e_config.sse_timeout),
        ) as local_http:
            local_client = ApiClient(http=local_http, config=e2e_config, token=user_a.token)
            sse = local_client.stream_review(rid)
            term = sse.terminal_event
            term_rid = term.data_json.get("review_id") if term and term.data_json else None
            return rid, (term.event if term else None), term_rid

    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(_consume, created_ids))

    for expected_rid, term_event, term_rid in results:
        assert term_event == "completed"
        assert term_rid == expected_rid

    # Late SSE subscriber after completion should settle immediately
    late = user_a.stream_review(created_ids[0], timeout=10.0)
    assert late.terminal_event is not None
    assert late.terminal_event.event == "completed"
    assert late.elapsed_seconds < 5.0


@pytest.mark.tier5
def test_t5_issues_pagination_and_idempotent_status_patch(user_a: ApiClient) -> None:
    rev = user_a.create_review(
        CANONICAL_SQLI_DIFF + CANONICAL_SECRET_DIFF + CANONICAL_DIV_ZERO_DIFF,
        title=f"PagIssues_{unique_suffix()}",
    ).json()
    detail = user_a.wait_for_review_completion(rev["id"])
    assert len(detail["issues"]) >= 3

    p1 = user_a.list_issues(limit=1, offset=0)
    p2 = user_a.list_issues(limit=1, offset=1)
    assert p1.status_code == 200 and p2.status_code == 200
    b1, b2 = p1.json(), p2.json()
    assert b1["total"] >= 3
    assert b2["total"] == b1["total"]
    assert len(b1["items"]) == 1
    assert len(b2["items"]) == 1
    assert b1["items"][0]["id"] != b2["items"][0]["id"]

    target_id = b1["items"][0]["id"]
    first_res = user_a.patch_issue(target_id, status="resolved").json()
    second_res = user_a.patch_issue(target_id, status="resolved").json()
    assert first_res["scope_open_count"] == second_res["scope_open_count"]
    assert first_res["review_open_count"] == second_res["review_open_count"]


@pytest.mark.tier5
def test_t5_lockfile_minified_with_guard_removal_flags_issue(user_a: ApiClient) -> None:
    diff_text = (
        "diff --git a/package-lock.json b/package-lock.json\n"
        "index 1111111..2222222 100644\n"
        "--- a/package-lock.json\n"
        "+++ b/package-lock.json\n"
        "@@ -1,4 +1,4 @@\n"
        " {\n"
        '-  "version": "1.0.0"\n'
        '+  "version": "1.0.1"\n'
        " }\n"
        "diff --git a/dist/app.min.js b/dist/app.min.js\n"
        "index 3333333..4444444 100644\n"
        "--- a/dist/app.min.js\n"
        "+++ b/dist/app.min.js\n"
        "@@ -1 +1 @@\n"
        '-console.log("old");\n'
        '+console.log("new");\n'
        "diff --git a/app/service.py b/app/service.py\n"
        "index 5555555..6666666 100644\n"
        "--- a/app/service.py\n"
        "+++ b/app/service.py\n"
        "@@ -8,4 +8,2 @@\n"
        " def divide_ratio(total: int, count: int) -> float:\n"
        "-    if count == 0:\n"
        "-        return 0.0\n"
        "     return total / count\n"
    )
    resp = user_a.create_review(diff_text, title=f"GuardRemoval_{unique_suffix()}")
    assert resp.status_code == 201
    detail = user_a.wait_for_review_completion(resp.json()["id"])
    assert detail["status"] == "completed"
    assert set(detail["ignored_files"]) >= {"package-lock.json", "dist/app.min.js"}
    assert detail["verdict"] != "approve"
    assert len(detail["issues"]) >= 1
    assert any(iss["file_path"] == "app/service.py" for iss in detail["issues"])


@pytest.mark.tier5
def test_t5_webhook_malformed_non_utf8_missing_fields_and_closed_no_head(
    http_client: httpx.Client,
    e2e_config: E2EConfig,
) -> None:
    if not e2e_config.github_webhook_secret:
        pytest.skip("GITHUB_WEBHOOK_SECRET not configured in env or .env.")
    secret = e2e_config.github_webhook_secret

    for bad_bytes in (b"{not-valid-json", b"\xff\xfe\xfd"):
        resp = http_client.post(
            "/api/webhooks/github",
            content=bad_bytes,
            headers={
                "Content-Type": "application/json",
                "X-GitHub-Event": "pull_request",
                "X-Hub-Signature-256": sign_github_payload(bad_bytes, secret),
            },
        )
        assert resp.status_code == 400

    # Missing pull_request/repository on accepted action -> 422
    missing_pr = b'{"action":"opened","repository":{"full_name":"octocat/argus"}}'
    r_missing = http_client.post(
        "/api/webhooks/github",
        content=missing_pr,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-Hub-Signature-256": sign_github_payload(missing_pr, secret),
        },
    )
    assert r_missing.status_code == 422

    # Ignored action without head -> 200 ignored
    closed_no_head = (
        b'{"action":"closed","repository":{"full_name":"octocat/argus"},'
        b'"pull_request":{"number":555,"title":"Close without head"}}'
    )
    r_closed = http_client.post(
        "/api/webhooks/github",
        content=closed_no_head,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-Hub-Signature-256": sign_github_payload(closed_no_head, secret),
        },
    )
    assert r_closed.status_code == 200
    assert r_closed.json()["status"] == "ignored"


@pytest.mark.tier5
@pytest.mark.ui
def test_t5_ui_01_mobile_390_drawer_command_palette_and_zero_overflow(
    ui_browser: Any,
    e2e_config: E2EConfig,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    password = "ArgusMob!2026Pass"
    client = register_unique_user(prefix="t5_mob1", display_name="Mobile Tester", password=password)
    assert client.user is not None

    context = ui_browser.new_context(viewport={"width": 390, "height": 844})
    page = context.new_page()
    session = UIPageSession(page=page, base_url=e2e_config.base_url, screenshot_dir=e2e_config.screenshot_dir)
    responses_5xx: list[str] = []
    page.on("console", lambda m: session.console_errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: session.page_errors.append(str(e)))
    page.on("response", lambda r: responses_5xx.append(f"{r.status} {r.url}") if r.status >= 500 else None)

    try:
        page.goto(f"{e2e_config.base_url}/login", wait_until="networkidle")
        _assert_no_horizontal_overflow(page, "mobile /login")

        _login_on_page(page, e2e_config.base_url, client.user["username"], password)
        _assert_no_horizontal_overflow(page, "mobile /")

        # Open & close mobile drawer via X button
        page.get_by_role("button", name="打开导航菜单").click()
        page.get_by_test_id("sidebar").wait_for(state="visible", timeout=5_000)
        page.get_by_role("button", name="关闭侧边栏").click()
        page.get_by_test_id("sidebar").wait_for(state="hidden", timeout=5_000)

        # Open drawer & auto-close on navigation click
        page.get_by_role("button", name="打开导航菜单").click()
        page.get_by_test_id("nav-link-issues").click()
        page.wait_for_url(re.compile(r".*/issues"), timeout=5_000)
        page.get_by_test_id("sidebar").wait_for(state="hidden", timeout=5_000)

        # Clickable mobile command palette trigger (< 640px)
        mob_cmd = page.get_by_test_id("mobile-command-palette-trigger")
        assert mob_cmd.is_visible()
        mob_cmd.click()
        page.get_by_test_id("command-palette-modal").wait_for(state="visible", timeout=5_000)
        _assert_no_horizontal_overflow(page, "mobile CommandPalette")
        page.keyboard.press("Escape")
        page.get_by_test_id("command-palette-modal").wait_for(state="hidden", timeout=5_000)

        for route in ("/", "/submissions", "/reports", "/issues", "/stats", "/guide", "/changelog", "/settings"):
            page.goto(f"{e2e_config.base_url}{route}", wait_until="networkidle")
            _assert_no_horizontal_overflow(page, f"mobile {route}")

        # DemoControlPanel + UpdateBanner on /changelog
        page.goto(f"{e2e_config.base_url}/changelog", wait_until="networkidle")
        page.get_by_role("button", name=re.compile(r"原型演示控制")).first.click()
        page.get_by_role("button", name=re.compile(r"v0\.6\.0|模拟大版本")).first.click()
        page.get_by_text(re.compile(r"v0\.6\.0")).first.wait_for(state="visible", timeout=5_000)
        _assert_no_horizontal_overflow(page, "mobile UpdateBanner")

        assert not responses_5xx, f"Unexpected 5xx responses: {responses_5xx}"
        session.assert_no_errors()
    finally:
        context.close()


@pytest.mark.tier5
@pytest.mark.ui
def test_t5_ui_02_mobile_lockfile_preset_fix_drawer_and_early_sse_abort(
    ui_browser: Any,
    e2e_config: E2EConfig,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    password = "ArgusMob!2026Pass"
    client = register_unique_user(prefix="t5_mob2", display_name="Mobile Review Tester", password=password)
    assert client.user is not None

    context = ui_browser.new_context(viewport={"width": 390, "height": 844})
    page = context.new_page()
    session = UIPageSession(page=page, base_url=e2e_config.base_url, screenshot_dir=e2e_config.screenshot_dir)
    responses_5xx: list[str] = []
    page.on("console", lambda m: session.console_errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: session.page_errors.append(str(e)))
    page.on("response", lambda r: responses_5xx.append(f"{r.status} {r.url}") if r.status >= 500 else None)

    try:
        _login_on_page(page, e2e_config.base_url, client.user["username"], password)
        page.goto(f"{e2e_config.base_url}/reports", wait_until="networkidle")

        page.get_by_role("button", name=re.compile(r"新建审查")).first.click()
        page.get_by_test_id("new-review-modal").wait_for(state="visible", timeout=5_000)
        _assert_no_horizontal_overflow(page, "mobile NewReviewModal")

        # Click lockfile/minified preset (GAP-05): must ignore lock/min.js AND flag division-by-zero
        page.get_by_test_id("preset-lockfile").click()
        page.get_by_test_id("review-submit-btn").click()

        page.get_by_text("建议修改").first.wait_for(state="visible", timeout=30_000)
        body_text = page.locator("body").inner_text()
        assert "package-lock.json" in body_text
        assert "dist/app.min.js" in body_text
        assert "app/service.py" in body_text
        _assert_no_horizontal_overflow(page, "mobile review detail")

        # Open FixPromptDrawer on /issues
        page.goto(f"{e2e_config.base_url}/issues", wait_until="networkidle")
        page.get_by_role("button", name=re.compile(r"生成.*修复提示词")).first.click()
        page.get_by_role("button", name=re.compile(r"复制")).first.wait_for(state="visible", timeout=15_000)
        _assert_no_horizontal_overflow(page, "mobile FixPromptDrawer")
        page.locator(
            '[role="dialog"] button[aria-label*="关闭"], [role="dialog"] button[aria-label*="Close" i]'
        ).first.click()

        # Early SSE abort on immediate route switch
        page.goto(f"{e2e_config.base_url}/reports", wait_until="networkidle")
        page.get_by_role("button", name=re.compile(r"新建审查")).first.click()
        page.get_by_test_id("preset-sql-injection").click()
        page.get_by_test_id("review-submit-btn").click()
        page.wait_for_url(re.compile(r".*/reports/[0-9a-f-]+"), timeout=10_000)
        page.goto(f"{e2e_config.base_url}/dashboard", wait_until="networkidle")

        # Background review still finishes cleanly via API
        revs = client.list_reviews(limit=5).json()["items"]
        assert len(revs) >= 2
        latest = client.wait_for_review_completion(revs[0]["id"])
        assert latest["status"] == "completed"

        assert not responses_5xx, f"Unexpected 5xx responses: {responses_5xx}"
        session.assert_no_errors()
    finally:
        context.close()


@pytest.mark.tier5
@pytest.mark.ui
def test_t5_ui_03_mobile_tablet_admin_view_switcher_and_settings_409(
    ui_browser: Any,
    admin_session: ApiClient,
    user_b: ApiClient,
    e2e_config: E2EConfig,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    assert admin_session.user is not None and user_b.user is not None

    # Part A: Admin on Tablet (768x1024) and Mobile (390x844) can switch views
    adm_ctx = ui_browser.new_context(viewport={"width": 768, "height": 1024})
    adm_page = adm_ctx.new_page()
    adm_session_ui = UIPageSession(
        page=adm_page, base_url=e2e_config.base_url, screenshot_dir=e2e_config.screenshot_dir
    )
    adm_page.on("console", lambda m: adm_session_ui.console_errors.append(m.text) if m.type == "error" else None)
    adm_page.on("pageerror", lambda e: adm_session_ui.page_errors.append(str(e)))

    try:
        _login_on_page(adm_page, e2e_config.base_url, e2e_config.admin_username, e2e_config.admin_password)
        _assert_no_horizontal_overflow(adm_page, "tablet 768 /")

        switcher = adm_page.get_by_test_id("sidebar-view-switcher")
        assert switcher.is_visible()
        adm_btn = adm_page.get_by_test_id("sidebar-view-admin-btn")
        usr_btn = adm_page.get_by_test_id("sidebar-view-user-btn")
        assert adm_btn.is_enabled()
        adm_btn.click()
        adm_page.wait_for_load_state("networkidle")
        usr_btn.click()
        adm_page.wait_for_load_state("networkidle")

        # Resize to mobile 390x844 and switch view via mobile drawer + open CommandPalette from sidebar
        adm_page.set_viewport_size({"width": 390, "height": 844})
        adm_page.get_by_role("button", name="打开导航菜单").click()
        adm_page.get_by_test_id("sidebar-view-switcher").wait_for(state="visible", timeout=5_000)
        adm_page.get_by_test_id("sidebar-view-admin-btn").click()
        adm_page.get_by_test_id("sidebar-view-user-btn").click()

        adm_page.get_by_test_id("sidebar-command-palette-trigger").click()
        adm_page.get_by_test_id("command-palette-modal").wait_for(state="visible", timeout=5_000)
        adm_page.keyboard.press("Escape")
        adm_session_ui.assert_no_errors()
    finally:
        adm_ctx.close()

    # Part B: SettingsPage 409 email collision error banner at mobile 390x844
    password = "ArgusSettings!2026"
    dev = register_unique_user(prefix="t5_set", display_name="Settings Tester", password=password)
    assert dev.user is not None

    ctx = ui_browser.new_context(viewport={"width": 390, "height": 844})
    page = ctx.new_page()
    session = UIPageSession(page=page, base_url=e2e_config.base_url, screenshot_dir=e2e_config.screenshot_dir)
    responses_5xx: list[str] = []
    page.on("console", lambda m: session.console_errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: session.page_errors.append(str(e)))
    page.on("response", lambda r: responses_5xx.append(f"{r.status} {r.url}") if r.status >= 500 else None)

    try:
        _login_on_page(page, e2e_config.base_url, dev.user["username"], password)
        page.goto(f"{e2e_config.base_url}/settings", wait_until="networkidle")
        _assert_no_horizontal_overflow(page, "mobile /settings")

        email_input = page.locator('input[type="email"]').first
        email_input.fill(user_b.user["email"])
        page.get_by_role("button", name="保存更改").click()

        page.get_by_text(re.compile(r"(already|存在|已被|409|冲突|registered)", re.I)).first.wait_for(
            state="visible", timeout=10_000
        )
        assert not responses_5xx, f"Unexpected 5xx responses: {responses_5xx}"
        assert not session.page_errors, f"Uncaught pageerror(s): {session.page_errors}"
        non_409_console = [c for c in session.console_errors if "409" not in c and "Conflict" not in c]
        assert not non_409_console, f"Unexpected console.error(s): {non_409_console}"
    finally:
        ctx.close()
