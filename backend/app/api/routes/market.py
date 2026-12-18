"""Plugin marketplace routes: catalog browsing, AI search, install lifecycle.

The market is personal (per-user installs) — admin view does not change the
catalog or another user's install state.
"""

from __future__ import annotations

import logging
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.session import get_db
from app.models.market import PluginInstall
from app.schemas.agent import AgentItem
from app.schemas.market import (
    MarketAgentSpec,
    MarketCategoryItem,
    MarketInstallItem,
    MarketInstallListResponse,
    MarketInstallResponse,
    MarketInstallToggleRequest,
    MarketListResponse,
    MarketPluginDetailResponse,
    MarketPluginItem,
    MarketSearchRequest,
    MarketSearchResponse,
    MarketSkillSpec,
    MarketUninstallResponse,
)
from app.schemas.skill import SkillItem
from app.services import market_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/market", tags=["market"])


def _to_item(
    plugin: dict,
    *,
    install: PluginInstall | None = None,
    global_count: int = 0,
) -> MarketPluginItem:
    skills = market_service._plugin_skills(plugin)
    is_agent = market_service.plugin_type(plugin) == "agent"
    agent_id: UUID | None = None
    if is_agent and install is not None:
        ids = market_service._parse_skill_ids(install)
        agent_id = ids[0] if ids else None
    return MarketPluginItem(
        slug=plugin["slug"],
        name=plugin["name"],
        description=plugin["description"],
        category=plugin["category"],
        category_label=market_service.catalog_category_label(plugin["category"]),
        author=plugin["author"],
        version=plugin["version"],
        icon=plugin["icon"],
        tags=list(plugin.get("tags", [])),
        featured=bool(plugin.get("featured")),
        install_count=int(plugin.get("base_installs", 0)) + global_count,
        skill_count=len(skills),
        type=market_service.plugin_type(plugin),
        installed=install is not None,
        enabled=install.is_enabled if install is not None else None,
        installed_version=install.plugin_version if install is not None else None,
        update_available=(install is not None and install.plugin_version != plugin["version"]),
        agent_id=agent_id,
    )


async def _my_installs(db: AsyncSession, user_id: UUID) -> dict[str, PluginInstall]:
    rows = await market_service.list_installs(db, user_id)
    return {row.plugin_slug: row for row in rows}


