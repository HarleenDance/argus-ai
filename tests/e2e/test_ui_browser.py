from __future__ import annotations

import re
from typing import Any, Callable

import pytest
from playwright.sync_api import expect

from conftest import UIPageSession
from helpers import CANONICAL_SQLI_DIFF, ApiClient, unique_suffix


pytestmark = pytest.mark.ui


def _login_via_ui(
    ui_session: UIPageSession,
    username: str,
    password: str,
) -> None:
    page = ui_session.page
    page.goto(f"{ui_session.base_url}/login", wait_until="networkidle")

    # Ensure login mode if toggle tab exists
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

    submit_btn = page.locator('button[type="submit"]').first
    submit_btn.click()
    page.wait_for_url(re.compile(r".*/(dashboard)?$"), timeout=15_000)
    page.locator("main").wait_for(state="visible", timeout=15_000)
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(200)


def _register_via_ui(
    ui_session: UIPageSession,
    username: str,
    email: str,
    password: str,
    display_name: str,
) -> None:
    page = ui_session.page
    page.goto(f"{ui_session.base_url}/login", wait_until="networkidle")

    reg_tab = page.get_by_role("button", name=re.compile(r"(注册|Register|Sign Up)", re.I))
    assert reg_tab.count() > 0, "Expected Register tab/button on /login page"
    reg_tab.first.click()

    inputs = page.locator("form input")
    count = inputs.count()
    assert count >= 3, f"Expected at least 3 inputs on registration form, found {count}"

    # Fill fields by attribute / placeholder heuristics
    username_el = page.locator(
        '[data-testid="register-username-input"], input[name="username"], input[autocomplete="username"], input[placeholder*="用户名"]'
    ).first
    email_el = page.locator('input[name="email"], input[type="email"], input[placeholder*="邮箱"]').first
    password_el = page.locator('input[type="password"]').first
    display_el = page.locator(
        '[data-testid="register-displayname-input"], input[name="display_name"], input[placeholder*="昵称"], input[placeholder*="显示"]'
    ).first

    username_el.fill(username)
    email_el.fill(email)
    if display_el.count() > 0:
        display_el.fill(display_name)
    password_el.fill(password)

    page.locator('button[type="submit"]').first.click()
    page.wait_for_url(re.compile(r".*/(dashboard)?$"), timeout=15_000)
    page.locator("main").wait_for(state="visible", timeout=15_000)
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(200)


def _create_fresh_ui_user_and_login(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
    prefix: str = "ui_dev",
) -> ApiClient:
    password = "ArgusUIDev!2026"
    client = register_unique_user(prefix=prefix, display_name="UI Tester", password=password)
    assert client.user is not None
    _login_via_ui(ui_session, client.user["username"], password)
    return client


def test_t1_ui_01_register_login_and_shell_chrome(
    ui_session: UIPageSession,
    admin_session: ApiClient,
) -> None:
    assert admin_session.user is not None
    suffix = unique_suffix()
    username = f"uireg_{suffix}"
    _register_via_ui(
        ui_session,
        username=username,
        email=f"{username}@example.com",
        password="ArgusUIReg!2026",
        display_name="UI Reg User",
    )

    body_text = ui_session.page.locator("body").inner_text()
    assert "Argus" in body_text
    assert re.search(r"v\d+\.\d+\.\d+", body_text), "Expected semver badge in shell chrome"
    for nav_label in (
        "工作台",
        "需求工厂",
        "审查报告",
        "问题中心",
        "部署管道",
        "智能终端",
        "数据统计",
        "使用指南",
        "更新日志",
        "个人设置",
        "模型配置",
    ):
        assert nav_label in body_text, f"Missing sidebar route label: {nav_label}"
    assert "休眠" in body_text

    # v0.16.0: notification bell is mounted on the TopBar.
    bell = ui_session.page.locator('[data-testid="notification-bell"]')
    assert bell.count() == 1

    # Opening it shows the alert panel (empty for this fresh user is fine).
    bell.click()
    ui_session.page.wait_for_selector('[data-testid="notification-panel"]', timeout=5_000)
    ui_session.capture("t1_ui_01_notification_bell")
    ui_session.assert_no_errors()

    ui_session.capture("t1_ui_01_shell")
    ui_session.assert_no_errors()


