"""Skill center service: prompt injection, preset seeding, and self-evolution engine.

Evolution is deterministic (rule-based) so it works without an LLM key and is
fully testable:
1. High-frequency terminal commands (>=3 occurrences in 30 days) become new skills.
2. Consistently unhelpful skills (>=3 negative votes, 0 positive, >=3 uses) get disabled.
Every action is recorded in ``skill_evolution_logs`` for audit.
"""

from __future__ import annotations

import json
import logging
from datetime import timedelta
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.models.skill import Skill, SkillEvolutionLog
from app.models.terminal import TerminalCommand

logger = logging.getLogger(__name__)

_EVOLUTION_LOOKBACK_DAYS = 30
_FREQUENT_COMMAND_THRESHOLD = 3
_BAD_SKILL_NEGATIVE_VOTES = 3
_BAD_SKILL_MIN_USAGE = 3
_MAX_EVOLUTION_CREATES_PER_RUN = 10

_PRESET_SKILLS: list[dict[str, str]] = [
    {
        "name": "简洁中文回复",
        "description": "AI 回复保持简体中文、要点化，避免冗长铺垫",
        "category": "chat",
        "prompt": "回复务必使用简体中文；先给结论再给理由；使用短列表而非长段落；代码示例只保留关键片段。",
    },
    {
        "name": "高危命令双确认",
        "description": "终端 AI Agent 计划中标记高危操作并给出替代方案",
        "category": "terminal",
        "prompt": "凡涉及 rm -rf、kill、systemctl restart、磁盘/分区变更的操作，必须在 explanation 中标注风险与影响范围，并优先给出只读验证命令（先查看再变更）。",
    },
    {
        "name": "SRE 排障流程",
        "description": "按'现象→资源→服务→日志'顺序排查服务器问题",
        "category": "terminal",
        "prompt": "生成命令计划时遵循标准排障顺序：先查看系统资源（df -h / free -m / uptime），再检查服务状态（systemctl status），最后定位日志（journalctl -xe --no-pager | tail -50）。",
    },
]


async def ensure_preset_skills(db: AsyncSession, user_id: UUID) -> None:
    """Seed the default skill set the first time a user opens the skill center."""
    existing = (
        await db.execute(select(func.count(Skill.id)).where(Skill.owner_id == user_id))
    ).scalar_one()
    if existing:
        return
    for preset in _PRESET_SKILLS:
        db.add(
            Skill(
                owner_id=user_id,
                name=preset["name"],
                description=preset["description"],
                category=preset["category"],
                prompt=preset["prompt"],
                is_enabled=True,
                source="preset",
            )
        )
    await db.commit()


async def get_active_skill_prompt(db: AsyncSession, user_id: UUID, category: str) -> str | None:
    """Return the combined prompt of enabled skills for an AI surface, or None.

    Matches skills whose category equals the requested surface or ``universal``.
    Also bumps ``usage_count`` so the evolution engine can see what is actually used.
    """
    skills = list(
        (
            await db.execute(
                select(Skill)
                .where(
                    Skill.owner_id == user_id,
                    Skill.is_enabled.is_(True),
                    Skill.category.in_([category, "universal"]),
                )
                .order_by(Skill.created_at.asc())
            )
        )
        .scalars()
        .all()
    )
    if not skills:
        return None
    sections = []
    for skill in skills:
        skill.usage_count = (skill.usage_count or 0) + 1
        sections.append(f"### 技能：{skill.name}\n{skill.prompt.strip()}")
    try:
        await db.flush()
    except Exception:  # pragma: no cover - usage counter must never break chat
        logger.warning("Failed to bump skill usage counters", exc_info=True)
    return "以下为用户在技能中心启用的 AI 技能，生成回复/计划时必须遵循：\n\n" + "\n\n".join(sections)


