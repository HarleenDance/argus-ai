"""Issue center listing, status transitions, resilient AI fix-prompt generation, and auto-fix."""

from __future__ import annotations

import logging
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import AfterValidator
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.base import utcnow
from app.db.session import get_db
from app.llm.client import llm
from app.llm.fallback import generate_fallback_fix_prompt
from app.models.autofix import IssueAutoFix
from app.models.review import Review, ReviewIssue
from app.models.workspace import WorkspaceFile
from app.schemas.issue import (
    CategoryType,
    FixPromptResponse,
    IssueAutoFixApplyResponse,
    IssueAutoFixItem,
    IssueAutoFixResponse,
    IssueAutoFixReviewRequest,
    IssueAutoFixReviewResponse,
    IssueBulkUpdateRequest,
    IssueBulkUpdateResponse,
    IssueItem,
    IssueListResponse,
    IssueStatusType,
    IssueUpdateRequest,
    IssueUpdateResponse,
    SeverityType,
)
from app.schemas.validators import reject_null_bytes
from app.services.autofix_runner import apply_autofix_patch, launch_autofix_task
from app.services.review_runner import session_factory_from_db

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/issues", tags=["issues"])


@router.get("", response_model=IssueListResponse)
async def list_issues(
    status_filter: IssueStatusType | None = Query(default=None, alias="status"),
    severity: SeverityType | None = Query(default=None),
    category: CategoryType | None = Query(default=None),
    review_id: UUID | None = Query(default=None),
    q: Annotated[str | None, Query(), AfterValidator(reject_null_bytes)] = None,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> IssueListResponse:
    """List review issues with filters and scope-wide open/resolved counts."""
    count_filters = []
    if scope.owner_filter_id is not None:
        count_filters.append(ReviewIssue.owner_id == scope.owner_filter_id)
    if review_id is not None:
        count_filters.append(ReviewIssue.review_id == review_id)

    open_count = int(
        (
            await db.execute(
                select(func.count(ReviewIssue.id)).where(
                    ReviewIssue.status == "open",
                    *count_filters,
                )
            )
        ).scalar_one()
        or 0
    )
    resolved_count = int(
        (
            await db.execute(
                select(func.count(ReviewIssue.id)).where(
                    ReviewIssue.status == "resolved",
                    *count_filters,
                )
            )
        ).scalar_one()
        or 0
    )

    filters = list(count_filters)
    if status_filter is not None:
        filters.append(ReviewIssue.status == status_filter)
    if severity is not None:
        filters.append(ReviewIssue.severity == severity)
    if category is not None:
        filters.append(ReviewIssue.category == category)
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        filters.append(
            or_(
                ReviewIssue.title.ilike(pattern),
                ReviewIssue.file_path.ilike(pattern),
                ReviewIssue.description.ilike(pattern),
                ReviewIssue.evidence_snippet.ilike(pattern),
            )
        )

    total = int(
        (await db.execute(select(func.count(ReviewIssue.id)).where(*filters))).scalar_one() or 0
    )
    stmt = (
        select(ReviewIssue)
        .where(*filters)
        .order_by(ReviewIssue.created_at.desc(), ReviewIssue.line_number.asc())
        .offset(offset)
        .limit(limit)
    )
    rows = list((await db.execute(stmt)).scalars().all())
    items = [IssueItem.model_validate(row) for row in rows]
    return IssueListResponse(
        items=items,
        total=total,
        open_count=open_count,
        resolved_count=resolved_count,
    )


@router.patch("/{issue_id}", response_model=IssueUpdateResponse)
async def update_issue_status(
    issue_id: UUID,
    payload: IssueUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> IssueUpdateResponse:
    """Mark an issue resolved or reopen it, returning updated open counts."""
    issue = (
        await db.execute(select(ReviewIssue).where(ReviewIssue.id == issue_id))
    ).scalar_one_or_none()
    if issue is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Issue not found")

    if not scope.is_admin_view and issue.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to update this issue",
        )

    issue.status = payload.status
    issue.resolved_at = utcnow() if payload.status == "resolved" else None
    await db.commit()
    await db.refresh(issue)

    scope_filters = [ReviewIssue.status == "open"]
    if scope.owner_filter_id is not None:
        scope_filters.append(ReviewIssue.owner_id == scope.owner_filter_id)
    scope_open_count = int(
        (await db.execute(select(func.count(ReviewIssue.id)).where(*scope_filters))).scalar_one()
        or 0
    )

    review_open_count = int(
        (
            await db.execute(
                select(func.count(ReviewIssue.id)).where(
                    ReviewIssue.review_id == issue.review_id,
                    ReviewIssue.status == "open",
                )
            )
        ).scalar_one()
        or 0
    )

    return IssueUpdateResponse(
        issue=IssueItem.model_validate(issue),
        scope_open_count=scope_open_count,
        review_open_count=review_open_count,
    )


@router.post("/bulk", response_model=IssueBulkUpdateResponse)
async def bulk_update_issue_status(
    payload: IssueBulkUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> IssueBulkUpdateResponse:
    """Resolve or reopen many issues in one request (caller scope enforced)."""
    requested = set(payload.ids)
    stmt = select(ReviewIssue).where(ReviewIssue.id.in_(requested))
    rows = list((await db.execute(stmt)).scalars().all())

    visible: list[ReviewIssue] = []
    missing = 0
    for issue in rows:
        if not scope.is_admin_view and issue.owner_id != scope.user.id:
            missing += 1
            continue
        visible.append(issue)
    missing += len(requested) - len(rows)

    new_status = payload.status
    resolved_at = utcnow() if new_status == "resolved" else None
    updated = 0
    for issue in visible:
        if issue.status != new_status:
            issue.status = new_status
            issue.resolved_at = resolved_at
            updated += 1
    if updated:
        await db.commit()

    scope_open, scope_resolved = await _scope_issue_counts_with_db(db, scope)
    return IssueBulkUpdateResponse(
        updated=updated,
        missing=missing,
        scope_open_count=scope_open,
        scope_resolved_count=scope_resolved,
    )


async def _scope_issue_counts_with_db(
    db: AsyncSession, scope: ViewScope
) -> tuple[int, int]:
    filters_open = [ReviewIssue.status == "open"]
    filters_resolved = [ReviewIssue.status == "resolved"]
    if scope.owner_filter_id is not None:
        filters_open.append(ReviewIssue.owner_id == scope.owner_filter_id)
        filters_resolved.append(ReviewIssue.owner_id == scope.owner_filter_id)
    open_count = int(
        (await db.execute(select(func.count(ReviewIssue.id)).where(*filters_open))).scalar_one()
        or 0
    )
    resolved_count = int(
        (
            await db.execute(select(func.count(ReviewIssue.id)).where(*filters_resolved))
        ).scalar_one()
        or 0
    )
    return open_count, resolved_count


@router.post("/{issue_id}/fix-prompt", response_model=FixPromptResponse)
async def generate_issue_fix_prompt(
    issue_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> FixPromptResponse:
    """Generate structured Markdown fix prompt for an issue (NEVER returns 500 on LLM failure)."""
    issue = (
        await db.execute(select(ReviewIssue).where(ReviewIssue.id == issue_id))
    ).scalar_one_or_none()
    if issue is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Issue not found")

    if not scope.is_admin_view and issue.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this issue",
        )

    review_meta = (
        await db.execute(
            select(Review.title, Review.repo_name).where(Review.id == issue.review_id)
        )
    ).first()
    review_title = review_meta.title if review_meta else None
    repo_name = review_meta.repo_name if review_meta else None

    # Capture fields before any fallback/commit/rollback operations
    actor_user_id = scope.user.id
    issue_title = issue.title
    issue_severity = issue.severity
    issue_category = issue.category
    issue_file_path = issue.file_path
    issue_line_number = issue.line_number
    issue_evidence = issue.evidence_snippet
    issue_description = issue.description
    issue_suggestion = issue.suggestion
    issue_manual = issue.needs_manual_confirmation
    issue_review_id = issue.review_id

    try:
        llm_res = await llm.generate_fix_prompt(
            title=issue_title,
            severity=issue_severity,
            category=issue_category,
            file_path=issue_file_path,
            line_number=issue_line_number,
            evidence_snippet=issue_evidence,
            description=issue_description,
            suggestion=issue_suggestion,
            needs_manual_confirmation=issue_manual,
            review_title=review_title,
            repo_name=repo_name,
            db=db,
            user_id=actor_user_id,
            review_id=issue_review_id,
            issue_id=issue_id,
        )
        prompt_markdown = llm_res.data.prompt_markdown
        verification_steps = list(llm_res.data.verification_steps)
        model_used = llm_res.model
        is_fallback = llm_res.is_fallback
    except Exception as exc:  # pragma: no cover - double defense-in-depth
        logger.warning("Unexpected error in generate_fix_prompt for %s: %s", issue_id, exc)
        fallback_out = generate_fallback_fix_prompt(
            title=issue_title,
            severity=issue_severity,
            category=issue_category,
            file_path=issue_file_path,
            line_number=issue_line_number,
            evidence_snippet=issue_evidence,
            description=issue_description,
            suggestion=issue_suggestion,
            needs_manual_confirmation=issue_manual,
            review_title=review_title,
            repo_name=repo_name,
        )
        prompt_markdown = fallback_out.prompt_markdown
        verification_steps = list(fallback_out.verification_steps)
        model_used = "deterministic-fallback"
        is_fallback = True

    # Best-effort caching via UPDATE statement so post-rollback expired ORM attributes are never touched
    try:
        await db.execute(
            update(ReviewIssue)
            .where(ReviewIssue.id == issue_id)
            .values(
                cached_fix_prompt=prompt_markdown,
                cached_fix_steps=verification_steps,
            )
        )
        await db.commit()
    except Exception:
        logger.warning("Failed to cache fix prompt on issue %s", issue_id, exc_info=True)
        try:
            await db.rollback()
        except Exception:
            pass

    return FixPromptResponse(
        issue_id=issue_id,
        prompt_markdown=prompt_markdown,
        verification_steps=verification_steps,
        model=model_used,
        is_fallback=is_fallback,
        generated_at=utcnow(),
    )


async def _get_issue_or_404(
    db: AsyncSession, issue_id: UUID, scope: ViewScope
) -> ReviewIssue:
    issue = (
        await db.execute(select(ReviewIssue).where(ReviewIssue.id == issue_id))
    ).scalar_one_or_none()
    if issue is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Issue not found")
    if not scope.is_admin_view and issue.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this issue",
        )
    return issue


async def _get_fix_or_404(db: AsyncSession, issue_id: UUID) -> IssueAutoFix:
    fix = (
        await db.execute(select(IssueAutoFix).where(IssueAutoFix.issue_id == issue_id))
    ).scalar_one_or_none()
    if fix is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No auto-fix record yet for this issue",
        )
    return fix


