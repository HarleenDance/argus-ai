"""Model arena endpoints: golden eval cases, arena runs, leaderboard."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.session import get_db
from app.services.review_metrics import paired, summarize
from app.services.verification import prepare_options
from app.models.eval import EvalCase, EvalRun
from app.schemas.eval import (
    EVAL_PIPELINES,
    EvalCaseConfirmRequest,
    EvalCaseItem,
    EvalCaseListResponse,
    EvalCaseResultItem,
    EvalLeaderboardEntry,
    EvalLeaderboardResponse,
    EvalPipelineStat,
    EvalRunCreateRequest,
    EvalRunItem,
    EvalRunListResponse,
    EvalStatsResponse,
)
from app.services import eval_service

router = APIRouter(prefix="/eval", tags=["eval"])


def _case_to_item(case: EvalCase) -> EvalCaseItem:
    return EvalCaseItem(
        id=str(case.id),
        pipeline=case.pipeline,
        name=case.name,
        input_text=case.input_text,
        expected_text=case.expected_text,
        quality=case.quality,
        source_type=case.source_type,
        source_id=case.source_id,
        confirmed=case.confirmed,
        created_at=case.created_at.isoformat(),
        updated_at=case.updated_at.isoformat(),
    )


def _run_to_item(run: EvalRun) -> EvalRunItem:
    return EvalRunItem(
        comparison=paired(run.results or []) if run.pipeline == "review" else None,
        review_metrics=summarize(run.results or []) if run.pipeline == "review" else None,
        id=str(run.id),
        pipeline=run.pipeline,
        model_used=run.model_used,
        is_fallback=run.is_fallback,
        total=run.total,
        passed=run.passed,
        pass_rate=round(run.pass_rate * 100, 1),
        status=run.status,
        results=[EvalCaseResultItem(**r) for r in (run.results or [])],
        duration_ms=run.duration_ms,
        created_at=run.created_at.isoformat(),
    )


async def _get_case_or_404(db: AsyncSession, case_id: UUID, scope: ViewScope) -> EvalCase:
    case = (
        await db.execute(select(EvalCase).where(EvalCase.id == case_id))
    ).scalar_one_or_none()
    if case is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Eval case not found")
    if not scope.is_admin_view and case.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this eval case",
        )
    return case


@router.get("/cases", response_model=EvalCaseListResponse)
async def list_eval_cases(
    pipeline: str | None = Query(default=None),
    quality: str | None = Query(default=None),
    confirmed: bool | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> EvalCaseListResponse:
    """List the caller's golden eval cases."""
    cases = await eval_service.list_cases(
        db,
        owner_id=scope.user.id,
        pipeline=pipeline if pipeline in EVAL_PIPELINES else None,
        quality=quality,
        confirmed=confirmed,
        limit=limit,
        offset=offset,
    )
    items = [_case_to_item(c) for c in cases]
    return EvalCaseListResponse(items=items, total=len(items))


@router.patch("/cases/{case_id}/confirm", response_model=EvalCaseItem)
async def confirm_eval_case(
    case_id: UUID,
    payload: EvalCaseConfirmRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> EvalCaseItem:
    """Confirm (or un-confirm) a golden eval case for arena runs."""
    case = await _get_case_or_404(db, case_id, scope)
    if payload.reviewed_output is not None:
        if case.pipeline != "review" or not payload.confirmed or case.owner_id != scope.user.id:
            raise HTTPException(422, "仅可在确认本人审查样本时修订期望结果")
        case.expected_text = payload.reviewed_output.model_dump_json()
    case = await eval_service.confirm_case(db, case, payload.confirmed)
    return _case_to_item(case)


@router.delete("/cases/{case_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_eval_case(
    case_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete an eval case."""
    case = await _get_case_or_404(db, case_id, scope)
    await db.delete(case)
    await db.commit()


@router.post("/runs", response_model=EvalRunItem, status_code=status.HTTP_201_CREATED)
async def create_eval_run(
    payload: EvalRunCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> EvalRunItem:
    """Run the model arena on one pipeline's confirmed golden set."""
    options = None
    if payload.verification:
        if payload.pipeline != "review" or payload.provider or payload.include_unconfirmed:
            raise HTTPException(422, "对照评测仅支持已确认的审查样本和当前主审模型")
        options = await prepare_options(db, scope.user.id, payload.verification)
    try:
        run = await eval_service.run_arena(
            db,
            verification=options,
            owner_id=scope.user.id,
            pipeline=payload.pipeline,
            provider=(
                payload.provider.model_dump() if payload.provider is not None else None
            ),
            include_unconfirmed=payload.include_unconfirmed,
            max_cases=payload.max_cases,
        )
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:  # pragma: no cover - defensive guard
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Arena run failed: {exc}"
        ) from exc
    return _run_to_item(run)


@router.get("/runs", response_model=EvalRunListResponse)
async def list_eval_runs(
    limit: int = Query(default=20, ge=1, le=100),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> EvalRunListResponse:
    """List recent arena runs."""
    runs = await eval_service.list_runs(db, owner_id=scope.user.id, limit=limit)
    items = [_run_to_item(r) for r in runs]
    return EvalRunListResponse(items=items, total=len(items))


@router.get("/leaderboard", response_model=EvalLeaderboardResponse)
async def get_leaderboard(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> EvalLeaderboardResponse:
    """Model leaderboard aggregated from completed arena runs."""
    entries = await eval_service.leaderboard(db, owner_id=scope.user.id)
    return EvalLeaderboardResponse(
        items=[EvalLeaderboardEntry(**e) for e in entries]
    )


@router.get("/stats", response_model=EvalStatsResponse)
async def get_eval_stats(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> EvalStatsResponse:
    """Golden set and arena run statistics for the caller."""
    data = await eval_service.stats(db, owner_id=scope.user.id)
    return EvalStatsResponse(
        cases_total=data["cases_total"],
        cases_confirmed=data["cases_confirmed"],
        runs_total=data["runs_total"],
        by_pipeline=[EvalPipelineStat(**p) for p in data["by_pipeline"]],
    )


@router.get("/export")
async def export_finetune_dataset(
    pipeline: str | None = Query(default=None),
    confirmed_only: bool = Query(default=True),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Download the golden set as an OpenAI fine-tuning JSONL dataset."""
    if pipeline is not None and pipeline not in EVAL_PIPELINES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"pipeline must be one of {EVAL_PIPELINES}",
        )
    content, count = await eval_service.export_finetune_jsonl(
        db,
        owner_id=scope.user.id,
        pipeline=pipeline,
        confirmed_only=confirmed_only,
    )
    filename = f"argus-finetune-{pipeline or 'all'}-{count}samples.jsonl"
    return Response(
        content=content,
        media_type="application/x-ndjson",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
