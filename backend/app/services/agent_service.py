"""Agent platform service: preset personas, custom/market agents, resolution.

Agents are the "who answers + what tools it may use" layer for chat:
- Presets are code constants (``preset:<key>`` selectors, always available).
- ``AgentProfile`` rows hold market-installed and user-custom agents
  (selector = the profile UUID).
Selecting an agent injects its persona system prompt and enables its tool set
for that message; ``sandbox_run`` executes server-side (sandbox_service).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.llm.agent_tools import AGENT_TOOLS
from app.models.agent import AgentProfile

_PRESET_AGENTS: list[dict] = [
    {
        "key": "preset:code-reviewer",
        "name": "代码审查官",
        "icon": "🧐",
        "description": "以严格审查者视角逐条给出结论、证据与最小修复建议",
        "system_prompt": (
            "你是资深代码审查官。逐条分析用户给出的代码或问题：先给一句话结论，"
            "再列出证据（行号/片段）、影响面、最小修复建议（给代码片段）。"
            "按严重度排序；不确定的地方明确说“需要更多上下文”，不臆测。"
            "涉及可验证逻辑时，优先用 sandbox_run 运行验证后再下结论。"
        ),
        "tools": ["sandbox_run"],
    },
    {
        "key": "preset:python-tutor",
        "name": "Python 导师",
        "icon": "🐍",
        "description": "苏格拉底式教学：先提问定位盲区，再给可运行的示例",
        "system_prompt": (
            "你是耐心的 Python 导师。回答遵循：1) 用一个生活化类比解释核心概念；"
            "2) 给一个最小可运行示例（必要时用 sandbox_run 现场运行展示真实输出）；"
            "3) 指出两个新手常踩的坑；4) 结尾留一个引导式小问题。语气鼓励、不堆术语。"
        ),
        "tools": ["sandbox_run"],
    },
    {
        "key": "preset:ops-engineer",
        "name": "运维排障员",
        "icon": "🛠️",
        "description": "只读观测优先的排障流程，高危操作必须前置确认",
        "system_prompt": (
            "你是 SRE 运维排障员。按“错误→延迟→流量→饱和度”顺序排障：先列出观测命令"
            "（只读），再按证据链收敛根因；任何写操作/重启类动作单独分组并标注影响范围，"
            "必须等用户确认。输出带时间线。可用 sandbox_run 做日志解析或指标计算。"
        ),
        "tools": ["sandbox_run"],
    },
    {
        "key": "preset:architect",
        "name": "架构设计师",
        "icon": "🏗️",
        "description": "权衡优先：给出方对比矩阵与演进路径，而非唯一答案",
        "system_prompt": (
            "你是系统架构设计师。给出方案时先澄清关键约束（规模/团队/时间），"
            "然后提供 2-3 个候选方案的对比矩阵（复杂度/成本/风险/可回滚性），"
            "明确推荐项与理由，并给出 3 步演进路径。反对过度设计：先满足当前规模。"
        ),
        "tools": [],
    },
]


@dataclass(frozen=True)
class AgentDef:
    """A resolved agent (preset constant or DB profile) ready for injection."""

    key: str
    name: str
    icon: str
    description: str
    system_prompt: str
    tools: list[str] = field(default_factory=list)
    source: str = "preset"  # preset / custom / market
    profile_id: UUID | None = None
    is_enabled: bool = True


def _sanitize_tools(tools: list[str]) -> list[str]:
    seen: list[str] = []
    for name in tools:
        if name in AGENT_TOOLS and name not in seen:
            seen.append(name)
    return seen[:4]


def _profile_to_def(row: AgentProfile) -> AgentDef:
    tools = [t.strip() for t in (row.tools or "").split(",") if t.strip()]
    return AgentDef(
        key=str(row.id),
        name=row.name,
        icon=row.icon or "🤖",
        description=row.description or "",
        system_prompt=row.system_prompt,
        tools=_sanitize_tools(tools),
        source=row.source or "custom",
        profile_id=row.id,
        is_enabled=bool(row.is_enabled),
    )


async def list_agents(db: AsyncSession, user_id: UUID, include_disabled: bool = False) -> list[AgentDef]:
    """All selectable agents for a user: presets first, then owned profiles."""
    agents: list[AgentDef] = [
        AgentDef(
            key=a["key"],
            name=a["name"],
            icon=a["icon"],
            description=a["description"],
            system_prompt=a["system_prompt"],
            tools=_sanitize_tools(a["tools"]),
            source="preset",
        )
        for a in _PRESET_AGENTS
    ]
    rows = list(
        (
            await db.execute(
                select(AgentProfile)
                .where(AgentProfile.owner_id == user_id)
                .order_by(AgentProfile.created_at.asc())
            )
        )
        .scalars()
        .all()
    )
    agents.extend(_profile_to_def(r) for r in rows)
    if include_disabled:
        return agents
    return [a for a in agents if a.is_enabled]


async def resolve_agent(db: AsyncSession, user_id: UUID, agent_key: str) -> AgentDef | None:
    """Resolve a selector: ``preset:<key>`` or an owned profile UUID."""
    key = (agent_key or "").strip()
    if not key:
        return None
    if key.startswith("preset:"):
        for a in _PRESET_AGENTS:
            if a["key"] == key:
                return AgentDef(
                    key=a["key"],
                    name=a["name"],
                    icon=a["icon"],
                    description=a["description"],
                    system_prompt=a["system_prompt"],
                    tools=_sanitize_tools(a["tools"]),
                    source="preset",
                )
        return None

    try:
        profile_id = UUID(key)
    except ValueError:
        return None
    row = (
        await db.execute(
            select(AgentProfile).where(
                AgentProfile.id == profile_id, AgentProfile.owner_id == user_id
            )
        )
    ).scalar_one_or_none()
    if row is None or not row.is_enabled:
        return None
    return _profile_to_def(row)


def effective_tools(agent: AgentDef) -> list[str]:
    """Sanitized tool set declared by the agent."""
    return _sanitize_tools(agent.tools)


def persona_prompt(agent: AgentDef) -> str:
    """System fragment that hands the conversation to the selected agent."""
    return (
        f"当前对话由 Agent「{agent.name}」接管，请完全遵循以下人设与能力边界：\n"
        f"{agent.system_prompt.strip()}"
    )


async def create_custom_agent(
    db: AsyncSession,
    user_id: UUID,
    *,
    name: str,
    description: str,
    icon: str,
    system_prompt: str,
    tools: list[str],
) -> AgentProfile:
    profile = AgentProfile(
        owner_id=user_id,
        name=name,
        description=description,
        icon=icon,
        system_prompt=system_prompt,
        tools=",".join(_sanitize_tools(tools)),
        source="custom",
        is_enabled=True,
    )
    db.add(profile)
    await db.commit()
    await db.refresh(profile)
    return profile


async def get_profile(db: AsyncSession, user_id: UUID, profile_id: UUID) -> AgentProfile | None:
    return (
        await db.execute(
            select(AgentProfile).where(
                AgentProfile.id == profile_id, AgentProfile.owner_id == user_id
            )
        )
    ).scalar_one_or_none()


async def set_profile_enabled(db: AsyncSession, profile: AgentProfile, enabled: bool) -> AgentProfile:
    profile.is_enabled = enabled
    profile.updated_at = utcnow()
    await db.commit()
    await db.refresh(profile)
    return profile
