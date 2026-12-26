"""Admin-owned opt-in repository bindings. PR payloads never select an account."""

import json
import re
from uuid import UUID
import httpx
from pydantic import BaseModel, ConfigDict
from fastapi import HTTPException

from app.core.config import settings
from app.schemas.review import VerificationOptions
from app.services.github_service import _json_headers


class Route(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner: UUID
    verification: VerificationOptions
    incremental: bool = False
    post_comment: bool = False


def binding(repo, sha):
    try:
        routes = json.loads(settings.PR_REVIEW_ROUTES)
        if not isinstance(routes, dict):
            raise ValueError()
        values = {k.casefold(): v for k, v in routes.items()}
        if repo.casefold() not in values:
            return None
        route = Route.model_validate(values[repo.casefold()])
    except (TypeError, ValueError) as exc:
        raise HTTPException(503, "PR review policy misconfigured") from exc
    if (
        not re.fullmatch(r"[a-zA-Z0-9_-]+/[\w.-]+", repo)
        or repo.split("/")[1] in (".", "..")
        or not re.fullmatch(r"[a-fA-F0-9]{40}", sha)
    ):
        raise HTTPException(422, "Invalid PR repository or commit")
    if not settings.GITHUB_TOKEN.strip() or settings.GITHUB_WEBHOOK_SECRET.strip() in (
        "",
        "change_me_github_webhook_secret",
    ):
        raise HTTPException(503, "PR review requires a private webhook secret and GitHub token")
    return route


async def current(repo, number, sha):
    url = f"{settings.GITHUB_API_BASE_URL.rstrip('/')}/repos/{repo}/pulls/{number}"
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            r = await client.get(url, headers=_json_headers(settings.GITHUB_TOKEN))
            r.raise_for_status()
            data = r.json()
            return (
                data["state"] == "open"
                and data["head"]["sha"] == sha
                and data["base"]["repo"]["full_name"].casefold() == repo.casefold()
            )
    except (httpx.HTTPError, KeyError, ValueError, AttributeError, TypeError):
        return False


def summary(sha, issues, trace, fallback, truncated):
    """Only fixed labels and counts. Never publish model text, private context or source."""
    audit = trace.get("audit") or {}
    complete = bool(audit) and trace.get("status") == "complete" and not fallback and not truncated
    state = "双模型复核完成" if complete else "复核未完整完成"
    advice = (
        "请人工核对"
        if issues or not complete or audit.get("needs_manual")
        else "本轮未报告问题，仍需测试与人工确认"
    )
    return (
        f"### Argus AI · {state}\n\n提交 {sha[:12]} · {len(issues)} 条发现 · "
        f"{sum(1 for x in issues if x.needs_manual_confirmation)} 条待确认\n\n{advice}。详细证据见 Argus 审查报告。"
    )
