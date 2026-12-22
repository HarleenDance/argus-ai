"""Code review submission, listing, detail, active-status, and SSE streaming endpoints."""

from __future__ import annotations

import inspect
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from fastapi.responses import PlainTextResponse, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import AfterValidator
from sqlalchemy import case, delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.deps import ViewScope, bearer_scheme, resolve_stream_scope_with_db, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.models.llm_usage import LLMUsageLog
from app.models.review import Review, ReviewIssue
from app.schemas.issue import IssueItem
from app.schemas.review import (
    ActiveStatusResponse,
    ManualReviewRequest,
    MissedIssueFeedback,
    ReviewCreateRequest,
    ReviewDeleteResponse,
    ReviewDetail,
    ReviewListResponse,
    ReviewStatusType,
    ReviewSummary,
    VerdictType,
)
from app.schemas.validators import reject_null_bytes
from app.services.notification_service import add_notification
from app.services import knowledge_service
from app.services.review_events import review_event_bus
from app.services.review_consensus import markdown as consensus_markdown
from app.services.review_runner import launch_review_task, session_factory_from_db

router = APIRouter(prefix="/reviews", tags=["reviews"])

logger = logging.getLogger(__name__)

ACTIVE_REVIEW_STATUSES: tuple[str, ...] = ("pending", "parsing", "llm_review", "persisting")


def _to_review_summary(
    review: Review,
    *,
    issues_count: int = 0,
    open_issues_count: int = 0,
    deduplicated: bool = False,
) -> ReviewSummary:
    return ReviewSummary(
        id=review.id,
        owner_id=review.owner_id,
        title=review.title,
        source=review.source,  # type: ignore[arg-type]
        requirement_id=review.requirement_id,
        repo_name=review.repo_name,
        branch=review.branch,
        commit_sha=review.commit_sha,
        pr_number=review.pr_number,
        idempotency_key=review.idempotency_key,
        diff_truncated=review.diff_truncated,
        original_diff_chars=review.original_diff_chars,
        processed_diff_chars=review.processed_diff_chars,
        ignored_files=list(review.ignored_files or []),
        preprocessing_notes=list(review.preprocessing_notes or []),
        status=review.status,  # type: ignore[arg-type]
        verdict=review.verdict,  # type: ignore[arg-type]
        score=review.score,
        summary=review.summary,
        error_message=review.error_message,
        total_tokens=review.total_tokens,
        estimated_cost_usd=float(review.estimated_cost_usd),
        duration_ms=review.duration_ms,
        model_used=review.model_used,
        is_fallback=review.is_fallback,
        github_comment_posted=review.github_comment_posted,
        manual_review_status=review.manual_review_status,  # type: ignore[arg-type]
        manual_review_comment=review.manual_review_comment,
        manual_reviewed_at=review.manual_reviewed_at,
        issues_count=issues_count,
        open_issues_count=open_issues_count,
        deduplicated=deduplicated,
        created_at=review.created_at,
        completed_at=review.completed_at,
    )


async def _load_issue_counts_map(
    db: AsyncSession,
    review_ids: list[UUID],
) -> dict[UUID, tuple[int, int]]:
    if not review_ids:
        return {}
    stmt = (
        select(
            ReviewIssue.review_id,
            func.count(ReviewIssue.id).label("total_cnt"),
            func.coalesce(
                func.sum(case((ReviewIssue.status == "open", 1), else_=0)),
                0,
            ).label("open_cnt"),
        )
        .where(ReviewIssue.review_id.in_(review_ids))
        .group_by(ReviewIssue.review_id)
    )
    res = await db.execute(stmt)
    return {row.review_id: (int(row.total_cnt), int(row.open_cnt)) for row in res.all()}