@router.post("/{issue_id}/auto-fix", response_model=IssueAutoFixResponse)
async def generate_issue_auto_fix(
    issue_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> IssueAutoFixResponse:
    """Kick off (or regenerate) an AI auto-fix patch for one issue (background task)."""
    issue = await _get_issue_or_404(db, issue_id, scope)

    fix = (
        await db.execute(select(IssueAutoFix).where(IssueAutoFix.issue_id == issue_id))
    ).scalar_one_or_none()
    if fix is not None and fix.status == "running":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Auto-fix generation is already running for this issue",
        )
    if fix is None:
        fix = IssueAutoFix(issue_id=issue_id, owner_id=issue.owner_id)
        db.add(fix)
    else:
        fix.status = "pending"
        fix.context_mode = "snippet"
        fix.validation = None
        fix.patch_code = None
        fix.explanation = None
        fix.confidence = None
        fix.model_used = ""
        fix.is_fallback = False
        fix.error_message = None
        fix.review_status = "unreviewed"
        fix.review_comment = None
        fix.reviewed_at = None
        fix.applied_at = None
        fix.applied_file_id = None
        fix.completed_at = None

    await db.commit()
    await db.refresh(fix)

    launch_autofix_task(issue_id, session_factory=session_factory_from_db(db))
    return IssueAutoFixResponse(fix=IssueAutoFixItem.model_validate(fix))


