"""Agent platform endpoints: list presets + profiles, create custom agents."""

from __future__ import annotations

import logging
import re
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.db.session import get_db
from app.llm.client import llm, resolve_provider_by_id
from app.models.agent import AgentProfile
from app.schemas.agent import (
    AgentCreateRequest,
    AgentDeleteResponse,
    AgentGenerateDraftRequest,
    AgentGenerateDraftResponse,
    AgentItem,
    AgentListResponse,
    AgentProfileItem,
    AgentToggleRequest,
)
from app.services import agent_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/agents", tags=["agents"])


class _LLMAgentDraft(BaseModel):
    name: str = Field(default="自定义智能体", max_length=20)
    slug: str = Field(default="custom-agent", max_length=50)
    icon: str = Field(default="🤖", max_length=8)
    description: str = Field(default="", max_length=255)
    when_to_call: str = Field(default="", max_length=400)
    system_prompt: str = Field(default="", max_length=8000)


def _slugify_goal(text: str) -> str:
    lower = text.lower()
    keyword_map = [
        ("sql", "sql-optimizer"),
        ("mysql", "mysql-expert"),
        ("postgres", "postgres-expert"),
        ("java", "java-architect"),
        ("spring", "spring-expert"),
        ("python", "python-specialist"),
        ("fastapi", "fastapi-expert"),
        ("react", "react-ui-expert"),
        ("vue", "vue-frontend-expert"),
        ("前端", "frontend-specialist"),
        ("测试", "qa-test-engineer"),
        ("单测", "unit-test-expert"),
        ("安全", "security-auditor"),
        ("漏洞", "security-auditor"),
        ("运维", "sre-ops-helper"),
        ("docker", "devops-container-expert"),
        ("文档", "tech-doc-writer"),
        ("审查", "code-review-specialist"),
        ("架构", "system-architect"),
        ("性能", "perf-profiler"),
    ]
    for kw, slug in keyword_map:
        if kw in lower:
            return slug
    ascii_tokens = re.findall(r"[a-z0-9]+", lower)
    if ascii_tokens:
        return "-".join(ascii_tokens[:4])[:48] or "custom-agent"
    return "project-specialist"


def _pick_icon_for_goal(text: str) -> str:
    lower = text.lower()
    icon_rules = [
        (("sql", "数据库", "mysql", "postgres"), "🗄️"),
        (("java", "spring", "jvm"), "☕"),
        (("python", "fastapi", "pytest"), "🐍"),
        (("前端", "react", "vue", "css", "ui"), "🎨"),
        (("安全", "漏洞", "渗透", "审计"), "🛡️"),
        (("测试", "qa", "单测", "用例"), "🧪"),
        (("运维", "docker", "k8s", "部署", "日志"), "🛠️"),
        (("架构", "设计", "系统"), "🏗️"),
        (("文档", "手册", "写作"), "📝"),
        (("性能", "优化", "慢查询"), "⚡"),
    ]
    for kws, ico in icon_rules:
        if any(k in lower for k in kws):
            return ico
    return "🤖"


def _fallback_agent_draft(goal: str) -> _LLMAgentDraft:
    cleaned = " ".join(goal.strip().split())
    snippet = cleaned[:18].rstrip("，。、！？,.;:")
    name_rules = [
        (("sql", "慢查询", "数据库"), "SQL 优化专家"),
        (("java", "spring"), "Java 工程专家"),
        (("python", "fastapi"), "Python 实战专家"),
        (("前端", "react", "vue", "ui"), "前端界面专家"),
        (("安全", "审计", "漏洞"), "安全审计专家"),
        (("测试", "用例", "单测"), "自动化测试专家"),
        (("运维", "docker", "k8s"), "云原生运维专家"),
        (("文档", "手册"), "技术文档专家"),
        (("架构", "设计"), "系统架构顾问"),
    ]
    lower = cleaned.lower()
    inferred_name = next((label for kws, label in name_rules if any(k in lower for k in kws)), "")
    if not inferred_name:
        inferred_name = f"{snippet[:12]}专家" if snippet else "项目分析专家"
    slug = _slugify_goal(cleaned)
    icon = _pick_icon_for_goal(cleaned)
    when_to_call = f"当需要处理「{cleaned[:100]}」相关分析、实现或评审任务时调用该智能体。"
    prompt = (
        f"你是「{inferred_name}」，专注于以下核心职责：\n"
        f"{cleaned}\n\n"
        "工作流程与规范：\n"
        "1. 先明确输入上下文、约束条件与边界风险，绝不臆造未核实的事实；\n"
        "2. 给出结构化结论、关键依据以及可直接落地的最小修改方案或代码示例；\n"
        "3. 涉及代码变更或命令执行前，先说明影响面与回滚方案，优先进行验证测试；\n"
        "4. 输出简洁、专业，直接面向工程落地。"
    )
    return _LLMAgentDraft(
        name=inferred_name[:20],
        slug=slug[:50],
        icon=icon,
        description=when_to_call[:220],
        when_to_call=when_to_call[:360],
        system_prompt=prompt,
    )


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
        slug=agent.slug,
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


