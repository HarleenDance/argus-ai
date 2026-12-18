"""GitHub webhook signature verification, PR diff fetch, Markdown comment posting, and proactive PR creation."""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
from typing import Literal

import httpx

from app.core.config import settings
from app.models.review import Review, ReviewIssue

logger = logging.getLogger(__name__)


def _json_headers(tok: str) -> dict[str, str]:
    return {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {tok}",
        "User-Agent": f"{settings.APP_NAME}/{settings.APP_VERSION}",
    }


def verify_github_signature(
    payload_body: bytes,
    signature_header: str | None,
    secret: str,
) -> Literal["ok", "missing", "invalid"]:
    """Verify X-Hub-Signature-256 HMAC-SHA256 header against raw request body."""
    if not signature_header or not signature_header.strip():
        return "missing"

    sig = signature_header.strip()
    if not secret or not secret.strip() or not sig.startswith("sha256="):
        return "invalid"

    expected = "sha256=" + hmac.new(
        secret.strip().encode("utf-8"),
        payload_body,
        hashlib.sha256,
    ).hexdigest()
    return "ok" if hmac.compare_digest(expected, sig) else "invalid"


async def fetch_pr_diff(
    repo_full_name: str,
    pr_number: int,
    *,
    token: str | None = None,
    api_base_url: str | None = None,
    timeout: float = 20.0,
) -> str:
    """Fetch unified diff for a GitHub pull request via REST API."""
    base = (api_base_url or settings.GITHUB_API_BASE_URL).rstrip("/")
    url = f"{base}/repos/{repo_full_name}/pulls/{pr_number}"
    headers: dict[str, str] = {
        "Accept": "application/vnd.github.v3.diff",
        "User-Agent": f"{settings.APP_NAME}/{settings.APP_VERSION}",
    }
    tok = (token if token is not None else settings.GITHUB_TOKEN).strip()
    if tok:
        headers["Authorization"] = f"Bearer {tok}"

    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout)) as client:
        resp = await client.get(url, headers=headers)
        resp.raise_for_status()
        return resp.text


def format_pr_review_markdown(review: Review, issues: list[ReviewIssue]) -> str:
    """Render structured code review findings into a Markdown GitHub PR comment."""
    verdict_badge = {
        "approve": "APPROVE",
        "comment": "COMMENT",
        "request_changes": "REQUEST CHANGES",
    }.get(review.verdict or "comment", (review.verdict or "comment").upper())

    lines: list[str] = [
        f"## Argus AI Code Review (`v{settings.APP_VERSION}`)",
        "",
        f"- **Verdict**: `{verdict_badge}`",
        f"- **Quality Score**: **{review.score if review.score is not None else 'N/A'}/100**",
        f"- **Model**: `{review.model_used or 'deterministic-fallback'}`"
        + (" _(fallback)_" if review.is_fallback else ""),
        f"- **Issues Found**: {len(issues)}",
        "",
        "### Summary",
        review.summary or "Automated code review completed.",
    ]

    if review.preprocessing_notes:
        lines.extend(["", "### Preprocessing Notes"])
        for note in review.preprocessing_notes:
            lines.append(f"- {note}")

    if issues:
        lines.extend(["", "### Findings"])
        for idx, item in enumerate(issues[:20], start=1):
            loc = f"{item.file_path}:{item.line_number}" if item.line_number is not None else item.file_path
            manual_tag = " `[待人工确认]`" if item.needs_manual_confirmation else ""
            lines.append(
                f"{idx}. **[{item.severity.upper()} / {item.category}]** `{loc}` — "
                f"{item.title}{manual_tag}"
            )
            if item.description:
                lines.append(f"   - **Detail**: {item.description}")
            if item.suggestion:
                lines.append(f"   - **Suggestion**: {item.suggestion}")
        if len(issues) > 20:
            lines.append(f"\n_...and {len(issues) - 20} additional finding(s) in Argus AI._")
    else:
        lines.extend(["", "No issues detected."])

    return "\n".join(lines)


async def post_pr_comment(
    repo_full_name: str,
    pr_number: int,
    body_markdown: str,
    *,
    token: str | None = None,
    api_base_url: str | None = None,
    timeout: float = 20.0,
) -> bool:
    """Post a Markdown review comment to a GitHub pull request."""
    tok = (token if token is not None else settings.GITHUB_TOKEN).strip()
    if not tok:
        return False

    base = (api_base_url or settings.GITHUB_API_BASE_URL).rstrip("/")
    url = f"{base}/repos/{repo_full_name}/issues/{pr_number}/comments"
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {tok}",
        "User-Agent": f"{settings.APP_NAME}/{settings.APP_VERSION}",
    }

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout)) as client:
            resp = await client.post(url, headers=headers, json={"body": body_markdown})
            resp.raise_for_status()
            return True
    except Exception as exc:
        logger.warning(
            "Failed to post GitHub PR comment to %s#%s: %s",
            repo_full_name,
            pr_number,
            exc,
        )
        return False