@router.get("/{issue_id}/auto-fix", response_model=IssueAutoFixResponse)
async def get_issue_auto_fix(
    issue_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> IssueAutoFixResponse:
    """Poll the current auto-fix patch state for one issue."""
    await _get_issue_or_404(db, issue_id, scope)
    fix = await _get_fix_or_404(db, issue_id)
    return IssueAutoFixResponse(fix=IssueAutoFixItem.model_validate(fix))


from app.services.fix_validation import ValidationInput, validate_patch


@router.post("/{issue_id}/auto-fix/verify")
async def verify_issue_patch(issue_id: UUID, payload: ValidationInput,
                             scope: ViewScope = Depends(resolve_view_scope), db: AsyncSession = Depends(get_db)):
    issue = await _get_issue_or_404(db, issue_id, scope)
    if issue.owner_id != scope.user.id:
        raise HTTPException(403, "仅本人可发起修复验证")
    fix = await _get_fix_or_404(db, issue_id)
    return await validate_patch(db, issue, fix, payload)


@router.post("/{issue_id}/auto-fix/review", response_model=IssueAutoFixReviewResponse)
async def review_issue_auto_fix(
    issue_id: UUID,
    payload: IssueAutoFixReviewRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> IssueAutoFixReviewResponse:
    """Record the human review verdict (approve/reject) for a generated patch.

    Only approved patches may be applied to the AI workspace; a rejected
    verdict must be regenerated. Reviews are repeatable until the patch
    has been applied.
    """
    await _get_issue_or_404(db, issue_id, scope)
    fix = await _get_fix_or_404(db, issue_id)

    if fix.status in ("pending", "running"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Auto-fix generation is still running; wait for completion",
        )
    if fix.status == "failed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Auto-fix generation failed; regenerate before reviewing",
        )
    if fix.applied_at is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Auto-fix patch has already been applied; no further review needed",
        )

    fix.review_status = payload.verdict
    fix.review_comment = payload.comment
    fix.reviewed_at = utcnow()

    await db.commit()
    await db.refresh(fix)
    return IssueAutoFixReviewResponse(fix=IssueAutoFixItem.model_validate(fix))


