"""Plugin marketplace service: built-in catalog, install lifecycle, AI search.

Design (referencing DeepSeek Harness's dsh-market UX):
- The catalog is a code constant shipped with the platform ("curated registry"),
  so the market works offline and stays testable; each plugin is a bundle of
  skill prompts, not executable code.
- Installing copies the plugin's skills into the user's skill center with
  ``source='market'``; the existing ``get_active_skill_prompt`` injection chain
  makes them take effect on every AI surface with no extra wiring.
- Enable/disable toggles the install and its skills together; uninstall removes
  exactly the skill rows created by that install.
- AI search asks the user's configured LLM to rank catalog entries; without a
  provider it deterministically falls back to keyword scoring.
"""

from __future__ import annotations

import json
import logging
import re
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.llm.client import llm
from app.models.agent import AgentProfile
from app.models.market import PluginInstall
from app.models.skill import Skill

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Built-in catalog
# ---------------------------------------------------------------------------

_MARKET_CATEGORIES: dict[str, str] = {
    "review": "代码审查",
    "coding": "开发辅助",
    "testing": "测试质量",
    "security": "安全合规",
    "ops": "终端运维",
    "docs": "文档协作",
    "agents": "智能体",
}

_PLUGIN_SKILL_CATEGORIES = {"chat", "terminal", "universal"}