@router.post("", response_model=ReviewSummary, status_code=status.HTTP_201_CREATED)
async def create_review(
    payload: ReviewCreateRequest,
    response: Response,
    idempotency_header: Annotated[
        str | None,
        Header(alias="Idempotency-Key", max_length=255),
        AfterValidator(reject_null_bytes),
    ] = None,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ReviewSummary:
    """Create a manual code review (idempotent by Idempotency-Key header or body key)."""
    owner_id = scope.user.id
    raw_key = idempotency_header if (idempotency_header and idempotency_header.strip()) else payload.idempotency_key
    idem_key = raw_key.strip() if (raw_key and raw_key.strip()) else None

    if idem_key is not None:
        existing_res = await db.execute(
            select(Review).where(
                Review.owner_id == owner_id,
                Review.idempotency_key == idem_key,
            )
        )
        existing = existing_res.scalar_one_or_none()
        if existing is not None:
            counts = await _load_issue_counts_map(db, [existing.id])
            total_cnt, open_cnt = counts.get(existing.id, (0, 0))
            response.status_code = status.HTTP_200_OK
            return _to_review_summary(
                existing,
                issues_count=total_cnt,
                open_issues_count=open_cnt,
                deduplicated=True,
            )

    baseline = {}
    if payload.replay_of or payload.primary_provider_id:
        from app.services.routing import replay
        baseline = await replay(db, owner_id, payload)
    clean_title = (payload.title or "").strip()
    if not clean_title:
        clean_title = (
            f"Review: {payload.repo_name.strip()}"
            if payload.repo_name and payload.repo_name.strip()
            else "Manual Diff Review"
        )

    options = None
    if payload.use_memory and not (payload.repo_name or '').strip():
        raise HTTPException(422, '启用缺陷记忆需要仓库名称')
    if payload.verification:
        from app.services.verification import prepare_options
        options = await prepare_options(db, owner_id, payload.verification)

    engineering = {"use_memory": True} if payload.use_memory else baseline
    if payload.routing:
        from app.services.routing import plan
        engineering["route"] = await plan(db, owner_id, payload)
    review = Review(
        engineering=engineering or None,
        verification_options=options,
        owner_id=owner_id,
        title=clean_title[:255],
        source="manual",
        repo_name=payload.repo_name.strip() if payload.repo_name and payload.repo_name.strip() else None,
        branch=payload.branch.strip() if payload.branch and payload.branch.strip() else None,
        commit_sha=payload.commit_sha.strip() if payload.commit_sha and payload.commit_sha.strip() else None,
        idempotency_key=idem_key,
        raw_diff=payload.raw_diff,
        original_diff_chars=len(payload.raw_diff),
        status="pending",
    )
    db.add(review)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if idem_key is not None:
            existing_res = await db.execute(
                select(Review).where(
                    Review.owner_id == owner_id,
                    Review.idempotency_key == idem_key,
                )
            )
            existing = existing_res.scalar_one_or_none()
            if existing is not None:
                counts = await _load_issue_counts_map(db, [existing.id])
                total_cnt, open_cnt = counts.get(existing.id, (0, 0))
                response.status_code = status.HTTP_200_OK
                return _to_review_summary(
                    existing,
                    issues_count=total_cnt,
                    open_issues_count=open_cnt,
                    deduplicated=True,
                )
        raise

    await db.refresh(review)
    launch_review_task(review.id, session_factory=session_factory_from_db(db))
    return _to_review_summary(review, issues_count=0, open_issues_count=0, deduplicated=False)


@router.get("/active-status", response_model=ActiveStatusResponse)
async def get_active_review_status(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ActiveStatusResponse:
    """Return currently active background review IDs for the top-bar status capsule."""
    stmt = select(Review.id).where(Review.status.in_(ACTIVE_REVIEW_STATUSES))
    if scope.owner_filter_id is not None:
        stmt = stmt.where(Review.owner_id == scope.owner_filter_id)
    stmt = stmt.order_by(Review.created_at.desc())

    res = await db.execute(stmt)
    active_ids = list(res.scalars().all())
    return ActiveStatusResponse(
        running=bool(active_ids),
        active_count=len(active_ids),
        active_review_ids=active_ids,
    )


@router.get("", response_model=ReviewListResponse)
async def list_reviews(
    status_filter: ReviewStatusType | None = Query(default=None, alias="status"),
    verdict: VerdictType | None = Query(default=None),
    mine_only: bool = Query(default=False),
    requirement_id: UUID | None = Query(default=None, alias="requirement_id"),
    q: Annotated[str | None, Query(), AfterValidator(reject_null_bytes)] = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ReviewListResponse:
    """List code reviews scoped by dual-view RBAC and optional filters."""
    visibility_filters = []
    if scope.owner_filter_id is not None or mine_only:
        visibility_filters.append(Review.owner_id == scope.user.id)

    active_stmt = select(func.count(Review.id)).where(
        Review.status.in_(ACTIVE_REVIEW_STATUSES),
        *visibility_filters,
    )
    active_count = int((await db.execute(active_stmt)).scalar_one() or 0)

    filters = list(visibility_filters)
    if status_filter is not None:
        filters.append(Review.status == status_filter)
    if verdict is not None:
        filters.append(Review.verdict == verdict)
    if requirement_id is not None:
        filters.append(Review.requirement_id == requirement_id)
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        filters.append(
            or_(
                Review.title.ilike(pattern),
                Review.repo_name.ilike(pattern),
                Review.branch.ilike(pattern),
                Review.summary.ilike(pattern),
            )
        )

    total_stmt = select(func.count(Review.id)).where(*filters)
    total = int((await db.execute(total_stmt)).scalar_one() or 0)

    items_stmt = (
        select(Review)
        .where(*filters)
        .order_by(Review.created_at.desc())
        .limit(limit)
        .offset(offset)
    )
    reviews = list((await db.execute(items_stmt)).scalars().all())
    counts_map = await _load_issue_counts_map(db, [r.id for r in reviews])

    summaries = [
        _to_review_summary(
            r,
            issues_count=counts_map.get(r.id, (0, 0))[0],
            open_issues_count=counts_map.get(r.id, (0, 0))[1],
        )
        for r in reviews
    ]
    return ReviewListResponse(items=summaries, total=total, active_count=active_count)


@router.get("/{review_id}", response_model=ReviewDetail)
async def get_review_detail(
    review_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ReviewDetail:
    """Get full review detail including processed diff and detected issues."""
    stmt = (
        select(Review)
        .options(selectinload(Review.issues))
        .where(Review.id == review_id)
    )
    review = (await db.execute(stmt)).scalar_one_or_none()
    if review is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Review not found")

    if not scope.is_admin_view and review.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this review",
        )

    sorted_issues = sorted(
        review.issues,
        key=lambda item: (item.created_at, item.line_number or 0),
    )
    issue_items = [IssueItem.model_validate(item) for item in sorted_issues]
    open_cnt = sum(1 for item in issue_items if item.status == "open")

    summary_data = _to_review_summary(
        review,
        issues_count=len(issue_items),
        open_issues_count=open_cnt,
    )
    return ReviewDetail(
        **summary_data.model_dump(),
        raw_diff=review.raw_diff,
        processed_diff=review.processed_diff,
        engineering=review.engineering,
        verification_trace=review.verification_trace,
        missed_issue_at=review.missed_issue_at,
        issues=issue_items,
    )


@router.delete("/{review_id}", response_model=ReviewDeleteResponse)
async def delete_review(
    review_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ReviewDeleteResponse:
    """Delete a finished review together with its issues and usage logs."""
    review = (
        await db.execute(select(Review).where(Review.id == review_id))
    ).scalar_one_or_none()
    if review is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Review not found")
    if not scope.is_admin_view and review.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to delete this review",
        )
    if review.status in ACTIVE_REVIEW_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Review is still running; wait for it to finish before deleting",
        )

    await db.execute(delete(ReviewIssue).where(ReviewIssue.review_id == review_id))
    await db.execute(delete(LLMUsageLog).where(LLMUsageLog.review_id == review_id))
    await db.delete(review)
    await db.commit()
    return ReviewDeleteResponse(id=review_id, deleted=True)


@router.post("/{review_id}/rerun", response_model=ReviewSummary)
async def rerun_review(
    review_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ReviewSummary:
    """Reset a finished/failed review and relaunch the full pipeline on its diff."""
    review = (
        await db.execute(select(Review).where(Review.id == review_id))
    ).scalar_one_or_none()
    if review is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Review not found")
    if not scope.is_admin_view and review.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to rerun this review",
        )
    if review.status in ACTIVE_REVIEW_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Review is already running",
        )

    await db.execute(delete(ReviewIssue).where(ReviewIssue.review_id == review_id))
    review.status = "pending"
    review.verdict = None
    # Re-running a historical report must not silently resend code to a second provider.
    review.engineering = None
    review.verification_options = None
    review.verification_trace = None
    review.score = None
    review.summary = None
    review.error_message = None
    review.total_tokens = 0
    review.duration_ms = 0
    review.model_used = ""
    review.is_fallback = False
    review.completed_at = None
    review.manual_review_status = None
    review.manual_review_comment = None
    review.manual_reviewer_id = None
    review.manual_reviewed_at = None
    await db.commit()

    launch_review_task(review_id, session_factory=session_factory_from_db(db))
    return _to_review_summary(review)


@router.post("/{review_id}/manual-review", response_model=ReviewDetail)
async def manual_review(
    review_id: UUID,
    payload: ManualReviewRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ReviewDetail:
    """Record the human review verdict on a completed AI review report.

    The verdict is repeatable (re-reviewing overwrites the previous one) but
    requires the AI review to be finished; rerunning the AI review clears it.
    """
    stmt = (
        select(Review)
        .options(selectinload(Review.issues))
        .where(Review.id == review_id)
    )
    review = (await db.execute(stmt)).scalar_one_or_none()
    if review is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Review not found")
    if not scope.is_admin_view and review.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to review this report",
        )
    if review.status in ACTIVE_REVIEW_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Review is still running; wait for it to finish before manual review",
        )
    if review.status != "completed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only completed reviews can be manually reviewed",
        )

    review.manual_review_status = payload.verdict
    review.manual_review_comment = payload.comment
    review.manual_reviewer_id = scope.user.id
    review.manual_reviewed_at = utcnow()

    # Team knowledge capture: a rejected manual review with a comment becomes
    # a reusable lesson injected into future SDD/TDD/review prompts.
    if payload.verdict == "rejected":
        try:
            await knowledge_service.capture_from_manual_review(db, review)
        except Exception as exc:  # pragma: no cover - capture must never block the verdict
            logger.warning("Knowledge capture failed for review %s: %s", review_id, exc)

    if review.owner_id is not None:
        add_notification(
            db,
            owner_id=review.owner_id,
            type="success" if payload.verdict == "approved" else "warning",
            title=(
                f"人工复核{'通过' if payload.verdict == 'approved' else '驳回'}：{review.title}"
            )[:255],
            body=(
                f"AI 结论 {review.verdict or '-'} · 评分 {review.score if review.score is not None else '-'}"
                + (f"\n{payload.comment[:400]}" if payload.comment else "")
            ),
            source="review",
        )

    await db.commit()

    sorted_issues = sorted(
        review.issues,
        key=lambda item: (item.created_at, item.line_number or 0),
    )
    issue_items = [IssueItem.model_validate(item) for item in sorted_issues]
    open_cnt = sum(1 for item in issue_items if item.status == "open")

    summary_data = _to_review_summary(
        review,
        issues_count=len(issue_items),
        open_issues_count=open_cnt,
    )
    return ReviewDetail(
        **summary_data.model_dump(),
        raw_diff=review.raw_diff,
        processed_diff=review.processed_diff,
        engineering=review.engineering,
        verification_trace=review.verification_trace,
        missed_issue_at=review.missed_issue_at,
        issues=issue_items,
    )