@router.post("/{issue_id}/auto-fix/apply", response_model=IssueAutoFixApplyResponse)
async def apply_issue_auto_fix(
    issue_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> IssueAutoFixApplyResponse:
    """Write the generated patch into the AI workspace and resolve the issue."""
    issue = await _get_issue_or_404(db, issue_id, scope)
    fix = await _get_fix_or_404(db, issue_id)

    if fix.status == "running":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Auto-fix generation is still running; wait for completion",
        )
    if fix.status == "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Auto-fix has not started yet",
        )
    if fix.status == "failed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Auto-fix generation failed; regenerate before applying",
        )
    if fix.applied_at is not None:
        # Idempotent: report the previous application result.
        filename = (
            await db.execute(
                select(WorkspaceFile.filename).where(WorkspaceFile.id == fix.applied_file_id)
            )
        ).scalar_one_or_none() if fix.applied_file_id is not None else None
        return IssueAutoFixApplyResponse(
            fix=IssueAutoFixItem.model_validate(fix),
            file_id=fix.applied_file_id,
            filename=filename or "(file removed)",
            created=False,
            issue=IssueItem.model_validate(issue),
        )

    if fix.review_status != "approved":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Auto-fix patch needs human review approval before applying",
        )

    if not (fix.patch_code or "").strip():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Auto-fix patch is empty; regenerate before applying",
        )

    file, created = await apply_autofix_patch(db, fix, issue)
    await db.commit()
    await db.refresh(fix)
    await db.refresh(issue)

    return IssueAutoFixApplyResponse(
        fix=IssueAutoFixItem.model_validate(fix),
        file_id=file.id,
        filename=file.filename,
        created=created,
        issue=IssueItem.model_validate(issue),
    )