async def get_default_branch(
    repo_full_name: str,
    *,
    token: str | None = None,
    api_base_url: str | None = None,
    timeout: float = 20.0,
) -> str:
    """Fetch the repository's default branch name (``main``/``master``)."""
    tok = (token if token is not None else settings.GITHUB_TOKEN).strip()
    if not tok:
        raise RuntimeError("GitHub token is not configured")

    base = (api_base_url or settings.GITHUB_API_BASE_URL).rstrip("/")
    headers = _json_headers(tok)
    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout)) as client:
        resp = await client.get(f"{base}/repos/{repo_full_name}", headers=headers)
        resp.raise_for_status()
        return str(resp.json().get("default_branch") or "main")


async def create_branch(
    repo_full_name: str,
    branch_name: str,
    *,
    from_branch: str,
    token: str | None = None,
    api_base_url: str | None = None,
    timeout: float = 20.0,
) -> bool:
    """Create ``branch_name`` pointing at the head of ``from_branch``.

    Idempotent: an already-existing branch is treated as success so repeat
    submissions never fail on ``Reference already exists``.
    """
    tok = (token if token is not None else settings.GITHUB_TOKEN).strip()
    if not tok:
        return False

    base = (api_base_url or settings.GITHUB_API_BASE_URL).rstrip("/")
    headers = _json_headers(tok)
    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout)) as client:
        existing = await client.get(
            f"{base}/repos/{repo_full_name}/git/ref/heads/{branch_name}",
            headers=headers,
        )
        if existing.status_code == 200:
            return True
        if existing.status_code != 404:
            existing.raise_for_status()

        source_ref = await client.get(
            f"{base}/repos/{repo_full_name}/git/ref/heads/{from_branch}",
            headers=headers,
        )
        source_ref.raise_for_status()
        sha = str(source_ref.json().get("object", {}).get("sha") or "")
        if not sha:
            raise RuntimeError(f"Cannot resolve head SHA of branch {from_branch}")

        created = await client.post(
            f"{base}/repos/{repo_full_name}/git/refs",
            headers=headers,
            json={"ref": f"refs/heads/{branch_name}", "sha": sha},
        )
        created.raise_for_status()
        logger.info("Created GitHub branch %s on %s", branch_name, repo_full_name)
        return True


async def commit_file(
    repo_full_name: str,
    path: str,
    content: str,
    *,
    branch: str,
    message: str,
    token: str | None = None,
    api_base_url: str | None = None,
    timeout: float = 20.0,
) -> dict:
    """Create or update a single file on ``branch`` via the contents API.

    Returns ``{"commit_sha", "path", "html_url"}``.
    """
    tok = (token if token is not None else settings.GITHUB_TOKEN).strip()
    if not tok:
        raise RuntimeError("GitHub token is not configured")

    encoded = base64.b64encode(content.encode("utf-8")).decode("ascii")
    base = (api_base_url or settings.GITHUB_API_BASE_URL).rstrip("/")
    headers = _json_headers(tok)
    url = f"{base}/repos/{repo_full_name}/contents/{path}"
    body = {"message": message, "content": encoded, "branch": branch}

    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout)) as client:
        resp = await client.put(url, headers=headers, json=body)
        resp.raise_for_status()
        data = resp.json()
        return {
            "commit_sha": str(data.get("commit", {}).get("sha") or ""),
            "path": str(data.get("content", {}).get("path") or path),
            "html_url": str(data.get("content", {}).get("html_url") or ""),
        }


async def create_pull_request(
    repo_full_name: str,
    *,
    head: str,
    base_branch: str,
    title: str,
    body: str = "",
    token: str | None = None,
    api_base_url: str | None = None,
    timeout: float = 20.0,
) -> dict:
    """Open a pull request from ``head`` into ``base_branch``.

    When an open PR for the same head branch already exists (GitHub 422),
    its number/url is returned instead so repeat submissions stay idempotent.
    Returns ``{"number", "html_url", "head_sha"}``.
    """
    tok = (token if token is not None else settings.GITHUB_TOKEN).strip()
    if not tok:
        raise RuntimeError("GitHub token is not configured")

    api_base = (api_base_url or settings.GITHUB_API_BASE_URL).rstrip("/")
    headers = _json_headers(tok)
    url = f"{api_base}/repos/{repo_full_name}/pulls"
    payload = {"title": title, "head": head, "base": base_branch, "body": body}

    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout)) as client:
        resp = await client.post(url, headers=headers, json=payload)
        if resp.status_code == 422:
            owner = repo_full_name.split("/")[0]
            listed = await client.get(
                url,
                headers=headers,
                params={"head": f"{owner}:{head}", "state": "open"},
            )
            listed.raise_for_status()
            items = listed.json() or []
            if items:
                data = items[0]
                logger.info(
                    "Reusing open GitHub PR %s#%s for branch %s",
                    repo_full_name,
                    data.get("number"),
                    head,
                )
                return {
                    "number": int(data.get("number") or 0),
                    "html_url": str(data.get("html_url") or ""),
                    "head_sha": str((data.get("head") or {}).get("sha") or ""),
                }
        resp.raise_for_status()
        data = resp.json()
        logger.info(
            "Opened GitHub PR %s#%s (%s -> %s)",
            repo_full_name,
            data.get("number"),
            head,
            base_branch,
        )
        return {
            "number": int(data["number"]),
            "html_url": str(data.get("html_url") or ""),
            "head_sha": str((data.get("head") or {}).get("sha") or ""),
        }
