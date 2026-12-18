"""Agent platform endpoints: list presets + profiles, create custom agents."""

from __future__ import annotations

import logging
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.session import get_db
from app.models.agent import AgentProfile
from app.schemas.agent import (
    AgentCreateRequest,
    AgentDeleteResponse,
    AgentItem,
    AgentListResponse,
    AgentProfileItem,
    AgentToggleRequest,
)
from app.services import agent_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/agents", tags=["agents"])


def _owner_id(scope: ViewScope) -> UUID:
    """Agent profiles are strictly per-user (admin view manages own agents)."""
    return scope.user.id


def _to_item(agent: agent_service.AgentDef) -> AgentItem:
    return AgentItem(
        key=agent.key,
        name=agent.name,
        icon=agent.icon,
        description=agent.description,
        system_prompt=agent.system_prompt,
        tools=agent.tools,
        source=agent.source,
        profile_id=agent.profile_id,
        is_enabled=agent.is_enabled,
    )


@router.get("", response_model=AgentListResponse)
async def list_agents(
    include_disabled: bool = False,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> AgentListResponse:
    """List selectable agents: built-in presets plus owned custom/market profiles."""
    agents = await agent_service.list_agents(db, _owner_id(scope), include_disabled=include_disabled)
    items = [_to_item(a) for a in agents]
    return AgentListResponse(items=items, total=len(items))


@router.post("", response_model=AgentProfileItem, status_code=status.HTTP_201_CREATED)
async def create_agent(
    payload: AgentCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> AgentProfileItem:
    """Create a custom agent persona (name, prompt, tool set)."""
    profile = await agent_service.create_custom_agent(
        db,
        _owner_id(scope),
        name=payload.name.strip(),
        description=payload.description.strip(),
        icon=payload.icon.strip() or "🤖",
        system_prompt=payload.system_prompt.strip(),
        tools=payload.tools,
    )
    return AgentProfileItem.model_validate(profile)


@router.patch("/{profile_id}", response_model=AgentProfileItem)
async def toggle_agent(
    profile_id: UUID,
    payload: AgentToggleRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> AgentProfileItem:
    profile = await agent_service.get_profile(db, _owner_id(scope), profile_id)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent 不存在")
    profile = await agent_service.set_profile_enabled(db, profile, payload.is_enabled)
    return AgentProfileItem.model_validate(profile)


@router.delete("/{profile_id}", response_model=AgentDeleteResponse)
async def delete_agent(
    profile_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> AgentDeleteResponse:
    profile = await agent_service.get_profile(db, _owner_id(scope), profile_id)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent 不存在")
    if profile.source == "market":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="市场安装的 Agent 请到插件市场卸载",
        )
    await db.execute(delete(AgentProfile).where(AgentProfile.id == profile_id))
    await db.commit()
    return AgentDeleteResponse(deleted=True, id=profile_id)