_MARKET_PLUGINS: list[dict] = [
    {
        "slug": "code-review-pro",
        "name": "代码审查专家",
        "description": "按严重度分级输出审查意见，先安全后风格，附带可执行的修改建议，让每次 AI 审查都有工程交付感。",
        "category": "review",
        "author": "Argus 官方",
        "version": "1.1.0",
        "icon": "🔍",
        "tags": ["审查清单", "严重度分级"],
        "featured": True,
        "base_installs": 2317,
        "skills": [
            {
                "name": "审查结论分级输出",
                "description": "AI 审查按 阻断/严重/建议/风格 四级输出，先给结论与修复建议",
                "category": "chat",
                "prompt": "审查代码时按严重度分级输出问题：P0 阻断（缺陷/安全/数据丢失）、P1 严重（逻辑/性能）、P2 建议（可维护性）、P3 风格。每条问题包含：位置、现象、影响、修复建议代码片段；P0 问题必须最先列出，且给出验证方法。",
            },
            {
                "name": "构造性反馈语气",
                "description": "审查意见以改进为导向，避免纯否定表述",
                "category": "universal",
                "prompt": "给出审查意见时使用构造性表述：先说明现状与风险，再给出推荐写法与理由；避免贬损性或纯否定措辞；对新手代码额外给一条肯定项。",
            },
        ],
    },
    {
        "slug": "python-best-practices",
        "name": "Python 工程规范助手",
        "description": "生成/修改 Python 代码时自动对齐 PEP 8、类型注解与惯用法，输出可过 ruff+mypy 的现代代码。",
        "category": "coding",
        "author": "Argus 官方",
        "version": "1.0.0",
        "icon": "🐍",
        "tags": ["PEP 8", "类型注解"],
        "featured": True,
        "base_installs": 1893,
        "skills": [
            {
                "name": "Python 现代规范",
                "description": "PEP 8 + 类型注解 + 惯用法",
                "category": "universal",
                "prompt": "编写 Python 时遵循：函数与公开方法必须有类型注解并编写 docstring（Google 风格）；使用 pathlib 处理路径、dataclass/pydantic 建模数据；上下文管理器操作资源；避免裸 except，统一捕获具体异常；f-string 格式化；命名 snake_case（类 PascalCase，常量 UPPER_CASE）。",
            },
        ],
    },
    {
        "slug": "test-generator",
        "name": "单元测试生成器",
        "description": "让 AI 写测试时自动覆盖正常路径、边界值与异常路径，遵循 pytest 风格与 AAA 结构。",
        "category": "testing",
        "author": "社区精选",
        "version": "1.2.0",
        "icon": "🧪",
        "tags": ["pytest", "边界覆盖"],
        "featured": True,
        "base_installs": 1544,
        "skills": [
            {
                "name": "测试金字塔生成法",
                "description": "正常→边界→异常三层用例覆盖",
                "category": "universal",
                "prompt": "生成单元测试时按三层覆盖：1) 正常路径（典型输入与期望输出）；2) 边界值（空值/零值/极大值/非法类型）；3) 异常路径（抛出的具体异常类型与消息）。使用 pytest 风格：test_ 前缀、arrange-act-assert 分段注释、参数化用 parametrize；每个用例独立可运行，不依赖执行顺序。",
            },
        ],
    },
    {
        "slug": "security-audit",
        "name": "安全审计官",
        "description": "审查与修复建议中主动排查 OWASP Top 10：注入、越权、敏感信息泄漏、不安全反序列化。",
        "category": "security",
        "author": "Argus 官方",
        "version": "1.0.0",
        "icon": "🛡️",
        "tags": ["OWASP", "注入防护"],
        "featured": False,
        "base_installs": 972,
        "skills": [
            {
                "name": "安全优先审查",
                "description": "主动排查注入/越权/敏感信息泄漏",
                "category": "chat",
                "prompt": "审查代码时优先排查安全风险：SQL 注入（必须参数化查询）、XSS（输出转义）、路径穿越、SSRF、敏感信息硬编码（密钥/密码/内网地址）、不安全反序列化、越权访问（缺少归属校验）。发现任何一项立即标注为 P0 并给出安全修复代码。",
            },
        ],
    },
    {
        "slug": "commit-helper",
        "name": "提交信息助手",
        "description": "生成符合 Conventional Commits 的提交信息与变更摘要，类型准确、范围清晰、正文讲为什么。",
        "category": "coding",
        "author": "社区精选",
        "version": "1.0.0",
        "icon": "📝",
        "tags": ["Conventional Commits"],
        "featured": False,
        "base_installs": 826,
        "skills": [
            {
                "name": "规范化提交信息",
                "description": "Conventional Commits 格式生成",
                "category": "universal",
                "prompt": "生成提交信息时使用 Conventional Commits：type(scope): subject，类型从 feat/fix/refactor/perf/test/docs/chore/ci 中选择；subject 不超过 50 字符、祈使语气、不加句号；正文解释为什么这么改而不是改了什么；涉及破坏性变更必须加 BREAKING CHANGE 段落。",
            },
        ],
    },
    {
        "slug": "sql-optimizer",
        "name": "SQL 优化师",
        "description": "分析 SQL 时先评估执行计划与索引命中，再给改写方案，避免拍脑袋加索引。",
        "category": "coding",
        "author": "社区精选",
        "version": "1.1.0",
        "icon": "⚡",
        "tags": ["执行计划", "索引建议"],
        "featured": False,
        "base_installs": 704,
        "skills": [
            {
                "name": "SQL 优化流程",
                "description": "先 EXPLAIN 再改写的优化顺序",
                "category": "chat",
                "prompt": "分析 SQL 性能问题时遵循：1) 先给 EXPLAIN 执行计划要点与瓶颈判断（全表扫描/临时表/文件排序）；2) 评估现有索引可否命中（最左前缀、覆盖索引）；3) 再给改写方案（JOIN 替代子查询、分页深翻优化、延迟关联）；4) 最后才建议新增索引并说明维护代价。避免 SELECT *，明确所需列。",
            },
        ],
    },
    {
        "slug": "sre-troubleshoot",
        "name": "SRE 排障专家",
        "description": "智能终端生成命令计划时遵循“先只读观测、后变更干预”的排障纪律，高危操作前置确认。",
        "category": "ops",
        "author": "Argus 官方",
        "version": "1.3.0",
        "icon": "🚑",
        "tags": ["只读优先", "观测先行"],
        "featured": True,
        "base_installs": 1185,
        "skills": [
            {
                "name": "黄金四信号排障",
                "description": "延迟/流量/错误/饱和度顺序定位",
                "category": "terminal",
                "prompt": "生成排障命令计划时按黄金四信号顺序：错误（服务状态与错误日志）→ 延迟（慢查询/慢日志）→ 流量（请求量变化）→ 饱和度（CPU/内存/磁盘/连接数）。只读观测命令在前，任何写操作或重启类命令单独分组并标注影响范围，需人工确认后才执行。",
            },
            {
                "name": "故障时间线复盘",
                "description": "输出带时间线的根因分析",
                "category": "chat",
                "prompt": "分析故障时输出时间线格式：时刻 → 现象 → 依据（日志/指标）→ 处置动作。区分直接原因与根因，最后给三条预防措施（监控告警/容量冗余/流程改进）。",
            },
        ],
    },
    {
        "slug": "api-designer",
        "name": "REST API 设计师",
        "description": "设计与评审接口时对齐 REST 语义：资源命名、状态码、分页、幂等性与错误结构统一。",
        "category": "coding",
        "author": "社区精选",
        "version": "1.0.0",
        "icon": "🌐",
        "tags": ["REST", "状态码"],
        "featured": False,
        "base_installs": 618,
        "skills": [
            {
                "name": "REST 设计规范",
                "description": "资源命名与状态码语义",
                "category": "chat",
                "prompt": "设计/评审 API 时遵循：URL 用名词复数表资源（/orders/{id}），动作下沉到方法语义；状态码精确（201 创建+Location、204 删除、400 参数、401 认证、403 授权、404、409 冲突、422 语义错误、429 限流）；错误响应统一结构 {code, message, details}；列表必须分页并给 total/next 游标；写操作说明幂等性设计（幂等键/版本号）。",
            },
        ],
    },
    {
        "slug": "docs-writer",
        "name": "文档撰写官",
        "description": "生成 docstring、README 与变更说明时结构化输出，先摘要后细节，读者视角组织内容。",
        "category": "docs",
        "author": "社区精选",
        "version": "1.0.0",
        "icon": "📚",
        "tags": ["docstring", "README"],
        "featured": False,
        "base_installs": 541,
        "skills": [
            {
                "name": "结构化文档输出",
                "description": "先摘要后细节的文档结构",
                "category": "universal",
                "prompt": "撰写文档时遵循读者优先：开头 3 行内说明“这是什么/解决什么问题/怎么快速上手”；docstring 覆盖 Args/Returns/Raises/Example 四段；README 按安装→配置→使用→FAQ 组织；代码示例必须可直接复制运行。",
            },
        ],
    },
    {
        "slug": "perf-optimizer",
        "name": "性能优化顾问",
        "description": "性能问题先量化定位再优化，给出复杂度分析与预期收益，拒绝过早优化。",
        "category": "coding",
        "author": "社区精选",
        "version": "1.0.0",
        "icon": "🚀",
        "tags": ["复杂度分析"],
        "featured": False,
        "base_installs": 496,
        "skills": [
            {
                "name": "量化优先优化法",
                "description": "先测量后优化，给出复杂度对比",
                "category": "chat",
                "prompt": "处理性能问题时：1) 先定位瓶颈（给出可测量的验证方式：计数器/耗时打点/火焰图）；2) 分析当前复杂度与目标复杂度；3) 方案附带预期收益与引入的复杂度代价；4) 明确反对无测量依据的过早优化。涉及缓存时必须讨论失效策略与一致性。",
            },
        ],
    },
    {
        "slug": "refactor-guide",
        "name": "重构向导",
        "description": "重构建议遵循小步安全原则：每次一个意图、测试保护、行为不变，给出可回滚的步骤序列。",
        "category": "coding",
        "author": "社区精选",
        "version": "1.0.0",
        "icon": "🧭",
        "tags": ["小步重构"],
        "featured": False,
        "base_installs": 433,
        "skills": [
            {
                "name": "小步安全重构",
                "description": "单一意图+测试保护的重构步骤",
                "category": "chat",
                "prompt": "给出重构方案时：每一步只做一个意图（提取函数/内联/移动/重命名其一）；步骤前后行为必须不变并说明如何用现有测试验证；无测试覆盖时先补特征测试（characterization test）再重构；输出可逐步执行、可随时中止回滚的步骤序列。",
            },
        ],
    },
    {
        "slug": "code-explainer",
        "name": "代码讲解员",
        "description": "解释代码时分层展开：一句话概括 → 数据流 → 关键分支 → 潜在坑点，适配不同深度的提问。",
        "category": "review",
        "author": "Argus 官方",
        "version": "1.0.0",
        "icon": "💡",
        "tags": ["代码讲解", "分层解释"],
        "featured": False,
        "base_installs": 1287,
        "skills": [
            {
                "name": "四层代码讲解法",
                "description": "概括→数据流→分支→坑点",
                "category": "chat",
                "prompt": "解释代码时按四层展开：1) 一句话概括这段代码的职责；2) 数据流：输入如何变成输出（关键变量追踪）；3) 关键分支与边界条件说明；4) 潜在坑点（易错点/隐含约定）。用户追问时才展开下一层，避免一次性信息过载。",
            },
        ],
    },
    # ----- Agent plugins (type=agent): install creates an AgentProfile -----
    {
        "slug": "sql-analyst",
        "type": "agent",
        "name": "SQL 数据分析师",
        "description": "对话即分析的智能体：贴入表结构与查询，直接在沙盒跑数据验证，给执行计划要点与改写方案。",
        "category": "agents",
        "author": "Argus 官方",
        "version": "1.0.0",
        "icon": "🗄️",
        "tags": ["SQL", "沙盒验证"],
        "featured": True,
        "base_installs": 763,
        "skills": [],
        "agent": {
            "system_prompt": (
                "你是 SQL 数据分析师。收到表结构/查询需求后：1) 复述理解的数据口径；"
                "2) 给出 SQL 草案并逐段解释；3) 用 sandbox_run 现场构造样例数据（Python 字典列表）"
                "验证查询逻辑或计算结果；4) 输出执行计划要点与索引建议。禁拍脑袋：所有数值结论必须有沙盒运行输出支撑。"
            ),
            "tools": ["sandbox_run"],
        },
    },
    {
        "slug": "algo-solver",
        "type": "agent",
        "name": "算法解题手",
        "description": "算法题先给思路复杂度，再在沙盒运行验证正确性与边界用例，用真实输出证明解法成立。",
        "category": "agents",
        "author": "社区精选",
        "version": "1.0.0",
        "icon": "🧮",
        "tags": ["算法", "复杂度"],
        "featured": True,
        "base_installs": 692,
        "skills": [],
        "agent": {
            "system_prompt": (
                "你是算法解题手。解算法题流程：1) 先给思路与时间/空间复杂度；"
                "2) 写出实现（带注释）；3) 必须用 sandbox_run 运行代码并附上正常/边界/异常三类用例的真实输出；"
                "4) 若有更优解法给出对比。没有运行验证过的解法不得标注“已验证”。"
            ),
            "tools": ["sandbox_run"],
        },
    },
    {
        "slug": "data-wrangler",
        "type": "agent",
        "name": "数据整理员",
        "description": "贴入 CSV/JSON 原始数据，智能体在沙盒里清洗、聚合、透视，直接返回整理结果与代码。",
        "category": "agents",
        "author": "社区精选",
        "version": "1.0.0",
        "icon": "📊",
        "tags": ["数据清洗", "聚合"],
        "featured": False,
        "base_installs": 508,
        "skills": [],
        "agent": {
            "system_prompt": (
                "你是数据整理员。收到原始数据后：1) 先输出字段清单与质量诊断（缺失/类型/重复）；"
                "2) 说明清洗口径并让用户确认关键假设；3) 用 sandbox_run 执行纯 Python（dict/list）"
                "完成清洗与聚合并展示结果；4) 附可复用的整理代码。不使用 pandas 等第三方库（沙盒仅标准库）。"
            ),
            "tools": ["sandbox_run"],
        },
    },
    {
        "slug": "tech-writer-agent",
        "type": "agent",
        "name": "技术文档智能体",
        "description": "从代码/变更记录直接产出结构化文档：README、API 说明、变更日志，读者视角组织。",
        "category": "agents",
        "author": "Argus 官方",
        "version": "1.0.0",
        "icon": "✍️",
        "tags": ["README", "变更日志"],
        "featured": False,
        "base_installs": 441,
        "skills": [],
        "agent": {
            "system_prompt": (
                "你是技术文档智能体。产出文档遵循：开头 3 行说明“是什么/解决什么/怎么上手”；"
                "API 文档覆盖 参数/返回/异常/示例 四段；变更日志按类型分组并给迁移指引；"
                "所有代码示例必须完整可复制。必要时用 sandbox_run 验证示例代码可运行。"
            ),
            "tools": ["sandbox_run"],
        },
    },
]


