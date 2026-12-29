"""GitHub webhook receiver with HMAC-SHA256 validation, PR diff fetch, and comment postback."""

from __future__ import annotations

import hashlib
import json
import logging

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.session import get_db
from app.models.review import Review
from app.schemas.webhook import GitHubWebhookPayload, WebhookAckResponse
from app.services import github_service
from app.services import team_ci, pr_policy
from app.services.review_runner import launch_review_task, session_factory_from_db

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/webhooks", tags=["webhooks"])

_ACCEPTED_PR_ACTIONS: frozenset[str] = frozenset({"opened", "synchronize", "reopened"})


@router.post("/github", response_model=WebhookAckResponse, status_code=status.HTTP_200_OK)
async def handle_github_webhook(
    request: Request,
    x_hub_signature_256: str | None = Header(default=None, alias="X-Hub-Signature-256"),
    x_github_event: str | None = Header(default=None, alias="X-GitHub-Event"),
    db: AsyncSession = Depends(get_db),
) -> WebhookAckResponse | JSONResponse:
    """Validate GitHub webhook signature and queue pull request reviews."""
    raw_body = await request.body()
    sig_status = github_service.verify_github_signature(
        raw_body,
        x_hub_signature_256,
        settings.GITHUB_WEBHOOK_SECRET,
    )
    if sig_status == "missing":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing X-Hub-Signature-256 header",
        )
    if sig_status == "invalid":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid X-Hub-Signature-256 signature",
        )

    try:
        parsed_json = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid JSON webhook payload",
        ) from exc

    try:
        payload = GitHubWebhookPayload.model_validate(parsed_json)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=jsonable_encoder(exc.errors()),
        ) from exc

    event_type = (x_github_event or "").strip().lower()
    if event_type == "ping":
        return WebhookAckResponse(
            status="ok",
            message=payload.zen or "pong",
            repo=payload.repository.full_name if payload.repository else None,
        )

    if event_type == "workflow_run":
        count = await team_ci.receive(db, parsed_json)
        return WebhookAckResponse(status="accepted" if count else "ignored",
                                  message=f"Updated {count} project workflows")

    if event_type != "pull_request":
        return WebhookAckResponse(
            status="ignored",
            message=f"Event '{event_type or 'unknown'}' ignored",
            repo=payload.repository.full_name if payload.repository else None,
        )

    action = (payload.action or "").strip().lower()
    repo_name = payload.repository.full_name if payload.repository else None
    pr_number = payload.pull_request.number if payload.pull_request else None

    if action not in _ACCEPTED_PR_ACTIONS:
        return WebhookAckResponse(
            status="ignored",
            message=f"Pull request action '{action or 'unknown'}' ignored",
            pr_number=pr_number,
            repo=repo_name,
        )

    if payload.repository is None or payload.pull_request is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="pull_request event missing repository or pull_request object",
        )

    pr = payload.pull_request
    repo = payload.repository.full_name
    head_sha = (pr.head.sha or "").strip()
    head_ref = (pr.head.ref or "").strip()
    owner_id, options, route = None, None, None
    if settings.PR_REVIEW_ROUTES.strip():
        route = pr_policy.binding(repo,head_sha)
        if not route:
            return WebhookAckResponse(status="ignored", message="Repository outside PR review policy")
        owner_id = route.owner
    idem_key = f"github:{repo}:pr-{pr.number}:{head_sha or action}"
    if len(idem_key) > 255:
        digest = hashlib.sha256(idem_key.encode("utf-8")).hexdigest()[:16]
        idem_key = f"{idem_key[:238]}:{digest}"

    existing = (
        await db.execute(
            select(Review).where(
                Review.owner_id == owner_id,
                Review.idempotency_key == idem_key,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        ack = WebhookAckResponse(
            status="accepted",
            message="Duplicate webhook delivery",
            review_id=existing.id,
            pr_number=pr.number,
            repo=repo,
        )
        return JSONResponse(status_code=status.HTTP_202_ACCEPTED, content=ack.model_dump(mode="json"))

    if route:
        from app.services.verification import prepare_options
        if not await pr_policy.current(repo, pr.number, head_sha):
            raise HTTPException(409, "PR head unavailable or changed")
        options = await prepare_options(db, owner_id, route.verification)
    raw_diff: str
    fetch_error: str | None = None
    if (settings.GITHUB_TOKEN or "").strip():
        try:
            raw_diff = await github_service.fetch_pr_diff(repo, pr.number)
            if "\x00" in raw_diff:
                raw_diff = raw_diff.replace("\x00", "")
        except Exception as exc:
            logger.warning("Failed to fetch PR diff for %s#%s: %s", repo, pr.number, exc)
            raw_diff = ""
            fetch_error = f"Failed to fetch live diff from GitHub for {repo}#{pr.number}: {exc}"
    else:
        raw_diff = (
            f"# GitHub PR #{pr.number} ({repo}) — GITHUB_TOKEN not configured; "
            f"diff fetch skipped.\n"
            f"# Title: {pr.title}\n"
            f"# Branch: {head_ref} | Commit: {head_sha}\n"
        )

    if route:
        if fetch_error or not raw_diff.strip():
            raise HTTPException(502, "PR diff unavailable")
        if not await pr_policy.current(repo, pr.number, head_sha):
            raise HTTPException(409, "PR head changed while loading diff")
    review = Review(
        owner_id=owner_id, verification_options=options,
        engineering={"pr_policy": True, "incremental":route.incremental, "comment": "pending" if route.post_comment else "off"} if route else None,
        title=f"PR #{pr.number}: {pr.title}"[:255],
        source="github_webhook",
        repo_name=repo[:255],
        branch=head_ref[:255] if head_ref else None,
        commit_sha=head_sha[:64] if head_sha else None,
        pr_number=pr.number,
        idempotency_key=idem_key,
        raw_diff=raw_diff,
        original_diff_chars=len(raw_diff),
        status="pending",
        error_message=fetch_error[:2000] if fetch_error else None,
    )
    db.add(review)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        existing = (
            await db.execute(
                select(Review).where(
                    Review.owner_id == owner_id,
                    Review.idempotency_key == idem_key,
                )
            )
        ).scalar_one_or_none()
        if existing is not None:
            ack = WebhookAckResponse(
                status="accepted",
                message="Duplicate webhook delivery",
                review_id=existing.id,
                pr_number=pr.number,
                repo=repo,
            )
            return JSONResponse(status_code=status.HTTP_202_ACCEPTED, content=ack.model_dump(mode="json"))
        raise

    await db.refresh(review)
    launch_review_task(
        review.id,
        session_factory=session_factory_from_db(db),
        post_github_comment=fetch_error is None and (not route or route.post_comment),
        fetch_error=fetch_error,
    )

    ack = WebhookAckResponse(
        status="accepted",
        message="Pull request review queued",
        review_id=review.id,
        pr_number=pr.number,
        repo=repo,
    )
    return JSONResponse(status_code=status.HTTP_202_ACCEPTED, content=ack.model_dump(mode="json"))
