"""Prompt self-evolution endpoints: failure aggregation, suggestions, adoption."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.session import get_db
from app.models.prompt_insight import PromptInsight
from app.schemas.prompt_insight import (
    PromptInsightAdoptResponse,
    PromptInsightGenerateRequest,
    PromptInsightItem,
    PromptInsightListResponse,
)
from app.services import prompt_evolution_service

router = APIRouter(prefix="/insights", tags=["insights"])


def _insight_to_item(insight: PromptInsight) -> PromptInsightItem:
    return PromptInsightItem(
        id=insight.id,
        status=insight.status,
        suggestion_text=insight.suggestion_text,
        model_used=insight.model_used,
        is_fallback=insight.is_fallback,
        failure_digest=insight.failure_digest,
        adopted_knowledge_id=insight.adopted_knowledge_id,
        created_at=insight.created_at,
    )


@router.post("/generate", response_model=PromptInsightItem, status_code=status.HTTP_201_CREATED)
async def generate_prompt_insight(
    payload: PromptInsightGenerateRequest | None = None,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> PromptInsightItem:
    """Aggregate recent LLM failures and generate one improvement suggestion."""
    days = payload.days if payload is not None else 14
    try:
        insight = await prompt_evolution_service.generate_insight(
            db,
            owner_id=scope.owner_filter_id,
            days=days,
        )
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 - surface LLM infra errors as 502
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=f"生成建议失败：{exc}"
        ) from exc
    return _insight_to_item(insight)


@router.get("", response_model=PromptInsightListResponse)
async def list_prompt_insights(
    status_filter: str | None = Query(default=None, alias="status"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> PromptInsightListResponse:
    rows, total = await prompt_evolution_service.list_insights(
        db,
        owner_id=scope.owner_filter_id,
        status=status_filter,
        limit=limit,
        offset=offset,
    )
    return PromptInsightListResponse(items=[_insight_to_item(r) for r in rows], total=total)


@router.post("/{insight_id}/adopt", response_model=PromptInsightAdoptResponse)
async def adopt_prompt_insight(
    insight_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> PromptInsightAdoptResponse:
    try:
        insight, knowledge = await prompt_evolution_service.adopt_insight(
            db,
            owner_id=scope.owner_filter_id,
            insight_id=insight_id,
        )
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return PromptInsightAdoptResponse(
        insight=_insight_to_item(insight),
        knowledge_id=knowledge.id,
        knowledge_title=knowledge.title,
    )


@router.post("/{insight_id}/dismiss", response_model=PromptInsightItem)
async def dismiss_prompt_insight(
    insight_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> PromptInsightItem:
    try:
        insight = await prompt_evolution_service.dismiss_insight(
            db,
            owner_id=scope.owner_filter_id,
            insight_id=insight_id,
        )
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return _insight_to_item(insight)


@router.delete("/{insight_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_prompt_insight(
    insight_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> None:
    try:
        await prompt_evolution_service.delete_insight(
            db,
            owner_id=scope.owner_filter_id,
            insight_id=insight_id,
        )
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