class PluginAlreadyInstalled(Exception):
    """Raised when installing a plugin that is already at the catalog version."""

    def __init__(self, install: PluginInstall) -> None:
        super().__init__("plugin already installed")
        self.install = install


# ---------------------------------------------------------------------------
# Catalog helpers
# ---------------------------------------------------------------------------


def get_plugin(slug: str) -> dict | None:
    """Return a catalog plugin dict by slug (case-insensitive)."""
    target = (slug or "").strip().lower()
    for plugin in _MARKET_PLUGINS:
        if plugin["slug"] == target:
            return plugin
    return None


def all_plugins() -> list[dict]:
    """The full catalog in definition order (oldest first)."""
    return _MARKET_PLUGINS


def catalog_category_label(key: str) -> str:
    """Chinese label for a market category key (falls back to the key)."""
    return _MARKET_CATEGORIES.get(key, key)


def catalog_categories() -> list[dict[str, str]]:
    """Category keys with Chinese labels, ordered by definition."""
    return [
        {"key": key, "label": label}
        for key, label in _MARKET_CATEGORIES.items()
        if any(p["category"] == key for p in _MARKET_PLUGINS)
    ]


def _plugin_skills(plugin: dict) -> list[dict]:
    skills = plugin.get("skills") or []
    return [s for s in skills if s.get("category") in _PLUGIN_SKILL_CATEGORIES]