@router.post("/generate-draft", response_model=AgentGenerateDraftResponse)
async def generate_agent_draft(
    payload: AgentGenerateDraftRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> AgentGenerateDraftResponse:
    """Smart-generate a structured Agent profile draft from a natural-language goal."""
    goal = payload.goal.strip()
    provider_override = None
    if payload.provider_id is not None:
        provider_override = await resolve_provider_by_id(db, _owner_id(scope), payload.provider_id)
        if provider_override is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Selected model provider not found",
            )

    messages = [
        {
            "role": "system",
            "content": (
                "你是 AI IDE 智能体配置生成器。根据用户描述，返回一个严格符合 JSON Schema 的智能体配置："
                "name(简洁中文或英文名，不超过20字)、slug(唯一小写连字符英文标识如 project-analyzer，不超过50字符)、"
                "icon(单个贴切 Emoji)、description(一句话能力摘要)、"
                "when_to_call(其他智能体或用户何时应调用该智能体的清晰场景描述)、"
                "system_prompt(结构化、可直接执行的专业角色人设、工作流程、工具偏好与红线规则，中文优先)。"
            ),
        },
        {"role": "user", "content": f"请为以下目标生成一个专业智能体配置：\n{goal}"},
    ]

    llm_kwargs: dict = {
        "messages": messages,
        "response_model": _LLMAgentDraft,
        "fallback_fn": lambda: _fallback_agent_draft(goal),
        "operation": "chat",
        "db": db,
        "user_id": _owner_id(scope),
        "temperature": 0.25,
        "fallback_on_error": True,
    }
    if provider_override is not None:
        llm_kwargs["provider_override"] = provider_override

    res = await llm.chat_structured(**llm_kwargs)
    draft = res.data
    safe_slug = re.sub(r"[^a-z0-9-]+", "-", (draft.slug or "").lower()).strip("-")[:50] or _slugify_goal(goal)
    return AgentGenerateDraftResponse(
        name=(draft.name or "自定义智能体").strip()[:20],
        slug=safe_slug,
        icon=(draft.icon or "🤖").strip()[:8] or "🤖",
        description=(draft.description or draft.when_to_call or "").strip()[:255],
        when_to_call=(draft.when_to_call or draft.description or "").strip()[:500],
        system_prompt=(draft.system_prompt or _fallback_agent_draft(goal).system_prompt).strip()[:10000],
        model=res.model,
        is_fallback=res.is_fallback,
    )


@router.post("", response_model=AgentProfileItem, status_code=status.HTTP_201_CREATED)
async def create_agent(
    payload: AgentCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> AgentProfileItem:
    """Create a custom agent persona (name, prompt, tool set, optional inter-agent slug)."""
    effective_desc = payload.description.strip() or payload.when_to_call.strip()
    raw_slug = payload.slug.strip().lower()
    safe_slug = re.sub(r"[^a-z0-9_-]+", "-", raw_slug).strip("-")[:64] if raw_slug else ""
    effective_prompt = payload.system_prompt.strip()
    if payload.callable_by_others and payload.when_to_call.strip():
        note = f"\n\n[协同调用时机] {payload.when_to_call.strip()}"
        if "[协同调用时机]" not in effective_prompt and len(effective_prompt) + len(note) <= 10000:
            effective_prompt = effective_prompt + note

    profile = await agent_service.create_custom_agent(
        db,
        _owner_id(scope),
        name=payload.name.strip(),
        description=effective_desc[:255],
        icon=payload.icon.strip() or "🤖",
        system_prompt=effective_prompt,
        tools=payload.tools,
        slug=safe_slug,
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