@router.get("/plugins", response_model=MarketListResponse)
async def list_plugins(
    q: str | None = Query(default=None, max_length=200),
    category: str | None = Query(default=None, max_length=32),
    sort: str = Query(default="popular", max_length=16),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> MarketListResponse:
    """Browse the built-in catalog with install state for the caller."""
    installs = await _my_installs(db, scope.user.id)
    counts = await market_service.global_install_counts(db)

    items = [_to_item(p, install=installs.get(p["slug"]), global_count=counts.get(p["slug"], 0)) for p in market_service.all_plugins()]

    if category:
        items = [i for i in items if i.category == category]
    if q and q.strip():
        needle = q.strip().lower()
        items = [
            i
            for i in items
            if needle in i.name.lower()
            or needle in i.description.lower()
            or needle in i.slug
            or any(needle in t.lower() for t in i.tags)
        ]

    if sort == "name":
        items.sort(key=lambda i: i.name)
    elif sort == "newest":
        items.reverse()
    else:  # popular
        items.sort(key=lambda i: (-i.featured, -i.install_count))

    categories = [
        MarketCategoryItem(**c) for c in market_service.catalog_categories()
    ]
    return MarketListResponse(items=items, total=len(items), categories=categories)


@router.get("/plugins/{slug}", response_model=MarketPluginDetailResponse)
async def get_plugin_detail(
    slug: str,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> MarketPluginDetailResponse:
    """Plugin detail with the full skill prompts / agent persona (DSH-style preview)."""
    plugin = market_service.get_plugin(slug)
    if plugin is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plugin not found")
    install = await market_service.get_install(db, scope.user.id, plugin["slug"])
    counts = await market_service.global_install_counts(db)
    item = _to_item(plugin, install=install, global_count=counts.get(plugin["slug"], 0))
    agent_spec = market_service.agent_spec(plugin)
    return MarketPluginDetailResponse(
        **item.model_dump(),
        skills=[
            MarketSkillSpec(
                name=s["name"],
                description=s["description"],
                category=s["category"],
                prompt=s["prompt"],
            )
            for s in market_service._plugin_skills(plugin)
        ],
        agent=(
            MarketAgentSpec(
                system_prompt=agent_spec["system_prompt"],
                tools=list(agent_spec.get("tools", [])),
            )
            if agent_spec
            else None
        ),
    )


@router.post("/plugins/{slug}/install", response_model=MarketInstallResponse, status_code=status.HTTP_201_CREATED)
async def install_plugin(
    slug: str,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> MarketInstallResponse:
    """Install a plugin: skills land in the skill center / agents join the dropdown."""
    try:
        install, created, replaced, agent_profile = await market_service.install_plugin(
            db, scope.user.id, slug
        )
    except LookupError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plugin not found")
    except market_service.PluginAlreadyInstalled:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="该插件已安装（当前版本），可在「已安装」中启用/停用或卸载",
        )
    plugin = market_service.get_plugin(slug)
    counts = await market_service.global_install_counts(db)
    item = _to_item(plugin, install=install, global_count=counts.get(install.plugin_slug, 0))
    is_agent = market_service.plugin_type(plugin) == "agent"
    agent_id = agent_profile.id if agent_profile is not None else item.agent_id
    return MarketInstallResponse(
        install=MarketInstallItem(
            id=install.id,
            plugin_slug=install.plugin_slug,
            plugin_name=install.plugin_name,
            plugin_version=install.plugin_version,
            is_enabled=install.is_enabled,
            skill_count=len(created) if not is_agent else (1 if agent_profile else 0),
            update_available=item.update_available,
            type=item.type,
            agent_id=agent_id,
            created_at=install.created_at,
            updated_at=install.updated_at,
        ),
        created_skills=[SkillItem.model_validate(s) for s in created],
        created_agent=(
            AgentItem(
                key=str(agent_profile.id),
                name=agent_profile.name,
                icon=agent_profile.icon,
                description=agent_profile.description,
                system_prompt=agent_profile.system_prompt,
                tools=[t.strip() for t in (agent_profile.tools or "").split(",") if t.strip()],
                source="market",
                profile_id=agent_profile.id,
                is_enabled=True,
            )
            if agent_profile is not None
            else None
        ),
        replaced=replaced,
    )


@router.get("/installs", response_model=MarketInstallListResponse)
async def list_my_installs(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> MarketInstallListResponse:
    rows = await market_service.list_installs(db, scope.user.id)
    items = []
    for install in rows:
        resource_ids = market_service._parse_skill_ids(install)
        plugin = market_service.get_plugin(install.plugin_slug)
        is_agent = plugin is not None and market_service.plugin_type(plugin) == "agent"
        items.append(
            MarketInstallItem(
                id=install.id,
                plugin_slug=install.plugin_slug,
                plugin_name=install.plugin_name,
                plugin_version=install.plugin_version,
                is_enabled=install.is_enabled,
                skill_count=len(resource_ids),
                update_available=(plugin is not None and plugin["version"] != install.plugin_version),
                type=market_service.plugin_type(plugin) if plugin is not None else "skill",
                agent_id=resource_ids[0] if (is_agent and resource_ids) else None,
                created_at=install.created_at,
                updated_at=install.updated_at,
            )
        )
    return MarketInstallListResponse(items=items, total=len(items))


async def _get_install_or_404(
    db: AsyncSession, install_id: UUID, scope: ViewScope
) -> PluginInstall:
    install = (
        await db.execute(select(PluginInstall).where(PluginInstall.id == install_id))
    ).scalar_one_or_none()
    if install is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Install not found")
    if install.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this install",
        )
    return install


@router.patch("/installs/{install_id}", response_model=MarketInstallItem)
async def toggle_install(
    install_id: UUID,
    payload: MarketInstallToggleRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> MarketInstallItem:
    install = await _get_install_or_404(db, install_id, scope)
    install = await market_service.set_install_enabled(db, install, payload.is_enabled)
    plugin = market_service.get_plugin(install.plugin_slug)
    resource_ids = market_service._parse_skill_ids(install)
    is_agent = plugin is not None and market_service.plugin_type(plugin) == "agent"
    return MarketInstallItem(
        id=install.id,
        plugin_slug=install.plugin_slug,
        plugin_name=install.plugin_name,
        plugin_version=install.plugin_version,
        is_enabled=install.is_enabled,
        skill_count=len(resource_ids),
        update_available=(plugin is not None and plugin["version"] != install.plugin_version),
        type=market_service.plugin_type(plugin) if plugin is not None else "skill",
        agent_id=resource_ids[0] if (is_agent and resource_ids) else None,
        created_at=install.created_at,
        updated_at=install.updated_at,
    )


@router.delete("/installs/{install_id}", response_model=MarketUninstallResponse)
async def uninstall_plugin(
    install_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> MarketUninstallResponse:
    install = await _get_install_or_404(db, install_id, scope)
    removed = await market_service.uninstall_plugin(db, install)
    return MarketUninstallResponse(deleted=True, id=install_id, removed_skills=removed)


@router.post("/search", response_model=MarketSearchResponse)
async def search_plugins(
    payload: MarketSearchRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> MarketSearchResponse:
    """AI search: the caller's LLM ranks the catalog; falls back to keywords."""
    slugs, used_ai = await market_service.ai_search(db, scope.user.id, payload.query)
    installs = await _my_installs(db, scope.user.id)
    counts = await market_service.global_install_counts(db)
    items = []
    for slug in slugs:
        plugin = market_service.get_plugin(slug)
        if plugin is not None:
            items.append(
                _to_item(plugin, install=installs.get(slug), global_count=counts.get(slug, 0))
            )
    message = (
        "由你的模型从目录中挑选（消耗少量 token）" if used_ai else "未配置模型 Provider，已使用关键词匹配"
    )
    return MarketSearchResponse(items=items, used_ai=used_ai, message=message)
