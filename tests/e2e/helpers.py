from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
from httpx_sse import connect_sse


REPO_ROOT = Path(__file__).resolve().parents[2]
VALID_REVIEW_STATUSES = {"pending", "parsing", "llm_review", "persisting", "completed", "failed"}
VALID_VERDICTS = {"approve", "comment", "request_changes"}
VALID_SEVERITIES = {"critical", "high", "medium", "low", "info"}
VALID_CATEGORIES = {"security", "bug", "performance", "maintainability", "style"}
VALID_ISSUE_STATUSES = {"open", "resolved"}


def parse_dotenv_file(path: Path) -> dict[str, str]:
    """Parse a .env file using UTF-8 (stripping BOM) without external dependencies."""
    if not path.is_file():
        return {}
    result: dict[str, str] = {}
    raw_text = path.read_text(encoding="utf-8-sig")
    for raw_line in raw_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        if "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip().lstrip("\ufeff")
        val = val.strip()
        if not key:
            continue
        if val.startswith('"'):
            chars: list[str] = []
            i = 1
            closed = False
            while i < len(val):
                ch = val[i]
                if ch == "\\" and i + 1 < len(val) and val[i + 1] in {'"', "\\"}:
                    chars.append(val[i + 1])
                    i += 2
                    continue
                if ch == '"':
                    trailing = val[i + 1 :].strip()
                    if not trailing or trailing.startswith("#"):
                        val = "".join(chars)
                        closed = True
                        break
                chars.append(ch)
                i += 1
            if not closed and "#" in val:
                val = val.split("#", 1)[0].strip()
        elif val.startswith("'"):
            end_idx = val.find("'", 1)
            if end_idx != -1:
                trailing = val[end_idx + 1 :].strip()
                if not trailing or trailing.startswith("#"):
                    val = val[1:end_idx]
                elif "#" in val:
                    val = val.split("#", 1)[0].strip()
            elif "#" in val:
                val = val.split("#", 1)[0].strip()
        elif "#" in val:
            val = val.split("#", 1)[0].strip()
        result[key] = val
    return result


@dataclass(frozen=True)
class E2EConfig:
    base_url: str
    admin_username: str
    admin_email: str
    admin_password: str
    github_webhook_secret: str
    request_timeout: float
    sse_timeout: float
    run_ui: bool
    browser_executable: str | None
    screenshot_dir: Path | None

    @classmethod
    def from_env(cls, repo_root: Path | None = None) -> E2EConfig:
        root = repo_root or REPO_ROOT
        dotenv_values = parse_dotenv_file(root / ".env")

        base_url = os.environ.get("ARGUS_BASE_URL", "http://localhost:8080").strip().rstrip("/")
        admin_username = os.environ.get("ARGUS_ADMIN_USERNAME", "argus_e2e_admin").strip()
        admin_email = os.environ.get("ARGUS_ADMIN_EMAIL", "argus_e2e_admin@example.com").strip()
        admin_password = os.environ.get("ARGUS_ADMIN_PASSWORD", "ArgusE2E_Admin!2026")

        secret = (
            os.environ.get("ARGUS_GITHUB_WEBHOOK_SECRET")
            or os.environ.get("GITHUB_WEBHOOK_SECRET")
            or dotenv_values.get("GITHUB_WEBHOOK_SECRET", "")
        )

        request_timeout = float(os.environ.get("ARGUS_REQUEST_TIMEOUT", "15.0"))
        sse_timeout = float(os.environ.get("ARGUS_SSE_TIMEOUT", "45.0"))
        run_ui_raw = os.environ.get("ARGUS_RUN_UI", "").strip().lower()
        run_ui = run_ui_raw in {"1", "true", "yes"}
        browser_executable = os.environ.get("ARGUS_BROWSER_EXECUTABLE", "").strip() or None
        screenshot_raw = os.environ.get("ARGUS_SCREENSHOT_DIR", "").strip()
        screenshot_dir = Path(screenshot_raw) if screenshot_raw else None

        return cls(
            base_url=base_url,
            admin_username=admin_username,
            admin_email=admin_email,
            admin_password=admin_password,
            github_webhook_secret=secret,
            request_timeout=request_timeout,
            sse_timeout=sse_timeout,
            run_ui=run_ui,
            browser_executable=browser_executable,
            screenshot_dir=screenshot_dir,
        )