async def _log_evolution(
    db: AsyncSession,
    *,
    user_id: UUID,
    skill_id: UUID | None,
    skill_name: str,
    event: str,
    reason: str,
    detail: dict,
) -> SkillEvolutionLog:
    log = SkillEvolutionLog(
        user_id=user_id,
        skill_id=skill_id,
        event=event,
        reason=reason[:500],
        detail=json.dumps({"skill_name": skill_name, **detail}, ensure_ascii=False),
    )
    db.add(log)
    return log


async def run_evolution(db: AsyncSession, user_id: UUID) -> dict:
    """Run one self-evolution pass for a user and return a summary dict."""
    created = 0
    disabled = 0

    # ---- 1. Distill high-frequency terminal commands into new skills ----
    since = utcnow() - timedelta(days=_EVOLUTION_LOOKBACK_DAYS)
    freq_rows = (
        await db.execute(
            select(TerminalCommand.command, func.count(TerminalCommand.id).label("cnt"))
            .where(TerminalCommand.owner_id == user_id, TerminalCommand.created_at >= since)
            .group_by(TerminalCommand.command)
            .having(func.count(TerminalCommand.id) >= _FREQUENT_COMMAND_THRESHOLD)
            .order_by(func.count(TerminalCommand.id).desc())
        )
    ).all()
    scanned_commands = len(freq_rows)

    existing_names = set(
        (
            await db.execute(select(Skill.name).where(Skill.owner_id == user_id))
        )
        .scalars()
        .all()
    )

    for command, count in freq_rows:
        if created >= _MAX_EVOLUTION_CREATES_PER_RUN:
            break
        cmd = (command or "").strip()
        if len(cmd) < 4 or len(cmd) > 200:
            continue
        skill_name = f"高频命令：{cmd[:60]}"
        if skill_name in existing_names:
            continue
        skill = Skill(
            owner_id=user_id,
            name=skill_name,
            description=f"近 {_EVOLUTION_LOOKBACK_DAYS} 天执行 {count} 次，由自进化引擎自动提炼",
            category="terminal",
            prompt=(
                f"该命令是用户高频使用的惯用命令（{count} 次），生成命令计划时优先复用：\n{cmd}"
            ),
            is_enabled=True,
            source="evolution",
        )
        db.add(skill)
        await db.flush()
        await _log_evolution(
            db,
            user_id=user_id,
            skill_id=skill.id,
            skill_name=skill_name,
            event="auto_created",
            reason=f"高频命令提炼：{count} 次/近{_EVOLUTION_LOOKBACK_DAYS}天",
            detail={"command": cmd, "count": int(count)},
        )
        existing_names.add(skill_name)
        created += 1

    # ---- 2. Auto-disable consistently unhelpful skills ----
    candidate_skills = list(
        (
            await db.execute(
                select(Skill).where(
                    Skill.owner_id == user_id,
                    Skill.is_enabled.is_(True),
                    Skill.feedback_not_useful >= _BAD_SKILL_NEGATIVE_VOTES,
                    Skill.feedback_useful <= 0,
                    Skill.usage_count >= _BAD_SKILL_MIN_USAGE,
                )
            )
        )
        .scalars()
        .all()
    )
    for skill in candidate_skills:
        skill.is_enabled = False
        await _log_evolution(
            db,
            user_id=user_id,
            skill_id=skill.id,
            skill_name=skill.name,
            event="auto_disabled",
            reason=(
                f"连续负反馈（-{skill.feedback_not_useful}/+{skill.feedback_useful}）"
                f"且已使用 {skill.usage_count} 次，自动停用"
            ),
            detail={
                "feedback_useful": skill.feedback_useful,
                "feedback_not_useful": skill.feedback_not_useful,
                "usage_count": skill.usage_count,
            },
        )
        disabled += 1

    await db.commit()

    if created == 0 and disabled == 0:
        message = "本轮进化未发现可改进项：暂无新的高频命令，也没有持续负反馈的技能。"
    else:
        message = f"进化完成：新建 {created} 个高频命令技能，自动停用 {disabled} 个低效技能。"
    return {
        "created": created,
        "disabled": disabled,
        "scanned_commands": scanned_commands,
        "message": message,
    }