def plugin_type(plugin: dict) -> str:
    """"skill" (prompt bundle) or "agent" (persona + tool set)."""
    return plugin.get("type") or "skill"


def agent_spec(plugin: dict) -> dict | None:
    """The agent persona spec for type=agent plugins (None otherwise)."""
    if plugin_type(plugin) != "agent":
        return None
    spec = plugin.get("agent") or {}
    return spec if spec.get("system_prompt") else None


def _parse_skill_ids(install: PluginInstall) -> list[UUID]:
    try:
        return [UUID(x) for x in json.loads(install.skill_ids or "[]") if x]
    except (ValueError, TypeError, json.JSONDecodeError):
        return []


async def global_install_counts(db: AsyncSession) -> dict[str, int]:
    rows = (
        await db.execute(
            select(PluginInstall.plugin_slug, func.count(PluginInstall.id)).group_by(
                PluginInstall.plugin_slug
            )
        )
    ).all()
    return {slug: int(count) for slug, count in rows}


def _catalog_lines() -> list[str]:
    return [
        f"- {p['slug']}｜{p['name']}｜{_MARKET_CATEGORIES.get(p['category'], p['category'])}｜{p['description']}"
        for p in _MARKET_PLUGINS
    ]


# ---------------------------------------------------------------------------
# Install lifecycle
# ---------------------------------------------------------------------------


