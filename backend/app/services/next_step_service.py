"""v0.26.0 Trae-style「智能下一步」suggestion chain (deterministic, no LLM).

Reads the requirement's pipeline stage plus its tasks / reviews / open issues
and returns an ordered list of concrete next actions (max 3). The engine is
pure rule-based: reliable, free, and easy to test — the LLM stays out of the
recommendation loop.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.requirement import Requirement, RequirementTask
from app.models.review import Review, ReviewIssue

MAX_SUGGESTIONS = 3

_TASK_CLOSED_STATUSES = ("completed", "failed")


def _task_item(
    task: RequirementTask,
    step_type: str,
    title: str,
    reason: str,
) -> dict:
    return {
        "type": step_type,
        "title": title,
        "reason": reason,
        "task_id": str(task.id),
        "task_order": task.order_index,
    }


async def build_requirement_next_steps(db: AsyncSession, requirement: Requirement) -> list[dict]:
    """Build the NEXT STEP chain for one requirement (priority ordered)."""
    suggestions: list[dict] = []

    tasks = list(
        (
            await db.execute(
                select(RequirementTask)
                .where(RequirementTask.requirement_id == requirement.id)
                .order_by(RequirementTask.order_index.asc())
            )
        )
        .scalars()
        .all()
    )
    stage = requirement.pipeline_stage or "requirement"

    # 1) 尚未拆解 → SDD
    if not tasks:
        return [
            {
                "type": "decompose",
                "title": "AI 拆解需求为任务列表（SDD）",
                "reason": "需求还没有任务，先拆解出带验收标准的 TDD 任务",
                "task_id": None,
                "task_order": None,
            }
        ]

    open_tasks = [t for t in tasks if t.status not in _TASK_CLOSED_STATUSES]

    # 2) TDD 生命周期缺口（按 order 顺序找第一个卡住的任务）
    for task in open_tasks:
        if not (task.test_code or "").strip():
            suggestions.append(
                _task_item(
                    task,
                    "task_generate_tests",
                    f"为「{task.title}」生成测试（红灯）",
                    "TDD 第一步：先写测试再写实现",
                )
            )
            break
    for task in open_tasks:
        if (task.test_code or "").strip() and not (task.implementation_code or "").strip():
            suggestions.append(
                _task_item(
                    task,
                    "task_generate_code",
                    f"为「{task.title}」生成实现（绿灯）",
                    "测试已就绪，补齐实现让测试通过",
                )
            )
            break
    for task in open_tasks:
        if (task.implementation_code or "").strip() and task.last_test_status == "failed":
            suggestions.append(
                _task_item(
                    task,
                    "task_auto_heal",
                    f"自愈修复「{task.title}」",
                    "上次沙盒测试失败，按失败输出重新生成实现",
                )
            )
            break
    for task in open_tasks:
        if (
            (task.implementation_code or "").strip()
            and (task.test_code or "").strip()
            and (task.last_test_status or "not_run") == "not_run"
        ):
            suggestions.append(
                _task_item(
                    task,
                    "task_run_tests",
                    f"沙盒运行「{task.title}」的测试",
                    "实现与测试都齐了，跑一遍验证绿灯",
                )
            )
            break

    # 3) 全部任务完成 → 管道推进建议
    all_done = all(t.status == "completed" for t in tasks)
    if all_done:
        if stage in ("requirement", "sdd", "tdd"):
            suggestions.append(
                {
                    "type": "pipeline_submit_review",
                    "title": "提交 AI 审查推进管道",
                    "reason": f"需求下 {len(tasks)} 个任务全部完成，可进入「AI 审查」阶段",
                    "task_id": None,
                    "task_order": None,
                }
            )

    # 4) 审查阶段：开放问题 / 人工审查
    open_issue_rows = list(
        (
            await db.execute(
                select(ReviewIssue)
                .join(Review, ReviewIssue.review_id == Review.id)
                .where(
                    Review.requirement_id == requirement.id,
                    ReviewIssue.status == "open",
                )
                .limit(1)
            )
        )
        .scalars()
        .all()
    )
    if open_issue_rows:
        suggestions.append(
            {
                "type": "fix_issues",
                "title": "修复审查发现的开放问题",
                "reason": "存在 status=open 的审查问题，修复后才能过质量门禁",
                "task_id": None,
                "task_order": None,
            }
        )
    elif stage == "review":
        latest = (
            await db.execute(
                select(Review)
                .where(Review.requirement_id == requirement.id)
                .order_by(Review.created_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if latest is not None and latest.manual_review_status not in (None, "approved"):
            suggestions.append(
                {
                    "type": "manual_review",
                    "title": "处理待人工复审的审查",
                    "reason": "最新 AI 审查等待人工给出结论（批准或要求修改）",
                    "task_id": None,
                    "task_order": None,
                }
            )

    # 5) 管道后段推进
    if stage == "gate":
        suggestions.append(
            {
                "type": "pipeline_advance",
                "title": "人工门禁确认，推进到「测试验证」",
                "reason": "当前处于人工门禁阶段，确认后即可推进",
                "task_id": None,
                "task_order": None,
            }
        )
    elif stage == "testing":
        suggestions.append(
            {
                "type": "pipeline_advance",
                "title": "完成测试验证，推进到「版本发布」",
                "reason": "测试验证阶段收尾后即可进入发布",
                "task_id": None,
                "task_order": None,
            }
        )
    elif stage == "release":
        suggestions.append(
            {
                "type": "release_pr",
                "title": "发布版本 / 提交 Pull Request",
                "reason": "需求已到达发布阶段，可提交 PR 或部署上线",
                "task_id": None,
                "task_order": None,
            }
        )

    # 6) 终点兜底
    if not suggestions:
        suggestions.append(
            {
                "type": "all_done",
                "title": "需求已完成全流程",
                "reason": "没有待处理的下一步，可归档或创建新需求继续",
                "task_id": None,
                "task_order": None,
            }
        )

    return suggestions[:MAX_SUGGESTIONS]


def next_step_type_labels() -> dict[str, str]:
    """Optional helper for docs/tests: stable type -> label mapping."""
    return {
        "decompose": "AI 拆解",
        "task_generate_tests": "生成测试",
        "task_generate_code": "生成实现",
        "task_run_tests": "沙盒测试",
        "task_auto_heal": "自愈修复",
        "pipeline_submit_review": "提交审查",
        "fix_issues": "修复问题",
        "manual_review": "人工复审",
        "pipeline_advance": "推进管道",
        "release_pr": "发布",
        "all_done": "完成",
    }
