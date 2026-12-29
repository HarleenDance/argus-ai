from __future__ import annotations

import os
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterator

import httpx
import pytest

_E2E_DIR = Path(__file__).resolve().parent
if str(_E2E_DIR) not in sys.path:
    sys.path.insert(0, str(_E2E_DIR))

from helpers import ApiClient, E2EConfig, unique_suffix  # noqa: E402


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--run-ui",
        action="store_true",
        default=False,
        help="Run optional Playwright/Chromium browser UI E2E tests (@pytest.mark.ui).",
    )


def pytest_configure(config: pytest.Config) -> None:
    e2e_dir = str(Path(__file__).resolve().parent)
    if e2e_dir not in sys.path:
        sys.path.insert(0, e2e_dir)

    markers = [
        "offline: Pure-local E2E helper self-checks (no live server required)",
        "tier1: Tier 1 core single-feature HTTP/SSE/webhook contracts",
        "tier2: Tier 2 boundary, negative, and corner-case contracts",
        "tier3: Tier 3 cross-feature combination contracts",
        "tier4: Tier 4 real-world multi-step application scenarios",
        "tier5: Tier 5 adversarial hardening HTTP/SSE/mobile/tablet coverage",
        "ui: Optional Playwright/Chromium browser UI verification (requires --run-ui)",
    ]
    for marker in markers:
        config.addinivalue_line("markers", marker)


@pytest.fixture(scope="session")
def e2e_config() -> E2EConfig:
    return E2EConfig.from_env()


@pytest.fixture(scope="session")
def http_client(e2e_config: E2EConfig) -> Iterator[httpx.Client]:
    with httpx.Client(
        base_url=e2e_config.base_url,
        timeout=httpx.Timeout(e2e_config.request_timeout, read=e2e_config.sse_timeout),
        follow_redirects=True,
    ) as client:
        yield client


@pytest.fixture(scope="session")
def server_ready(e2e_config: E2EConfig, http_client: httpx.Client) -> str:
    """Verify the Argus AI deployment is reachable and healthy; fail loudly if not."""
    try:
        resp = http_client.get("/health")
    except httpx.HTTPError as exc:
        pytest.fail(
            f"Live server at {e2e_config.base_url} is unreachable ({exc!r}). "
            "Start the stack (e.g. `docker compose up --build -d`) or set ARGUS_BASE_URL, "
            "or run `-m offline` for pre-Docker helper checks."
        )

    if resp.status_code != 200:
        pytest.fail(
            f"GET {e2e_config.base_url}/health returned HTTP {resp.status_code}: {resp.text}"
        )

    try:
        payload = resp.json()
    except ValueError as exc:
        pytest.fail(f"GET /health did not return valid JSON: {resp.text!r} ({exc})")

    if payload.get("status") != "ok" or not payload.get("version"):
        pytest.fail(
            f"GET /health returned unexpected payload {payload!r}; "
            "expected {'status': 'ok', 'version': '<semver>'}."
        )
    return e2e_config.base_url


@pytest.fixture(scope="session")
def admin_session(
    e2e_config: E2EConfig,
    server_ready: str,
    http_client: httpx.Client,
) -> ApiClient:
    """Bootstrap or log in as the first-user admin account idempotently."""
    client = ApiClient(http=http_client, config=e2e_config)

    login_resp = client.login(
        e2e_config.admin_password,
        username_or_email=e2e_config.admin_username,
    )
    if login_resp.status_code == 422:
        login_resp = client.login(
            e2e_config.admin_password,
            username=e2e_config.admin_username,
        )

    if login_resp.status_code == 200:
        data = login_resp.json()
        user = data.get("user", {})
        if user.get("role") != "admin":
            pytest.fail(
                f"Configured admin user {e2e_config.admin_username!r} exists with role="
                f"{user.get('role')!r}, not 'admin'. Set ARGUS_ADMIN_USERNAME / "
                "ARGUS_ADMIN_PASSWORD to the seeded admin credentials or reset the DB volume "
                "(`docker compose down -v`)."
            )
        return ApiClient(
            http=http_client,
            config=e2e_config,
            token=data["access_token"],
            user=user,
            created_freshly=False,
        )

    if login_resp.status_code != 401:
        pytest.fail(
            f"Unexpected status {login_resp.status_code} logging in admin "
            f"{e2e_config.admin_username!r}: {login_resp.text}"
        )

    reg_resp = client.register(
        username=e2e_config.admin_username,
        email=e2e_config.admin_email,
        password=e2e_config.admin_password,
        display_name="Argus E2E Admin",
    )
    if reg_resp.status_code != 201:
        pytest.fail(
            f"Failed to register bootstrap admin {e2e_config.admin_username!r}: "
            f"HTTP {reg_resp.status_code} {reg_resp.text}"
        )

    reg_data = reg_resp.json()
    user = reg_data.get("user", {})
    if user.get("role") != "admin":
        pytest.fail(
            f"Bootstrap registration for {e2e_config.admin_username!r} received role="
            f"{user.get('role')!r} instead of 'admin' because another user already exists "
            "in the database. Provide existing admin credentials via ARGUS_ADMIN_USERNAME / "
            "ARGUS_ADMIN_PASSWORD or reset the DB (`docker compose down -v`)."
        )

    return ApiClient(
        http=http_client,
        config=e2e_config,
        token=reg_data["access_token"],
        user=user,
        created_freshly=True,
    )