def test_t1_ui_02_light_dark_theme_toggle_and_persistence(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_theme")
    page = ui_session.page

    html = page.locator("html")
    initial_dark = "dark" in (html.get_attribute("class") or "")

    theme_btn = page.locator(
        'button[aria-label*="主题"], button[title*="主题"], button[aria-label*="theme" i], button[title*="theme" i]'
    ).first
    theme_btn.click()

    after_click_dark = "dark" in (html.get_attribute("class") or "")
    assert after_click_dark != initial_dark

    page.reload(wait_until="networkidle")
    after_reload_dark = "dark" in (html.get_attribute("class") or "")
    assert after_reload_dark == after_click_dark

    ui_session.capture("t1_ui_02_dark_theme")
    ui_session.assert_no_errors()


def test_t1_ui_03_ctrl_k_command_palette(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_cmdk")
    page = ui_session.page

    page.keyboard.press("Control+k")
    palette_input = page.locator(
        '[role="dialog"] input, input[placeholder*="搜索"], input[placeholder*="跳转"]'
    ).first
    palette_input.wait_for(state="visible", timeout=5_000)
    palette_input.fill("统计")
    page.keyboard.press("Enter")
    page.wait_for_url(re.compile(r".*/stats"), timeout=5_000)

    # Open again and close with Escape
    page.keyboard.press("Control+k")
    palette_input.wait_for(state="visible", timeout=5_000)
    page.keyboard.press("Escape")
    palette_input.wait_for(state="hidden", timeout=5_000)

    ui_session.assert_no_errors()


def test_t1_ui_04_dashboard_widgets_and_submissions_page(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    client = _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_dash")
    rev = client.create_review(CANONICAL_SQLI_DIFF, title=f"UIDash_{unique_suffix()}").json()
    client.wait_for_review_completion(rev["id"])

    page = ui_session.page
    page.goto(f"{ui_session.base_url}/dashboard", wait_until="networkidle")
    dash_text = page.locator("body").inner_text()
    assert "工作台" in dash_text
    assert rev["title"] in dash_text or "问题" in dash_text
    ui_session.capture("t1_ui_04_dashboard")

    page.goto(f"{ui_session.base_url}/submissions", wait_until="networkidle")
    sub_text = page.locator("body").inner_text()
    assert "我的提交" in sub_text
    assert rev["title"] in sub_text
    ui_session.capture("t1_ui_04_submissions")
    ui_session.assert_no_errors()


def test_t1_ui_05_reports_new_review_sse_matrix_and_conclusion(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_rep")
    page = ui_session.page
    page.goto(f"{ui_session.base_url}/reports", wait_until="networkidle")

    new_btn = page.get_by_role("button", name=re.compile(r"新建审查")).first
    new_btn.click()

    title_str = f"UI SSE Matrix {unique_suffix()}"
    title_input = page.locator('[role="dialog"] input[type="text"]').first
    if title_input.count() > 0:
        title_input.fill(title_str)

    diff_area = page.locator('[role="dialog"] textarea').first
    diff_area.fill(CANONICAL_SQLI_DIFF)

    submit_btn = page.locator('[role="dialog"] button[type="submit"], [role="dialog"] button:has-text("开始"), [role="dialog"] button:has-text("提交")').first
    submit_btn.click()

    # Wait for completion text / conclusion card
    page.get_by_text(
        re.compile(r"(建议修改|通过|需要修改|approve|request_changes|Token|总耗时)", re.I)
    ).first.wait_for(
        state="visible",
        timeout=30_000,
    )
    body_text = page.locator("body").inner_text()
    assert "休眠" in body_text or "已完成" in body_text

    ui_session.capture("t1_ui_05_reports_sse")
    ui_session.assert_no_errors()


def test_t1_ui_06_issue_center_fix_prompt_drawer_and_zero_celebration(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    client = _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_iss")
    rev = client.create_review(CANONICAL_SQLI_DIFF, title=f"UIIssues_{unique_suffix()}").json()
    detail = client.wait_for_review_completion(rev["id"])
    assert len(detail["issues"]) >= 1

    page = ui_session.page
    page.goto(f"{ui_session.base_url}/issues", wait_until="networkidle")

    # Open AI Fix Prompt drawer on first issue
    fix_btn = page.get_by_role("button", name=re.compile(r"生成.*修复提示词")).first
    fix_btn.click()
    page.get_by_role("button", name=re.compile(r"复制")).first.wait_for(state="visible", timeout=15_000)
    ui_session.capture("t1_ui_06_fix_prompt_drawer")

    # Close drawer if close button exists
    close_btn = page.locator(
        '[role="dialog"] button[aria-label*="关闭"], [role="dialog"] button[aria-label*="Close" i]'
    ).first
    if close_btn.count() > 0 and close_btn.is_visible():
        close_btn.click()
        page.locator('[role="dialog"]').wait_for(state="hidden", timeout=5_000)

    # Resolve all open issues via UI buttons until zero-issue celebration appears
    for _ in range(len(detail["issues"]) + 2):
        resolve_btn = page.get_by_role("button", name=re.compile(r"(标记.*已处理|标记.*已解决|Resolve)", re.I))
        if resolve_btn.count() == 0:
            break
        resolve_btn.first.click()
        page.wait_for_timeout(400)

    page.locator('[data-testid="zero-issue-celebration"]').first.wait_for(state="visible", timeout=10_000)
    ui_session.capture("t1_ui_06_zero_celebration")
    ui_session.assert_no_errors()


def test_t1_ui_07_stats_guide_and_settings_pages(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_pages")
    page = ui_session.page

    for route, keyword, shot in (
        ("/stats", "数据统计", "t1_ui_07_stats"),
        ("/guide", "使用指南", "t1_ui_07_guide"),
        ("/settings", "个人设置", "t1_ui_07_settings"),
    ):
        page.goto(f"{ui_session.base_url}{route}", wait_until="networkidle")
        assert keyword in page.locator("body").inner_text()
        ui_session.capture(shot)

    ui_session.assert_no_errors()


def test_t1_ui_08_changelog_filters_and_demo_release_banner(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_cl")
    page = ui_session.page
    page.goto(f"{ui_session.base_url}/changelog", wait_until="networkidle")

    text = page.locator("body").inner_text()
    assert "v0.5.2" in text
    assert "v0.5.1" in text
    assert "v0.5.0" in text

    major_filter = page.get_by_text(re.compile(r"仅看大版本")).first
    major_filter.click()
    assert "v0.5.0" in page.locator("body").inner_text()
    major_filter.click()

    demo_btn = page.get_by_role("button", name=re.compile(r"原型演示控制")).first
    demo_btn.click()

    sim_major = page.get_by_role("button", name=re.compile(r"v0\.6\.0|模拟大版本")).first
    sim_major.click()
    page.get_by_text(re.compile(r"v0\.6\.0")).first.wait_for(state="visible", timeout=5_000)

    ui_session.capture("t1_ui_08_changelog_banner")
    ui_session.assert_no_errors()


def test_t2_ui_01_invalid_token_triggers_401_auto_logout(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_401")
    page = ui_session.page

    # Corrupt all auth-looking tokens in localStorage
    page.evaluate(
        """() => {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && /token|auth/i.test(k)) {
                    localStorage.setItem(k, 'invalid.expired.jwt.token');
                }
            }
        }"""
    )
    page.goto(f"{ui_session.base_url}/dashboard", wait_until="networkidle")
    page.wait_for_url(re.compile(r".*/login"), timeout=10_000)
    ui_session.assert_no_errors(ignore_401_console=True)


def test_t4_scen_05_full_end_to_end_browser_journey(
    ui_session: UIPageSession,
    admin_session: ApiClient,
) -> None:
    assert admin_session.user is not None
    page = ui_session.page
    suffix = unique_suffix()
    username = f"journey_{suffix}"

    # 1. Register via UI -> lands on Dashboard
    _register_via_ui(
        ui_session,
        username=username,
        email=f"{username}@example.com",
        password="ArgusJourney!2026",
        display_name="Journey Engineer",
    )

    # 2. Toggle Dark theme
    html = page.locator("html")
    initial_dark = "dark" in (html.get_attribute("class") or "")
    theme_btn = page.locator(
        'button[aria-label*="主题"], button[title*="主题"], button[aria-label*="theme" i], button[title*="theme" i]'
    ).first
    theme_btn.click()
    after_dark = "dark" in (html.get_attribute("class") or "")
    assert after_dark != initial_dark

    # 3. Ctrl+K jump to /reports
    page.keyboard.press("Control+k")
    palette_input = page.locator(
        '[role="dialog"] input, input[placeholder*="搜索"], input[placeholder*="跳转"]'
    ).first
    palette_input.wait_for(state="visible", timeout=5_000)
    palette_input.fill("审查报告")
    page.keyboard.press("Enter")
    page.wait_for_url(re.compile(r".*/reports"), timeout=5_000)

    # 4. Submit multi-defect diff via New Review modal & wait for SSE completion
    page.get_by_role("button", name=re.compile(r"新建审查")).first.click()
    page.locator('[role="dialog"] textarea').first.fill(CANONICAL_SQLI_DIFF)
    page.locator(
        '[role="dialog"] button[type="submit"], [role="dialog"] button:has-text("开始"), [role="dialog"] button:has-text("提交")'
    ).first.click()
    page.get_by_text(
        re.compile(r"(建议修改|通过|需要修改|approve|request_changes|Token|总耗时)", re.I)
    ).first.wait_for(
        state="visible",
        timeout=30_000,
    )
    ui_session.capture("t4_scen_05_reports")

    # 5. Navigate to /issues, generate fix prompt, resolve all issues -> celebration
    page.goto(f"{ui_session.base_url}/issues", wait_until="networkidle")
    page.get_by_role("button", name=re.compile(r"生成.*修复提示词")).first.click()
    page.get_by_role("button", name=re.compile(r"复制")).first.wait_for(state="visible", timeout=15_000)

    close_btn = page.locator(
        '[role="dialog"] button[aria-label*="关闭"], [role="dialog"] button[aria-label*="Close" i]'
    ).first
    if close_btn.count() > 0 and close_btn.is_visible():
        close_btn.click()
        page.locator('[role="dialog"]').wait_for(state="hidden", timeout=5_000)

    for _ in range(5):
        resolve_btn = page.get_by_role("button", name=re.compile(r"(标记.*已处理|标记.*已解决|Resolve)", re.I))
        if resolve_btn.count() == 0:
            break
        resolve_btn.first.click()
        page.wait_for_timeout(400)
    page.locator('[data-testid="zero-issue-celebration"]').first.wait_for(state="visible", timeout=10_000)

    # 6. Submissions, Dashboard & Stats
    page.goto(f"{ui_session.base_url}/submissions", wait_until="networkidle")
    assert "我的提交" in page.locator("body").inner_text()
    page.goto(f"{ui_session.base_url}/dashboard", wait_until="networkidle")
    page.goto(f"{ui_session.base_url}/stats", wait_until="networkidle")

    # 7. Changelog demo release banner
    page.goto(f"{ui_session.base_url}/changelog", wait_until="networkidle")
    page.get_by_role("button", name=re.compile(r"原型演示控制")).first.click()
    page.get_by_role("button", name=re.compile(r"v0\.6\.0|模拟大版本")).first.click()
    page.get_by_text(re.compile(r"v0\.6\.0")).first.wait_for(state="visible", timeout=5_000)

    # 8. Guide, Settings & Avatar logout
    page.goto(f"{ui_session.base_url}/guide", wait_until="networkidle")
    page.goto(f"{ui_session.base_url}/settings", wait_until="networkidle")

    avatar_btn = page.locator(
        'button[aria-label*="退出"], button[title*="退出"], button[aria-label*="登出"], button[title*="登出"]'
    ).first
    avatar_btn.click()
    page.wait_for_url(re.compile(r".*/login"), timeout=10_000)

    ui_session.capture("t4_scen_05_logged_out")
    ui_session.assert_no_errors()


def test_t1_ui_09_byok_model_provider_page_flow(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_byok")
    page = ui_session.page

    # 1. Open /models and verify empty state + preset templates
    page.goto(f"{ui_session.base_url}/models", wait_until="networkidle")
    body_text = page.locator("body").inner_text()
    assert "模型配置" in body_text
    assert "当前生效模型" in body_text
    assert "还没有模型配置" in body_text
    for preset_label in ("OpenAI", "DeepSeek", "Kimi (Moonshot)", "智谱 GLM", "Ollama 本地", "自定义"):
        assert preset_label in body_text, f"Missing provider preset: {preset_label}"
    ui_session.capture("t1_ui_09_byok_empty")

    # 2. Click the DeepSeek preset -> modal opens with prefilled fields
    page.get_by_role("button", name=re.compile(r"DeepSeek")).first.click()
    page.get_by_text("添加模型配置").wait_for(state="visible", timeout=5_000)

    # 3. Give it a unique name and an API key
    provider_name = f"BYOK UI {unique_suffix()}"
    name_input = page.locator('input[placeholder*="旗舰"]').first
    name_input.fill(provider_name)
    key_input = page.locator('input[type="password"]').first
    key_input.fill("sk-ui-byok-secret")

    # 4. Save (first provider for this user auto-activates)
    page.locator('[data-testid="provider-save-btn"]').click()
    card = page.locator(f'[data-testid="provider-card-{provider_name}"]')
    card.wait_for(state="visible", timeout=10_000)

    # 5. Card shows active badge + masked API key
    card_text = card.inner_text()
    assert "使用中" in card_text
    assert "deepseek-chat" in card_text
    assert "https://api.deepseek.com/v1" in card_text
    assert "sk-u***cret" in card_text  # masked: first 4 + *** + last 4
    assert "sk-ui-byok-secret" not in card_text

    # 6. Effective-model banner reports the user's own provider
    body_text = page.locator("body").inner_text()
    assert "来自你的配置" in body_text
    assert provider_name in body_text
    ui_session.capture("t1_ui_09_byok_active")

    # 7. Workspace AI assistant header shows the active model badge
    page.goto(f"{ui_session.base_url}/workspace", wait_until="networkidle")
    page.wait_for_timeout(500)
    workspace_text = page.locator("body").inner_text()
    assert "deepseek-chat" in workspace_text

    ui_session.capture("t1_ui_09_byok_workspace_badge")
    ui_session.assert_no_errors()


def test_t1_ui_10_report_manual_review_modal_flow(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    client = _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_mrev")
    rev = client.create_review(CANONICAL_SQLI_DIFF, title=f"UIManualReview_{unique_suffix()}").json()
    detail = client.wait_for_review_completion(rev["id"])
    assert detail["status"] == "completed"

    page = ui_session.page
    page.goto(f"{ui_session.base_url}/reports/{rev['id']}", wait_until="networkidle")

    # No manual review badge before the first verdict.
    assert page.locator('[data-testid="manual-review-status-badge"]').count() == 0

    # Open the manual review modal from the report detail page.
    page.locator('[data-testid="manual-review-open-btn"]').click()
    modal = page.locator('[data-testid="manual-review-modal"]')
    modal.wait_for(state="visible", timeout=10_000)
    assert "AI 审查结论" in modal.inner_text()
    ui_session.capture("t1_ui_10_manual_review_modal")

    # Reject with a comment first.
    page.locator('[data-testid="manual-review-reject-option"]').click()
    comment_box = page.locator('[data-testid="manual-review-comment"]')
    comment_box.fill("第 2 条属于误报，需要重审")
    page.locator('[data-testid="manual-review-submit-btn"]').click()
    modal.wait_for(state="hidden", timeout=10_000)

    badge = page.locator('[data-testid="manual-review-status-badge"]')
    badge.wait_for(state="visible", timeout=10_000)
    assert "人工复核驳回" in badge.inner_text()
    ui_session.capture("t1_ui_10_manual_review_rejected")

    # Reopen: previous verdict is prefilled and an overwrite notice is shown.
    page.locator('[data-testid="manual-review-open-btn"]').click()
    modal.wait_for(state="visible", timeout=10_000)
    assert "已有复核结论" in modal.inner_text()
    assert "覆盖" in modal.inner_text()

    # Overwrite with an approval.
    page.locator('[data-testid="manual-review-approve-option"]').click()
    page.locator('[data-testid="manual-review-submit-btn"]').click()
    modal.wait_for(state="hidden", timeout=10_000)
    badge.wait_for(state="visible", timeout=10_000)
    assert "人工复核通过" in badge.inner_text()

    ui_session.capture("t1_ui_10_manual_review_approved")
    ui_session.assert_no_errors()


def test_t1_ui_11_workspace_fused_chat_panel(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    """v0.20.0: WaLiCode-style fused workspace — file tree + editor + AI chat
    panel coexist in one screen (no mode toggle)."""
    _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_v20ws")
    page = ui_session.page
    page.goto(f"{ui_session.base_url}/workspace", wait_until="networkidle")

    # No dual-mode toggle anymore; the fused chat panel is always present.
    assert page.locator('[data-testid="workspace-mode-toggle"]').count() == 0
    panel = page.locator('[data-testid="ai-chat-panel"]')
    panel.wait_for(state="attached", timeout=10_000)
    ui_session.capture("t1_ui_11_fused_chat_panel")

    # Classic IDE columns coexist with the chat panel on the same screen.
    assert page.locator('[data-testid="workspace-mode-ide-btn"]').count() == 0
    editor_pane = page.locator('[data-testid="workspace-editor"]')
    # Editor container exists in the center column (may show empty state).
    assert page.locator("section").count() >= 1

    # Cloud mode: SSH host selector, quick actions, composer, agent toggle.
    assert page.locator('[data-testid="chat-ssh-host-select"]').count() == 1
    assert page.locator('[data-testid="chat-architecture-btn"]').count() == 1
    assert page.locator('[data-testid="chat-analyze-btn"]').count() == 1
    assert page.locator('[data-testid="chat-submit-review-btn"]').count() == 1
    assert page.locator('[data-testid="chat-mode-input"]').count() == 1
    assert page.locator('[data-testid="chat-mode-agent-toggle"]').count() == 1
    assert "对话式 AI 编程" in page.locator('[data-testid="chat-mode-messages"]').inner_text()

    # File-level assist quick actions moved into the chat panel.
    assert page.locator('[data-testid="workspace-assist-explain"]').count() == 1
    assert page.locator('[data-testid="workspace-assist-optimize"]').count() == 1

    # Empty workspace: file-level assist needs an open file (disabled).
    assert page.locator('[data-testid="workspace-assist-explain"]').is_disabled()

    ui_session.assert_no_errors()


def test_t1_ui_12_plugin_market_flow(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
) -> None:
    """v0.21.0: DSH-style plugin market — catalog, transparent install
    preview dialog, toggle, and two-step uninstall."""
    _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_v21mk")
    page = ui_session.page
    page.goto(f"{ui_session.base_url}/market", wait_until="networkidle")

    # Page shell: tabs + search + AI search + category pills + plugin cards.
    assert page.locator('[data-testid="market-page"]').count() == 1
    assert page.locator('[data-testid="market-tab-discover"]').count() == 1
    assert page.locator('[data-testid="market-tab-installed"]').count() == 1
    assert page.locator('[data-testid="market-search-input"]').count() == 1
    assert page.locator('[data-testid="market-ai-search-btn"]').count() == 1
    assert page.locator('[data-testid="market-category-all"]').count() == 1

    card = page.locator('[data-testid="market-plugin-card-test-generator"]')
    card.wait_for(state="visible", timeout=10_000)
    ui_session.capture("t1_ui_12_market_catalog")

    # Installed tab is empty before installing.
    page.locator('[data-testid="market-tab-installed"]').click()
    assert "还没有安装任何插件" in page.locator("body").inner_text()
    page.locator('[data-testid="market-tab-discover"]').click()

    # Install button opens the transparent preview dialog (DSH-style).
    page.locator('[data-testid="market-install-btn-test-generator"]').click()
    dialog = page.locator('[data-testid="market-install-dialog"]')
    dialog.wait_for(state="visible", timeout=10_000)
    dialog_text = dialog.inner_text()
    assert "安装「" in dialog_text
    assert "透明无代码执行" in dialog_text
    assert "完整提示词" in dialog_text
    ui_session.capture("t1_ui_12_market_install_dialog")

    # Confirm install: dialog closes and the card flips to 已安装.
    page.locator('[data-testid="market-install-confirm"]').click()
    dialog.wait_for(state="hidden", timeout=10_000)
    card_updated = page.locator('[data-testid="market-plugin-card-test-generator"]')
    expect(card_updated.get_by_text("已安装")).to_be_visible(timeout=10_000)
    assert page.locator('[data-testid="market-install-btn-test-generator"]').count() == 0
    ui_session.capture("t1_ui_12_market_installed")

    # Installed tab lists the install with a toggle.
    page.locator('[data-testid="market-tab-installed"]').click()
    row = page.locator('[data-testid="market-install-row-test-generator"]')
    row.wait_for(state="visible", timeout=10_000)
    assert "技能注入中" in row.inner_text()

    # Toggle off: skills stop injecting (row shows 已停用).
    page.locator('[data-testid="market-install-toggle-test-generator"]').click()
    expect(row.get_by_text("已停用")).to_be_visible(timeout=10_000)
    ui_session.capture("t1_ui_12_market_disabled")

    # Two-step uninstall: confirm button appears, then the row disappears.
    page.locator('[data-testid="market-uninstall-btn-test-generator"]').click()
    confirm_btn = page.locator('[data-testid="market-uninstall-confirm"]')
    confirm_btn.wait_for(state="visible", timeout=5_000)
    confirm_btn.click()
    expect(row).to_have_count(0, timeout=10_000)
    assert "还没有安装任何插件" in page.locator("body").inner_text()
    ui_session.capture("t1_ui_12_market_uninstalled")

    ui_session.assert_no_errors()


def test_t1_ui_13_chat_agent_platform_multimodal_flow(
    ui_session: UIPageSession,
    register_unique_user: Callable[..., ApiClient],
    tmp_path: Any,
) -> None:
    """v0.22.0: agent platform + multimodal chat — install a market agent,
    jump to chat with it pre-selected, attach a file, and manage agents."""
    _create_fresh_ui_user_and_login(ui_session, register_unique_user, prefix="ui_v22agent")
    page = ui_session.page

    # 1. Market: agents category shows agent-typed plugins.
    page.goto(f"{ui_session.base_url}/market", wait_until="networkidle")
    page.locator('[data-testid="market-category-agents"]').click()
    card = page.locator('[data-testid="market-plugin-card-sql-analyst"]')
    card.wait_for(state="visible", timeout=10_000)
    assert "智能体" in card.inner_text()
    ui_session.capture("t1_ui_13_market_agents_category")

    # 2. Install with the transparent persona preview dialog.
    page.locator('[data-testid="market-install-btn-sql-analyst"]').click()
    dialog = page.locator('[data-testid="market-install-dialog"]')
    dialog.wait_for(state="visible", timeout=10_000)
    assert "人设与工具集" in dialog.inner_text()
    ui_session.capture("t1_ui_13_agent_install_dialog")
    page.locator('[data-testid="market-install-confirm"]').click()
    dialog.wait_for(state="hidden", timeout=10_000)

    # 3. The installed card offers 去对话 which jumps to /chat with the
    #    agent pre-selected in the dropdown.
    goto_btn = page.locator('[data-testid="market-goto-chat-sql-analyst"]')
    goto_btn.wait_for(state="visible", timeout=10_000)
    goto_btn.click()
    page.wait_for_url(re.compile(r".*/chat$"), timeout=10_000)
    ui_session.capture("t1_ui_13_chat_preselected_agent")

    # 4. Open a new session; composer exposes agent select + attach + voice.
    page.locator('[data-testid="chat-new-session-btn"]').click()
    agent_select = page.locator('[data-testid="chat-agent-select"]')
    agent_select.wait_for(state="visible", timeout=10_000)
    assert page.locator('[data-testid="chat-attach-btn"]').count() == 1
    assert page.locator('[data-testid="chat-voice-btn"]').count() == 1
    assert page.locator('[data-testid="chat-agent-manage-btn"]').count() == 1
    # The market agent arrived pre-selected (not the default assistant).
    assert agent_select.input_value() != ""
    ui_session.capture("t1_ui_13_composer_agent_selected")

    # 5. Attach a text file: chips appear before sending.
    note = tmp_path / "note.md"
    note.write_text("# 附件笔记\n多模态上传测试。", encoding="utf-8")
    page.locator('input[type="file"]').set_input_files(str(note))
    chips = page.locator('[data-testid="chat-attachment-chips"]')
    chips.wait_for(state="visible", timeout=10_000)
    assert "note.md" in chips.inner_text()
    ui_session.capture("t1_ui_13_attachment_chips")

    # 6. Send with the selected agent: the user bubble records the
    #    attachment and the agent, fallback reply arrives.
    page.locator('[data-testid="chat-input"]').fill("请阅读附件内容并总结")
    page.locator('[data-testid="chat-send-btn"]').click()
    user_bubble = page.locator('[data-testid="chat-message-user"]').last
    user_bubble.wait_for(state="visible", timeout=15_000)
    user_text = user_bubble.inner_text()
    assert "[附件] note.md" in user_text
    assert "note.md" in page.locator('[data-testid="chat-message-user"]').last.inner_text()
    reply = page.locator('[data-testid="chat-message-assistant"]').last
    reply.wait_for(state="visible", timeout=15_000)
    assert "已收到附件" in reply.inner_text()
    ui_session.capture("t1_ui_13_message_with_attachment")

    # 7. Agent platform dialog: presets + the market agent + custom form.
    page.locator('[data-testid="chat-agent-manage-btn"]').click()
    agent_dialog = page.locator('[data-testid="chat-agent-dialog"]')
    agent_dialog.wait_for(state="visible", timeout=10_000)
    dialog_text = agent_dialog.inner_text()
    assert "创建自定义智能体" in dialog_text
    assert "预置" in dialog_text
    assert "市场" in dialog_text
    assert page.locator('[data-testid="chat-agent-form-name"]').count() == 1
    assert page.locator('[data-testid="chat-agent-form-prompt"]').count() == 1
    assert page.locator('[data-testid="chat-agent-form-submit"]').count() == 1
    ui_session.capture("t1_ui_13_agent_platform_dialog")

    # 8. Create a custom agent; it appears in the platform list.
    page.locator('[data-testid="chat-agent-form-icon"]').fill("🧮")
    page.locator('[data-testid="chat-agent-form-name"]').fill("SQL 优化专家")
    page.locator('[data-testid="chat-agent-form-prompt"]').fill("你是资深 DBA。")
    page.locator('[data-testid="chat-agent-form-submit"]').click()
    expect(agent_dialog.get_by_text("SQL 优化专家")).to_be_visible(timeout=10_000)
    ui_session.capture("t1_ui_13_custom_agent_created")

    # 9. The dropdown now lists the custom agent too (auto-retry while React
    #    re-renders the options after the create refresh).
    expect(
        agent_select.locator("option").filter(has_text="SQL 优化专家")
    ).to_have_count(1, timeout=10_000)
    page.keyboard.press("Escape")

    ui_session.assert_no_errors()