def serialize_json_bytes(payload: Any) -> bytes:
    """Serialize JSON deterministically for byte-exact HMAC-SHA256 signing."""
    return json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def sign_github_payload(raw_body: bytes, secret: str) -> str:
    """Compute GitHub X-Hub-Signature-256 header value."""
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def unique_suffix() -> str:
    return uuid.uuid4().hex[:10]


def is_valid_uuid(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        uuid.UUID(value)
        return True
    except ValueError:
        return False


def make_tampered_jwt(secret: str = "wrong-e2e-secret", expired: bool = False) -> str:
    """Create a synthetic HS256 JWT using Python stdlib only (no PyJWT dependency)."""
    header = {"alg": "HS256", "typ": "JWT"}
    now = int(time.time())
    payload = {
        "sub": str(uuid.uuid4()),
        "role": "admin",
        "iat": now - 120,
        "exp": (now - 60) if expired else (now + 3600),
    }

    def _b64url(data: bytes) -> str:
        return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")

    encoded_header = _b64url(serialize_json_bytes(header))
    encoded_payload = _b64url(serialize_json_bytes(payload))
    signing_input = f"{encoded_header}.{encoded_payload}".encode("ascii")
    sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{encoded_header}.{encoded_payload}.{_b64url(sig)}"


@dataclass(frozen=True)
class SSEEvent:
    event: str
    data_raw: str
    data_json: dict[str, Any] | None
    id: str | None = None


@dataclass(frozen=True)
class CollectedSSE:
    status_code: int
    headers: dict[str, str]
    events: list[SSEEvent]
    elapsed_seconds: float

    @property
    def terminal_event(self) -> SSEEvent | None:
        for ev in reversed(self.events):
            if ev.event in {"completed", "failed"}:
                return ev
        return None


class SSEHttpError(RuntimeError):
    def __init__(self, status_code: int, body_text: str) -> None:
        super().__init__(f"SSE endpoint returned HTTP {status_code}: {body_text}")
        self.status_code = status_code
        self.body_text = body_text


def collect_sse_events(
    client: httpx.Client,
    url: str,
    headers: dict[str, str] | None = None,
    params: dict[str, Any] | None = None,
    timeout: float = 45.0,
) -> CollectedSSE:
    """Consume an SSE stream until a terminal 'completed' or 'failed' event arrives."""
    req_headers = {"Accept": "text/event-stream"}
    if headers:
        req_headers.update(headers)

    started = time.monotonic()
    events: list[SSEEvent] = []
    with connect_sse(
        client,
        "GET",
        url,
        headers=req_headers,
        params=params,
        timeout=timeout,
    ) as event_source:
        resp = event_source.response
        if resp.status_code >= 400:
            body_bytes = resp.read()
            raise SSEHttpError(resp.status_code, body_bytes.decode("utf-8", errors="replace"))

        norm_headers = {k.lower(): v for k, v in resp.headers.items()}
        for sse in event_source.iter_sse():
            raw_data = sse.data or ""
            parsed: dict[str, Any] | None = None
            if raw_data.strip():
                loaded = json.loads(raw_data)
                if isinstance(loaded, dict):
                    parsed = loaded
            ev_name = sse.event or "message"
            events.append(
                SSEEvent(
                    event=ev_name,
                    data_raw=raw_data,
                    data_json=parsed,
                    id=sse.id or None,
                )
            )
            if ev_name in {"completed", "failed"}:
                break

    elapsed = time.monotonic() - started
    return CollectedSSE(
        status_code=200,
        headers=norm_headers,
        events=events,
        elapsed_seconds=elapsed,
    )


@dataclass
class ApiClient:
    http: httpx.Client
    config: E2EConfig
    token: str | None = None
    user: dict[str, Any] | None = field(default=None)
    created_freshly: bool = False

    def with_token(self, token: str | None, user: dict[str, Any] | None = None) -> ApiClient:
        return ApiClient(
            http=self.http,
            config=self.config,
            token=token,
            user=user,
            created_freshly=False,
        )

    def _auth_headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        hdrs: dict[str, str] = {}
        if self.token:
            hdrs["Authorization"] = f"Bearer {self.token}"
        if extra:
            hdrs.update(extra)
        return hdrs

    def register(
        self,
        username: str,
        email: str,
        password: str,
        display_name: str | None = None,
    ) -> httpx.Response:
        payload: dict[str, Any] = {
            "username": username,
            "email": email,
            "password": password,
        }
        if display_name is not None:
            payload["display_name"] = display_name
        return self.http.post("/api/auth/register", json=payload)

    def login(
        self,
        password: str,
        *,
        username: str | None = None,
        email: str | None = None,
        username_or_email: str | None = None,
    ) -> httpx.Response:
        payload: dict[str, Any] = {"password": password}
        if username_or_email is not None:
            payload["username_or_email"] = username_or_email
        if username is not None:
            payload["username"] = username
        if email is not None:
            payload["email"] = email
        return self.http.post("/api/auth/login", json=payload)

    def me(self) -> httpx.Response:
        return self.http.get("/api/auth/me", headers=self._auth_headers())

    def patch_me(
        self,
        *,
        display_name: str | None = None,
        email: str | None = None,
    ) -> httpx.Response:
        payload: dict[str, Any] = {}
        if display_name is not None:
            payload["display_name"] = display_name
        if email is not None:
            payload["email"] = email
        return self.http.patch("/api/auth/me", json=payload, headers=self._auth_headers())

    def create_review(
        self,
        raw_diff: str,
        *,
        title: str | None = None,
        repo_name: str | None = None,
        branch: str | None = None,
        commit_sha: str | None = None,
        idempotency_key: str | None = None,
        header_idempotency_key: str | None = None,
        view: str = "user",
    ) -> httpx.Response:
        payload: dict[str, Any] = {"raw_diff": raw_diff}
        if title is not None:
            payload["title"] = title
        if repo_name is not None:
            payload["repo_name"] = repo_name
        if branch is not None:
            payload["branch"] = branch
        if commit_sha is not None:
            payload["commit_sha"] = commit_sha
        if idempotency_key is not None:
            payload["idempotency_key"] = idempotency_key

        extra_headers: dict[str, str] = {}
        if header_idempotency_key is not None:
            extra_headers["Idempotency-Key"] = header_idempotency_key

        return self.http.post(
            "/api/reviews",
            params={"view": view},
            json=payload,
            headers=self._auth_headers(extra_headers),
        )

    def list_reviews(
        self,
        *,
        view: str = "user",
        status: str | None = None,
        verdict: str | None = None,
        mine_only: bool | None = None,
        q: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> httpx.Response:
        params: dict[str, Any] = {"view": view, "limit": limit, "offset": offset}
        if status is not None:
            params["status"] = status
        if verdict is not None:
            params["verdict"] = verdict
        if mine_only is not None:
            params["mine_only"] = str(mine_only).lower()
        if q is not None:
            params["q"] = q
        return self.http.get("/api/reviews", params=params, headers=self._auth_headers())

    def get_review(self, review_id: str, *, view: str = "user") -> httpx.Response:
        return self.http.get(
            f"/api/reviews/{review_id}",
            params={"view": view},
            headers=self._auth_headers(),
        )

    def active_status(self, *, view: str = "user") -> httpx.Response:
        return self.http.get(
            "/api/reviews/active-status",
            params={"view": view},
            headers=self._auth_headers(),
        )

    def stream_review(
        self,
        review_id: str,
        *,
        view: str = "user",
        use_query_token: bool = False,
        use_bearer: bool = True,
        timeout: float | None = None,
    ) -> CollectedSSE:
        params: dict[str, Any] = {"view": view}
        headers: dict[str, str] = {}
        if use_bearer and self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if use_query_token and self.token:
            params["token"] = self.token
        return collect_sse_events(
            self.http,
            f"/api/reviews/{review_id}/stream",
            headers=headers,
            params=params,
            timeout=timeout or self.config.sse_timeout,
        )

    def stream_review_raw(
        self,
        review_id: str,
        *,
        view: str = "user",
        token_param: str | None = None,
        use_bearer: bool = True,
    ) -> httpx.Response:
        params: dict[str, Any] = {"view": view}
        if token_param is not None:
            params["token"] = token_param
        headers = self._auth_headers() if use_bearer else {}
        return self.http.get(
            f"/api/reviews/{review_id}/stream",
            params=params,
            headers=headers,
        )

    def wait_for_review_completion(
        self,
        review_id: str,
        *,
        view: str = "user",
        timeout: float | None = None,
        poll_interval: float = 0.25,
    ) -> dict[str, Any]:
        deadline = time.monotonic() + (timeout or self.config.sse_timeout)
        last_body: dict[str, Any] = {}
        while time.monotonic() < deadline:
            resp = self.get_review(review_id, view=view)
            resp.raise_for_status()
            last_body = resp.json()
            if last_body.get("status") in {"completed", "failed"}:
                return last_body
            time.sleep(poll_interval)
        raise TimeoutError(
            f"Review {review_id} did not reach terminal state within timeout; last={last_body}"
        )

    def list_issues(
        self,
        *,
        view: str = "user",
        status: str | None = None,
        severity: str | None = None,
        category: str | None = None,
        review_id: str | None = None,
        q: str | None = None,
        limit: int | None = None,
        offset: int | None = None,
    ) -> httpx.Response:
        params: dict[str, Any] = {"view": view}
        if status is not None:
            params["status"] = status
        if severity is not None:
            params["severity"] = severity
        if category is not None:
            params["category"] = category
        if review_id is not None:
            params["review_id"] = review_id
        if q is not None:
            params["q"] = q
        if limit is not None:
            params["limit"] = limit
        if offset is not None:
            params["offset"] = offset
        return self.http.get("/api/issues", params=params, headers=self._auth_headers())

    def patch_issue(
        self,
        issue_id: str,
        *,
        status: str,
        view: str = "user",
    ) -> httpx.Response:
        return self.http.patch(
            f"/api/issues/{issue_id}",
            params={"view": view},
            json={"status": status},
            headers=self._auth_headers(),
        )

    def fix_prompt(self, issue_id: str, *, view: str = "user") -> httpx.Response:
        return self.http.post(
            f"/api/issues/{issue_id}/fix-prompt",
            params={"view": view},
            headers=self._auth_headers(),
        )

    def dashboard(self, *, view: str = "user") -> httpx.Response:
        return self.http.get(
            "/api/dashboard",
            params={"view": view},
            headers=self._auth_headers(),
        )

    def stats(self, *, view: str = "user") -> httpx.Response:
        return self.http.get(
            "/api/stats",
            params={"view": view},
            headers=self._auth_headers(),
        )

    def send_webhook(
        self,
        event_name: str,
        payload: dict[str, Any],
        *,
        secret: str | None = None,
        signature_override: str | None = None,
        omit_signature: bool = False,
    ) -> httpx.Response:
        raw_body = serialize_json_bytes(payload)
        headers: dict[str, str] = {
            "Content-Type": "application/json",
            "X-GitHub-Event": event_name,
        }
        if not omit_signature:
            if signature_override is not None:
                headers["X-Hub-Signature-256"] = signature_override
            else:
                effective_secret = (
                    secret if secret is not None else self.config.github_webhook_secret
                )
                headers["X-Hub-Signature-256"] = sign_github_payload(raw_body, effective_secret)
        return self.http.post("/api/webhooks/github", content=raw_body, headers=headers)


# ---------------------------------------------------------------------------
# Unified Git Diff Fixtures & Builders
# ---------------------------------------------------------------------------


def build_file_diff(
    file_path: str,
    added_lines: list[str],
    *,
    context_lines: list[str] | None = None,
    removed_lines: list[str] | None = None,
    new_file: bool = True,
) -> str:
    """Build a valid unified git diff chunk for a single file."""
    ctx = context_lines or []
    rem = removed_lines or []
    old_count = len(ctx) + len(rem)
    new_count = len(ctx) + len(added_lines)

    if new_file:
        header_lines = [
            f"diff --git a/{file_path} b/{file_path}",
            "new file mode 100644",
            "index 0000000..1111111",
            "--- /dev/null",
            f"+++ b/{file_path}",
            f"@@ -0,0 +1,{max(1, new_count)} @@",
        ]
    else:
        header_lines = [
            f"diff --git a/{file_path} b/{file_path}",
            "index 1111111..2222222 100644",
            f"--- a/{file_path}",
            f"+++ b/{file_path}",
            f"@@ -1,{max(1, old_count)} +1,{max(1, new_count)} @@",
        ]

    body: list[str] = []
    for line in ctx:
        body.append(f" {line}")
    for line in rem:
        body.append(f"-{line}")
    for line in added_lines:
        body.append(f"+{line}")

    return "\n".join(header_lines + body) + "\n"


def build_diff(files: list[tuple[str, list[str]]]) -> str:
    """Build a multi-file unified git diff."""
    return "".join(build_file_diff(path, lines) for path, lines in files)


CANONICAL_SQLI_DIFF = build_file_diff(
    "backend/auth_repo.py",
    [
        "def find_user_by_name(cursor, username: str):",
        "    query = f\"SELECT id, username, role FROM users WHERE username = '{username}'\"",
        "    cursor.execute(query)",
        "    return cursor.fetchone()",
    ],
)

CANONICAL_SECRET_DIFF = build_file_diff(
    "backend/config.py",
    [
        'APP_SECRET = "fictional-storage-fixture"',
        'API_SECRET_KEY = "fictional-billing-fixture"',
        "def get_billing_key() -> str:",
        "    return API_SECRET_KEY",
    ],
)

CANONICAL_DIV_ZERO_DIFF = build_file_diff(
    "backend/metrics.py",
    [
        "def calculate_average_latency(total_ms: float, request_count: int) -> float:",
        "    avg = total_ms / request_count",
        "    return round(avg, 2)",
    ],
)

CANONICAL_N_PLUS_ONE_DIFF = build_file_diff(
    "backend/orders_service.py",
    [
        "def list_user_order_totals(db, users):",
        "    totals = []",
        "    for user in users:",
        "        orders = db.execute(\"SELECT amount FROM orders WHERE user_id = :uid\", {\"uid\": user.id}).fetchall()",
        "        totals.append(sum(row[0] for row in orders))",
        "    return totals",
    ],
)

CANONICAL_CLEAN_DIFF = build_file_diff(
    "backend/math_utils.py",
    [
        "from __future__ import annotations",
        "",
        "def safe_ratio(numerator: float, denominator: float) -> float:",
        "    if denominator == 0:",
        "        return 0.0",
        "    return round(numerator / denominator, 4)",
    ],
)

CANONICAL_MULTI_DEFECT_WITH_IGNORED_DIFF = (
    CANONICAL_SQLI_DIFF
    + CANONICAL_SECRET_DIFF
    + CANONICAL_DIV_ZERO_DIFF
    + CANONICAL_N_PLUS_ONE_DIFF
    + build_file_diff(
        "frontend/package-lock.json",
        [
            "{",
            '  "name": "argus-frontend",',
            '  "lockfileVersion": 3',
            "}",
        ],
    )
    + build_file_diff(
        "frontend/dist/bundle.min.js",
        [
            "var a=1,b=2;console.log(a+b);",
        ],
    )
)

LOCKFILE_ONLY_DIFF = (
    build_file_diff(
        "package-lock.json",
        ['{"name": "demo", "lockfileVersion": 3}'],
    )
    + build_file_diff(
        "pnpm-lock.yaml",
        ["lockfileVersion: '9.0'"],
    )
    + build_file_diff(
        "dist/vendor.min.js",
        ["!function(){return 42}();"],
    )
)


def build_exact_length_diff(
    target_chars: int = 60000,
    file_path: str = "backend/large_clean.py",
) -> str:
    """Construct a valid single-file unified diff whose exact length is target_chars."""
    line_template = "def helper_{idx:05d}(value: int) -> int: return value + {idx:05d}"
    sample_lines: list[str] = []
    idx = 0
    while True:
        candidate = line_template.format(idx=idx)
        probe = build_file_diff(file_path, sample_lines + [candidate])
        if len(probe) > target_chars:
            break
        sample_lines.append(candidate)
        idx += 1

    current = build_file_diff(file_path, sample_lines)
    diff_needed = target_chars - len(current)
    if diff_needed > 0:
        if sample_lines and diff_needed <= 3:
            sample_lines[-1] = sample_lines[-1] + ("#" * diff_needed)
            trial = build_file_diff(file_path, sample_lines)
            if len(trial) == target_chars:
                return trial
        for pad in range(max(0, diff_needed - 15), diff_needed + 1):
            trial_lines = sample_lines + ["#" + ("x" * pad)]
            trial = build_file_diff(file_path, trial_lines)
            if len(trial) == target_chars:
                return trial
        if sample_lines:
            base_len = len(build_file_diff(file_path, sample_lines))
            extra = target_chars - base_len
            sample_lines[-1] = sample_lines[-1] + (" " + "#" + "a" * max(0, extra - 2))
            trial = build_file_diff(file_path, sample_lines)
            if len(trial) == target_chars:
                return trial
    return build_file_diff(file_path, sample_lines)[:target_chars]


def build_oversized_diff(
    min_chars: int = 60500,
    *,
    include_ignored: bool = False,
) -> str:
    """Build a valid multi-file unified diff exceeding min_chars."""
    parts: list[str] = []
    if include_ignored:
        parts.append(
            build_file_diff(
                "yarn.lock",
                ["# yarn lockfile v1", 'lodash@^4.17.21:', '  version "4.17.21"'],
            )
        )
    parts.append(CANONICAL_SQLI_DIFF)

    filler_lines: list[str] = []
    idx = 0
    current_len = sum(len(p) for p in parts)
    while current_len < min_chars:
        chunk_lines = [
            f"def generated_handler_{i:05d}(x: int) -> int: return x + {i}"
            for i in range(idx, idx + 50)
        ]
        filler_lines.extend(chunk_lines)
        idx += 50
        filler_diff = build_file_diff("backend/generated_bulk.py", filler_lines)
        current_len = sum(len(p) for p in parts) + len(filler_diff)

    parts.append(build_file_diff("backend/generated_bulk.py", filler_lines))
    return "".join(parts)


def make_github_pr_payload(
    action: str,
    *,
    pr_number: int = 101,
    repo_full_name: str = "octocat/argus-demo",
    title: str = "feat: add sample PR change",
    head_sha: str = "abc1234def5678901234567890abcdef12345678",
    head_ref: str = "feature/e2e-webhook",
) -> dict[str, Any]:
    return {
        "action": action,
        "number": pr_number,
        "pull_request": {
            "number": pr_number,
            "title": title,
            "html_url": f"https://github.com/{repo_full_name}/pull/{pr_number}",
            "diff_url": f"https://github.com/{repo_full_name}/pull/{pr_number}.diff",
            "head": {
                "sha": head_sha,
                "ref": head_ref,
            },
            "base": {
                "ref": "main",
            },
            "user": {
                "login": "octocat",
            },
        },
        "repository": {
            "full_name": repo_full_name,
            "name": repo_full_name.split("/")[-1],
            "owner": {"login": repo_full_name.split("/")[0]},
        },
    }