@pytest.fixture(scope="session")
def register_unique_user(
    admin_session: ApiClient,
    e2e_config: E2EConfig,
    http_client: httpx.Client,
) -> Callable[..., ApiClient]:
    """Factory creating regular 'user' accounts (guaranteed to run AFTER admin_session)."""
    assert admin_session.user is not None and admin_session.user.get("role") == "admin"

    def _factory(
        prefix: str = "dev",
        *,
        display_name: str | None = None,
        password: str = "ArgusDev!2026Pass",
    ) -> ApiClient:
        suffix = unique_suffix()
        username = f"{prefix}_{suffix}"
        email = f"{username}@example.com"
        anon = ApiClient(http=http_client, config=e2e_config)
        resp = anon.register(
            username=username,
            email=email,
            password=password,
            display_name=display_name,
        )
        assert resp.status_code == 201, f"Expected 201 registering {username}, got {resp.status_code}: {resp.text}"
        data = resp.json()
        assert data["user"]["role"] == "user", (
            f"Expected subsequent registered user {username!r} to have role='user', "
            f"got {data['user'].get('role')!r}"
        )
        return ApiClient(
            http=http_client,
            config=e2e_config,
            token=data["access_token"],
            user=data["user"],
            created_freshly=True,
        )

    return _factory


@pytest.fixture
def user_a(register_unique_user: Callable[..., ApiClient]) -> ApiClient:
    return register_unique_user(prefix="user_a", display_name="Developer A")


@pytest.fixture
def user_b(register_unique_user: Callable[..., ApiClient]) -> ApiClient:
    return register_unique_user(prefix="user_b", display_name="Developer B")


# ---------------------------------------------------------------------------
# Optional Playwright / Chromium UI Fixtures (@pytest.mark.ui)
# ---------------------------------------------------------------------------


def _resolve_browser_executable(config: E2EConfig) -> str | None:
    if config.browser_executable:
        return config.browser_executable

    local_app_data = os.environ.get("LOCALAPPDATA", "")
    if local_app_data:
        ms_pw = Path(local_app_data) / "ms-playwright"
        if ms_pw.is_dir():
            for candidate_dir in sorted(ms_pw.glob("chromium-*"), reverse=True):
                exe = candidate_dir / "chrome-win64" / "chrome.exe"
                if exe.is_file():
                    return str(exe)

    for system_path in (
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    ):
        if Path(system_path).is_file():
            return system_path
    return None


@dataclass
class UIPageSession:
    page: Any
    base_url: str
    screenshot_dir: Path | None
    console_errors: list[str] = field(default_factory=list)
    page_errors: list[str] = field(default_factory=list)

    def capture(self, name: str) -> Path | None:
        if not self.screenshot_dir:
            return None
        self.screenshot_dir.mkdir(parents=True, exist_ok=True)
        out = self.screenshot_dir / f"{name}.png"
        self.page.screenshot(path=str(out), full_page=True)
        return out

    def assert_no_errors(self, *, ignore_401_console: bool = False) -> None:
        filtered_console = [
            msg
            for msg in self.console_errors
            if not (ignore_401_console and ("401" in msg or "Unauthorized" in msg))
        ]
        assert not self.page_errors, f"Uncaught pageerror(s): {self.page_errors}"
        assert not filtered_console, f"Browser console.error(s): {filtered_console}"


@pytest.fixture(scope="session")
def ui_browser(
    request: pytest.FixtureRequest,
    e2e_config: E2EConfig,
    server_ready: str,
) -> Iterator[Any]:
    run_ui = bool(request.config.getoption("--run-ui")) or e2e_config.run_ui
    if not run_ui:
        pytest.skip("UI tests disabled by default; pass --run-ui or set ARGUS_RUN_UI=1.")

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        pytest.skip(
            "Python 'playwright' package is not installed in active interpreter; "
            "install playwright to run @pytest.mark.ui tests."
        )

    executable = _resolve_browser_executable(e2e_config)
    with sync_playwright() as pw:
        launch_kwargs: dict[str, Any] = {"headless": True}
        if executable:
            launch_kwargs["executable_path"] = executable
        browser = pw.chromium.launch(**launch_kwargs)
        try:
            yield browser
        finally:
            browser.close()


@pytest.fixture
def ui_session(
    ui_browser: Any,
    e2e_config: E2EConfig,
) -> Iterator[UIPageSession]:
    context = ui_browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()
    session = UIPageSession(
        page=page,
        base_url=e2e_config.base_url,
        screenshot_dir=e2e_config.screenshot_dir,
    )

    def _on_console(msg: Any) -> None:
        if msg.type == "error":
            session.console_errors.append(msg.text)

    def _on_pageerror(err: Any) -> None:
        session.page_errors.append(str(err))

    page.on("console", _on_console)
    page.on("pageerror", _on_pageerror)
    try:
        yield session
    finally:
        context.close()