@router.put("/{review_id}/missed-issue")
async def set_missed_issue(
    review_id: UUID,
    payload: MissedIssueFeedback,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
):
    """Owner-confirmed feedback only. Admin views cannot change another user's policy."""
    review = await db.scalar(select(Review).where(
        Review.id == review_id, Review.owner_id == scope.user.id,
    ).with_for_update())
    if review is None:
        raise HTTPException(404, "Review not found")
    if not review.repo_name or not review.repo_name.strip() or review.status != "completed":
        raise HTTPException(409, "请在已完成且有仓库名的报告上登记漏报")
    if payload.missed:
        review.missed_issue_at = review.missed_issue_at or utcnow()
    else:
        review.missed_issue_at = None
    await db.commit()
    return {"missed_issue_at": review.missed_issue_at}


@router.get("/{review_id}/export/markdown")
async def export_review_markdown(
    review_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> PlainTextResponse:
    """Download the full review report (verdict, score, issues) as Markdown."""
    stmt = (
        select(Review)
        .options(selectinload(Review.issues))
        .where(Review.id == review_id)
    )
    review = (await db.execute(stmt)).scalar_one_or_none()
    if review is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Review not found")
    if not scope.is_admin_view and review.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to export this review",
        )

    sorted_issues = sorted(
        review.issues,
        key=lambda item: (item.created_at, item.line_number or 0),
    )

    def _fmt(value: object) -> str:
        return value if value else "—"

    lines: list[str] = [
        f"# 代码审查报告：{review.title}",
        "",
        f"- **审查 ID**：`{review.id}`",
        f"- **仓库/分支**：{_fmt(review.repo_name)} / {_fmt(review.branch)}",
        f"- **状态**：{review.status}",
        f"- **结论**：{_fmt(review.verdict)}",
        f"- **评分**：{_fmt(review.score)}",
        f"- **模型**：{_fmt(review.model_used) or 'deterministic-fallback'}"
        f"{'（降级）' if review.is_fallback else ''}",
        f"- **Token 消耗**：{review.total_tokens}",
        f"- **创建时间**：{review.created_at.isoformat(sep=' ', timespec='seconds')}",
        "",
        "## 模型摘要",
        "",
        _fmt(review.summary),
        "",
        *consensus_markdown(review.verification_trace, review.missed_issue_at),
        f"## 问题清单（共 {len(sorted_issues)} 项）",
        "",
    ]
    for idx, item in enumerate(sorted_issues, start=1):
        lines.extend(
            [
                f"### {idx}. [{item.severity}/{item.category}] {item.title}",
                "",
                f"- **状态**：{item.status}"
                + (f"（已解决：{item.resolved_at.isoformat(sep=' ', timespec='seconds')}）"
                   if item.resolved_at else ""),
                f"- **文件**：`{item.file_path}`"
                + (f"（第 {item.line_number} 行）" if item.line_number else ""),
                "",
            ]
        )
        if item.evidence_snippet:
            lines.extend(["**证据**：", "", "```", item.evidence_snippet, "```", ""])
        if item.description:
            lines.extend(["**描述**：", "", item.description, ""])
        if item.suggestion:
            lines.extend(["**修复建议**：", "", item.suggestion, ""])

    markdown = "\n".join(lines)
    filename = f"review-{str(review_id)[:8]}.md"
    return PlainTextResponse(
        content=markdown,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@asynccontextmanager
async def _open_short_lived_db(request: Request) -> AsyncIterator[AsyncSession]:
    """Resolve get_db (honoring app.dependency_overrides) and close it immediately after use."""
    provider = request.app.dependency_overrides.get(get_db, get_db)
    res = provider()
    if inspect.isasyncgen(res):
        try:
            session = await res.__anext__()
            yield session
        finally:
            await res.aclose()
    else:
        if inspect.isawaitable(res):
            res = await res
        yield res


@router.get("/{review_id}/stream")
async def stream_review_events(
    review_id: UUID,
    request: Request,
    view: Literal["user", "admin"] = Query(default="user"),
    token: str | None = Query(default=None),
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> StreamingResponse:
    """Stream real-time SSE review stage and completion events without holding a DB session."""
    async with _open_short_lived_db(request) as db:
        scope = await resolve_stream_scope_with_db(
            credentials=credentials,
            token=token,
            view=view,
            db=db,
        )
        review = (
            await db.execute(select(Review).where(Review.id == review_id))
        ).scalar_one_or_none()
        if review is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Review not found")

        if not scope.is_admin_view and review.owner_id != scope.user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to stream this review",
            )

        issues_count = int(
            (
                await db.execute(
                    select(func.count(ReviewIssue.id)).where(ReviewIssue.review_id == review_id)
                )
            ).scalar_one()
            or 0
        )

    return StreamingResponse(
        review_event_bus.stream_events(review, issues_count=issues_count),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