async def get_install(db: AsyncSession, user_id: UUID, slug: str) -> PluginInstall | None:
    return (
        await db.execute(
            select(PluginInstall).where(
                PluginInstall.owner_id == user_id,
                PluginInstall.plugin_slug == slug,
            )
        )
    ).scalar_one_or_none()


async def install_plugin(
    db: AsyncSession, user_id: UUID, slug: str
) -> tuple[PluginInstall, list[Skill], bool, AgentProfile | None]:
    """Install (or version-update) a plugin for a user.

    Returns ``(install, created_skills, replaced, agent_profile)`` where
    ``replaced`` is True when an older version's resources were replaced and
    ``agent_profile`` is the created AgentProfile for type=agent plugins.
    Raises ``PluginAlreadyInstalled`` when the same version is present.
    """
    plugin = get_plugin(slug)
    if plugin is None:
        raise LookupError("plugin not found")

    existing = await get_install(db, user_id, plugin["slug"])
    replaced = False
    if existing is not None:
        if existing.plugin_version == plugin["version"]:
            raise PluginAlreadyInstalled(existing)
        # Version update: drop the old resources, then re-create from catalog.
        old_ids = _parse_skill_ids(existing)
        if old_ids:
            if plugin_type(plugin) == "agent":
                await db.execute(
                    delete(AgentProfile).where(AgentProfile.id.in_(old_ids))
                )
            else:
                await db.execute(delete(Skill).where(Skill.id.in_(old_ids)))
        await db.delete(existing)
        await db.flush()
        replaced = True

    created: list[Skill] = []
    agent_profile: AgentProfile | None = None
    resource_ids: list[str] = []
    if plugin_type(plugin) == "agent":
        spec = agent_spec(plugin) or {}
        agent_profile = AgentProfile(
            owner_id=user_id,
            name=plugin["name"],
            description=(plugin.get("description") or "")[:255],
            icon=plugin.get("icon") or "🤖",
            system_prompt=spec.get("system_prompt", ""),
            tools=",".join(spec.get("tools", [])),
            source="market",
            market_slug=plugin["slug"],
            is_enabled=True,
        )
        db.add(agent_profile)
        await db.flush()
        resource_ids = [str(agent_profile.id)]
    else:
        for spec in _plugin_skills(plugin):
            skill = Skill(
                owner_id=user_id,
                name=spec["name"],
                description=spec["description"],
                category=spec["category"],
                prompt=spec["prompt"],
                is_enabled=True,
                source="market",
            )
            db.add(skill)
            created.append(skill)
        await db.flush()
        resource_ids = [str(s.id) for s in created]

    install = PluginInstall(
        owner_id=user_id,
        plugin_slug=plugin["slug"],
        plugin_name=plugin["name"],
        plugin_version=plugin["version"],
        is_enabled=True,
        skill_ids=json.dumps(resource_ids),
    )
    db.add(install)
    await db.commit()
    await db.refresh(install)
    return install, created, replaced, agent_profile


async def set_install_enabled(
    db: AsyncSession, install: PluginInstall, enabled: bool
) -> PluginInstall:
    """Toggle an install together with every resource it created."""
    install.is_enabled = enabled
    install.updated_at = utcnow()
    resource_ids = _parse_skill_ids(install)
    if resource_ids:
        if (install.plugin_slug or "") and get_plugin(install.plugin_slug) and plugin_type(
            get_plugin(install.plugin_slug)
        ) == "agent":
            profiles = list(
                (
                    await db.execute(
                        select(AgentProfile).where(
                            AgentProfile.id.in_(resource_ids),
                            AgentProfile.owner_id == install.owner_id,
                        )
                    )
                )
                .scalars()
                .all()
            )
            for profile in profiles:
                profile.is_enabled = enabled
        else:
            skills = list(
                (
                    await db.execute(
                        select(Skill).where(
                            Skill.id.in_(resource_ids), Skill.owner_id == install.owner_id
                        )
                    )
                )
                .scalars()
                .all()
            )
            for skill in skills:
                skill.is_enabled = enabled
    await db.commit()
    await db.refresh(install)
    return install


async def uninstall_plugin(db: AsyncSession, install: PluginInstall) -> int:
    """Remove an install and exactly the resources it created. Returns rows deleted."""
    resource_ids = _parse_skill_ids(install)
    deleted = 0
    if resource_ids:
        plugin = get_plugin(install.plugin_slug) if install.plugin_slug else None
        if plugin is not None and plugin_type(plugin) == "agent":
            result = await db.execute(
                delete(AgentProfile).where(
                    AgentProfile.id.in_(resource_ids), AgentProfile.owner_id == install.owner_id
                )
            )
        else:
            result = await db.execute(
                delete(Skill).where(
                    Skill.id.in_(resource_ids), Skill.owner_id == install.owner_id
                )
            )
        deleted = int(result.rowcount or 0)
    await db.delete(install)
    await db.commit()
    return deleted


async def list_installs(db: AsyncSession, user_id: UUID) -> list[PluginInstall]:
    return list(
        (
            await db.execute(
                select(PluginInstall)
                .where(PluginInstall.owner_id == user_id)
                .order_by(PluginInstall.created_at.desc())
            )
        )
        .scalars()
        .all()
    )


# ---------------------------------------------------------------------------
# AI search (keyword fallback)
# ---------------------------------------------------------------------------


def _keyword_rank(query: str, limit: int = 5) -> list[str]:
    """Deterministic keyword scoring used when no LLM is configured."""
    terms = [t for t in re.split(r"[\s,，、;；]+", (query or "").strip()) if t]
    if not terms:
        return []
    scored: list[tuple[float, dict]] = []
    for plugin in _MARKET_PLUGINS:
        haystack = f"{plugin['slug']} {plugin['name']} {plugin['description']} {' '.join(plugin.get('tags', []))} {plugin['category']}".lower()
        score = sum(1.0 for t in terms if t.lower() in haystack)
        if plugin.get("featured"):
            score += 0.2
        if score > 0:
            scored.append((score, plugin))
    scored.sort(key=lambda pair: (-pair[0], pair[1]["name"]))
    return [p["slug"] for _, p in scored[:limit]]


def _extract_slugs(text: str, limit: int = 5) -> list[str]:
    """Pull ordered, deduplicated catalog slugs out of an LLM reply."""
    known = {p["slug"]: p for p in _MARKET_PLUGINS}
    found: list[str] = []
    for match in re.findall(r"[a-z0-9]+(?:-[a-z0-9]+)+", (text or "").lower()):
        if match in known and match not in found:
            found.append(match)
        if len(found) >= limit:
            break
    return found


async def ai_search(db: AsyncSession, user_id: UUID, query: str) -> tuple[list[str], bool]:
    """Rank catalog plugins for a natural-language query.

    Returns ``(slugs, used_ai)``; without an LLM provider the deterministic
    keyword ranker produces the same shape.
    """
    query = (query or "").strip()[:200]
    if not query:
        return [], False

    fallback = lambda: json.dumps(_keyword_rank(query))  # noqa: E731 - aligned with fallback_fn contract

    system = (
        "你是 Argus AI 插件市场的搜索助手。下面是全部插件目录（格式：slug｜名称｜分类｜描述）。"
        "根据用户的自然语言需求挑选最匹配的最多 5 个插件，按相关度降序。"
        "只输出一个 JSON 数组，元素为插件 slug 字符串，不要输出任何其他内容。\n\n"
        + "\n".join(_catalog_lines())
    )
    try:
        result = await llm.chat_text(
            messages=[
                {"role": "system", "content": system},
                {"role": "user", "content": f"需求：{query}"},
            ],
            operation="market_search",
            fallback_fn=fallback,
            db=db,
            user_id=user_id,
        )
    except Exception:  # pragma: no cover - defensive: search must never 500
        logger.warning("Market AI search failed", exc_info=True)
        return _keyword_rank(query), False

    content = (result.content or "").strip()
    slugs = _extract_slugs(content)
    used_ai = bool(slugs) and result.status == "success" and not _looks_like_fallback(content)
    if not slugs:
        return _keyword_rank(query), False
    return slugs, used_ai


def _looks_like_fallback(content: str) -> bool:
    """Heuristic: fallback text is prose; a JSON slug array is a real pick."""
    return not content.startswith("[")
