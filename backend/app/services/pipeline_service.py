"""SDLC pipeline orchestration: stage advancement, quality gates, and releases.

The pipeline stitches the previously siloed modules into one flow:
``requirement -> sdd -> tdd -> review -> gate -> testing -> release``.

- Stage advancement is fact-based (tasks, artifacts, review outcomes).
- The release gate aggregates TDD completion, AI review verdict, human manual
  review approval, and open blocking issues before any versioned release.
- ``submit_requirement_to_review`` assembles TDD artifacts into a unified diff
  and launches the standard background review runner with a requirement link.
"""

from __future__ import annotations

import logging
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.base import utcnow
from app.models.deployment import Deployment
from app.models.requirement import HandoffEvent, Requirement, RequirementTask
from app.models.review import Review, ReviewIssue
from app.services import github_service
from app.services import team_ci
from app.services.deployment_runner import launch_deployment_task
from app.services.review_runner import launch_review_task, session_factory_from_db

logger = logging.getLogger(__name__)

PIPELINE_STAGES: tuple[str, ...] = (
    "requirement",
    "sdd",
    "tdd",
    "review",
    "gate",
    "testing",
    "release",
)

_STAGE_INDEX = {name: index for index, name in enumerate(PIPELINE_STAGES)}

_STAGE_LABELS: dict[str, str] = {
    "requirement": "需求",
    "sdd": "设计拆解",
    "tdd": "测试先行",
    "review": "AI 审查",
    "gate": "人工门禁",
    "testing": "测试验证",
    "release": "版本发布",
}


class GateBlockedError(RuntimeError):
    """Raised when a release attempt does not pass the quality gate."""

    def __init__(self, report: dict) -> None:
        self.report = report
        blockers = "; ".join(item["detail"] for item in report.get("blockers", [])) or "未知阻塞项"
        super().__init__(f"质量门禁未通过：{blockers}")


def stage_label(stage: str) -> str:
    return _STAGE_LABELS.get(stage, stage)


async def _latest_review(db: AsyncSession, requirement_id: UUID) -> Review | None:
    rows = (
        await db.execute(
            select(Review)
            .where(Review.requirement_id == requirement_id)
            .order_by(Review.created_at.desc())
            .limit(1)
        )
    ).scalars().all()
    return rows[0] if rows else None


async def evaluate_gate(db: AsyncSession, requirement: Requirement) -> dict:
    """Aggregate all release-gate signals into a structured report.

    The report shape is frontend-friendly: ``passed``, ``checks`` (one entry
    per rule with pass/fail status and human-readable detail), ``blockers``
    (the failing subset), and metadata about the latest linked review.
    """
    checks: list[dict] = []
    blockers: list[dict] = []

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

    if not tasks:
        check = {
            "name": "tasks_completed",
            "status": "fail",
            "detail": "需求尚未拆解为任务（先执行 SDD 拆解）",
        }
        checks.append(check)
        blockers.append(check)
    else:
        incomplete = [t for t in tasks if t.status != "completed"]
        if incomplete:
            check = {
                "name": "tasks_completed",
                "status": "fail",
                "detail": f"{len(incomplete)}/{len(tasks)} 个任务未完成（状态需全部 completed）",
            }
            checks.append(check)
            blockers.append(check)
        else:
            checks.append(
                {
                    "name": "tasks_completed",
                    "status": "pass",
                    "detail": f"{len(tasks)} 个任务全部完成",
                }
            )

        failed_tests = [
            t for t in tasks if t.last_test_status == "failed"
        ]
        if failed_tests:
            check = {
                "name": "tests_green",
                "status": "fail",
                "detail": f"{len(failed_tests)} 个任务测试未通过（{failed_tests[0].title[:60]}…）",
            }
            checks.append(check)
            blockers.append(check)
        else:
            green = sum(1 for t in tasks if t.last_test_status == "passed")
            measured_runs = sum(t.last_test_mode == "sandbox" and t.last_test_status == "passed" for t in tasks)
            checks.append(
                {
                    "name": "tests_green",
                    "status": "pass" if green == len(tasks) else "warn",
                    "detail": f"{green}/{len(tasks)} 项校验通过（含静态校验）",
                }
            )
            if measured_runs != len(tasks):
                checks.append({
                    "name": "execution",
                    "status": "warn",
                    "detail": f"仅 {measured_runs}/{len(tasks)} 项有沙盒实测通过记录，请核对 CI 证据",
                })

        # Only report counts to the release screen, never private handoff notes.
        paired = {t.id: t for t in tasks if t.assignee_id and t.assignee_id != t.owner_id}
        if paired:
            latest_ids = (select(func.max(HandoffEvent.id))
                          .where(HandoffEvent.task_id.in_(paired.keys())).group_by(HandoffEvent.task_id))
            last = (await db.scalars(select(HandoffEvent).where(HandoffEvent.id.in_(latest_ids)))).all()
            current = [e for e in last if e.assignment_round == paired[e.task_id].assignment_round]
            stale = sum(e.evidence_version != paired[e.task_id].evidence_version for e in current)
            accepted = sum(e.action == "accept" and e.evidence_version == paired[e.task_id].evidence_version
                           for e in current)
            checks.append({
                "name": "handoffs",
                "status": "pass" if accepted == len(paired) else "warn",
                "detail": f"{accepted}/{len(paired)} 个双人任务已验收，{stale} 个待复验（提示项）",
            })

        # v0.24.0: line-coverage gate. Only sandbox-measured values count;
        # missing data (static fallback / never run) yields a non-blocking
        # warning so degraded environments are not hard-blocked.
        measured = [
            t.last_coverage_percent
            for t in tasks
            if t.last_coverage_percent is not None
        ]
        if measured:
            avg = sum(measured) / len(measured)
            threshold = settings.GATE_COVERAGE_MIN
            if avg + 1e-9 < threshold:
                check = {
                    "name": "coverage",
                    "status": "fail",
                    "detail": (
                        f"平均行覆盖率 {avg:.0f}% 低于阈值 {threshold:.0f}%"
                        f"（最低任务 {min(measured):.0f}%，需补测试或简化死代码）"
                    ),
                }
                checks.append(check)
                blockers.append(check)
            else:
                checks.append(
                    {
                        "name": "coverage",
                        "status": "pass",
                        "detail": (
                            f"平均行覆盖率 {avg:.0f}% ≥ 阈值 {threshold:.0f}%"
                            f"（{len(measured)}/{len(tasks)} 个任务已测量）"
                        ),
                    }
                )
        else:
            checks.append(
                {
                    "name": "coverage",
                    "status": "warn",
                    "detail": "无覆盖率数据（沙盒降级或未真实执行测试），建议重跑测试获取行覆盖率",
                }
            )

    latest = await _latest_review(db, requirement.id)
    review_meta: dict | None = None
    if latest is not None:
        if latest.source == "pipeline" and latest.raw_diff != build_requirement_diff(tasks):
            checks.append({
                "name": "review_snapshot",
                "status": "warn",
                "detail": "当前任务产物与最近一次送审的 Diff 不一致，请重新送审并复核（提示项）",
            })
        review_meta = {
            "review_id": str(latest.id),
            "title": latest.title,
            "status": latest.status,
            "verdict": latest.verdict,
            "score": latest.score,
            "manual_review_status": latest.manual_review_status,
            "model_used": latest.model_used,
        }
        if latest.status != "completed":
            check = {
                "name": "ai_review",
                "status": "fail",
                "detail": f"关联审查仍在进行中（{latest.status}），等待完成后再评估门禁",
            }
            checks.append(check)
            blockers.append(check)
        else:
            if latest.verdict == "request_changes":
                check = {
                    "name": "ai_review",
                    "status": "fail",
                    "detail": f"AI 审查结论为 request_changes（评分 {latest.score}），需修复后重新送审",
                }
                checks.append(check)
                blockers.append(check)
            else:
                checks.append(
                    {
                        "name": "ai_review",
                        "status": "pass",
                        "detail": f"AI 审查结论 {latest.verdict}（评分 {latest.score}）",
                    }
                )

            if latest.manual_review_status != "approved":
                detail = (
                    "尚未进行人工复核（需在审查报告中人工批准）"
                    if latest.manual_review_status is None
                    else f"人工复核结论为 {latest.manual_review_status}，需批准后才能发布"
                )
                check = {"name": "human_gate", "status": "fail", "detail": detail}
                checks.append(check)
                blockers.append(check)
            else:
                checks.append(
                    {
                        "name": "human_gate",
                        "status": "pass",
                        "detail": "人工复核已批准",
                    }
                )

            open_blocking = int(
                (
                    await db.execute(
                        select(func.count(ReviewIssue.id)).where(
                            ReviewIssue.review_id == latest.id,
                            ReviewIssue.status == "open",
                            ReviewIssue.severity.in_(("critical", "high")),
                        )
                    )
                ).scalar_one()
                or 0
            )
            if open_blocking:
                check = {
                    "name": "no_blocking_issues",
                    "status": "fail",
                    "detail": f"存在 {open_blocking} 个未解决的 critical/high 问题",
                }
                checks.append(check)
                blockers.append(check)
            else:
                checks.append(
                    {
                        "name": "no_blocking_issues",
                        "status": "pass",
                        "detail": "无未解决的 critical/high 问题",
                    }
                )
    else:
        for name, detail in (
            ("ai_review", "尚未送审（需将 TDD 产物提交 AI 审查）"),
            ("human_gate", "无关联审查，人工门禁无法评估"),
        ):
            check = {"name": name, "status": "fail", "detail": detail}
            checks.append(check)
            blockers.append(check)

    unavailable = sum(t.last_test_mode == "blocked" for t in tasks)
    if unavailable:
        check = {"name": "runner", "status": "fail", "detail": f"{unavailable} 项运行尚无有效结果，请检查节点并重试"}
        checks.append(check)
        blockers.append(check)
    ci = await team_ci.evidence(db, requirement.id, verify=True)
    if ci:
        incomplete = any(c["name"] == "handoffs" and c["status"] != "pass" for c in checks)
        passed = ci["state"] == "success" and not incomplete
        check = {"name": "github_actions", "status": "pass" if passed else "fail",
                 "detail": (ci.get("reason") or ci["stamp"] or "CI 未收到结果或配置变更") + ("，请完成当前版本验收" if incomplete else "")}
        checks.append(check)
        if not passed:
            blockers.append(check)
    return {
        "requirement_id": str(requirement.id),
        "stage": requirement.pipeline_stage,
        "passed": not blockers,
        "checks": checks,
        "blockers": blockers,
        "latest_review": review_meta,
        "evaluated_at": utcnow().isoformat(),
    }


def _task_filename(task: RequirementTask, *, impl: bool) -> str:
    slug_parts = "".join(ch if ch.isalnum() else "_" for ch in task.title)[:40]
    kind = "impl" if impl else "test"
    return f"task_{task.order_index:02d}_{slug_parts or 'task'}_{kind}.py"


def _render_new_file_diff(path: str, content: str) -> str:
    lines = content.rstrip("\n").splitlines() or [""]
    body = "\n".join(f"+{line}" for line in lines)
    return (
        f"diff --git a/{path} b/{path}\n"
        f"new file mode 100644\n"
        f"--- /dev/null\n"
        f"+++ b/{path}\n"
        f"@@ -0,0 +1,{len(lines)} @@\n"
        f"{body}\n"
    )


def build_requirement_diff(tasks: list[RequirementTask]) -> str:
    """Assemble TDD artifacts (tests + implementations) into a unified diff."""
    chunks: list[str] = []
    for task in tasks:
        if (task.test_code or "").strip():
            chunks.append(_render_new_file_diff(_task_filename(task, impl=False), task.test_code))
        if (task.implementation_code or "").strip():
            chunks.append(_render_new_file_diff(_task_filename(task, impl=True), task.implementation_code))
    return "\n".join(chunks)


async def submit_requirement_to_review(
    db: AsyncSession,
    requirement: Requirement,
    *,
    user_id: UUID,
) -> Review:
    """Create a linked AI review from the requirement's TDD artifacts and launch it."""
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
    diff_text = build_requirement_diff(tasks)
    if not diff_text.strip():
        raise ValueError("当前需求没有可送审的 TDD 产物（请先生成测试与实现代码）")

    review = Review(
        owner_id=user_id,
        title=f"流水线送审：{requirement.title}"[:255],
        source="pipeline",
        requirement_id=requirement.id,
        branch="pipeline/tdd-artifacts",
        raw_diff=diff_text,
        original_diff_chars=len(diff_text),
        status="pending",
    )
    db.add(review)
    await db.commit()
    await db.refresh(review)

    if requirement.pipeline_stage not in ("review", "gate", "testing", "release"):
        requirement.pipeline_stage = "review"
        requirement.updated_at = utcnow()
        await db.commit()

    launch_review_task(review.id, session_factory=session_factory_from_db(db))
    logger.info("Pipeline submitted requirement %s to review %s", requirement.id, review.id)
    return review


async def submit_requirement_to_github_pr(
    db: AsyncSession,
    requirement: Requirement,
    *,
    user_id: UUID,
    repo_full_name: str,
    token: str | None = None,
    api_base_url: str | None = None,
    base_branch: str | None = None,
) -> tuple[Review, dict]:
    """Push TDD artifacts to a dedicated GitHub branch, open a PR, and launch AI review.

    The created review carries ``repo_name``/``branch``/``pr_number`` so the
    existing review runner automatically posts the verdict back to the PR.
    Returns ``(review, pr_info)`` where ``pr_info`` holds ``number``/``html_url``.
    """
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
    files: list[tuple[str, str]] = []
    for task in tasks:
        if (task.test_code or "").strip():
            files.append((_task_filename(task, impl=False), task.test_code))
        if (task.implementation_code or "").strip():
            files.append((_task_filename(task, impl=True), task.implementation_code))
    if not files:
        raise ValueError("当前需求没有可推送的 TDD 产物（请先生成测试与实现代码）")

    tok = (token if token is not None else settings.GITHUB_TOKEN).strip()
    if not tok:
        raise ValueError("未配置 GitHub Token（设置 GITHUB_TOKEN 或在请求中传入 token 后重试）")

    resolved_base = base_branch or await github_service.get_default_branch(
        repo_full_name, token=tok, api_base_url=api_base_url
    )
    branch_name = f"argus/req-{requirement.id.hex[:8]}"
    created = await github_service.create_branch(
        repo_full_name,
        branch_name,
        from_branch=resolved_base,
        token=tok,
        api_base_url=api_base_url,
    )
    if not created:
        raise RuntimeError(f"GitHub 分支创建失败：{branch_name}")

    last_sha = ""
    for path, content in files:
        committed = await github_service.commit_file(
            repo_full_name,
            path,
            content,
            branch=branch_name,
            message=f"Argus AI: add {path}（需求：{requirement.title[:60]}）",
            token=tok,
            api_base_url=api_base_url,
        )
        last_sha = committed.get("commit_sha") or last_sha

    completed = sum(1 for t in tasks if t.status == "completed")
    green = sum(1 for t in tasks if t.last_test_status == "passed")
    measured = [t.last_coverage_percent for t in tasks if t.last_coverage_percent is not None]
    coverage_line = (
        f"平均行覆盖率 {sum(measured) / len(measured):.0f}%"
        if measured
        else "覆盖率未测量（沙盒降级或未真实执行）"
    )
    pr_body = "\n".join(
        [
            f"由 Argus AI `v{settings.APP_VERSION}` 从需求流水线自动生成。",
            "",
            f"- **需求**: {requirement.title}",
            f"- **任务**: {completed}/{len(tasks)} 完成，{green}/{len(tasks)} 测试通过",
            f"- **质量**: {coverage_line}",
            f"- **分支**: `{branch_name}`（基于 `{resolved_base}`）",
            "",
            "> AI 审查完成后，结论会自动回写为该 PR 的评论。",
        ]
    )
    pr_info = dict(
        await github_service.create_pull_request(
            repo_full_name,
            head=branch_name,
            base_branch=resolved_base,
            title=f"Argus AI: {requirement.title}"[:120],
            body=pr_body,
            token=tok,
            api_base_url=api_base_url,
        )
    )
    pr_info["files_committed"] = len(files)

    diff_text = build_requirement_diff(tasks)
    review = Review(
        owner_id=user_id,
        title=f"GitHub PR 送审：{requirement.title}"[:255],
        source="pipeline",
        requirement_id=requirement.id,
        repo_name=repo_full_name[:255],
        branch=branch_name[:255],
        commit_sha=(last_sha or pr_info.get("head_sha") or None),
        pr_number=pr_info.get("number") or None,
        raw_diff=diff_text,
        original_diff_chars=len(diff_text),
        status="pending",
    )
    db.add(review)
    await db.commit()
    await db.refresh(review)

    if requirement.pipeline_stage not in ("review", "gate", "testing", "release"):
        requirement.pipeline_stage = "review"
        requirement.updated_at = utcnow()
        await db.commit()

    launch_review_task(review.id, session_factory=session_factory_from_db(db))
    logger.info(
        "Pipeline pushed requirement %s to GitHub PR %s#%s (review %s)",
        requirement.id,
        repo_full_name,
        pr_info.get("number"),
        review.id,
    )
    return review, pr_info


def _factual_stage(requirement: Requirement, tasks: list[RequirementTask], latest: Review | None) -> str:
    """Derive the most advanced stage the current facts justify (never regresses)."""
    if not tasks:
        return "requirement"
    if any((t.test_code or "").strip() for t in tasks):
        if all(t.status == "completed" for t in tasks):
            if latest is not None and latest.manual_review_status == "approved":
                return "testing"
            if latest is not None and latest.status == "completed":
                return "gate"
            return "review" if latest is not None else "tdd"
        return "tdd"
    return "sdd"


async def recalculate_stage(db: AsyncSession, requirement: Requirement) -> str:
    """Recompute the pipeline stage from facts (stage only ever advances)."""
    tasks = list(
        (
            await db.execute(
                select(RequirementTask).where(RequirementTask.requirement_id == requirement.id)
            )
        )
        .scalars()
        .all()
    )
    latest = await _latest_review(db, requirement.id)
    factual = _factual_stage(requirement, tasks, latest)
    current = requirement.pipeline_stage or "requirement"
    merged = (
        factual if _STAGE_INDEX.get(factual, 0) >= _STAGE_INDEX.get(current, 0) else current
    )
    if merged != current:
        requirement.pipeline_stage = merged
        requirement.updated_at = utcnow()
        await db.commit()
    return merged


async def advance_stage(db: AsyncSession, requirement: Requirement) -> dict:
    """Advance to the next stage when its entry condition holds.

    Returns an advancement report; ``advanced`` is False with a ``reason`` when
    the current stage's completion condition is not yet satisfied.
    """
    await recalculate_stage(db, requirement)
    current = requirement.pipeline_stage or "requirement"
    idx = _STAGE_INDEX.get(current, 0)
    if idx >= len(PIPELINE_STAGES) - 1:
        return {
            "advanced": False,
            "stage": current,
            "next_stage": None,
            "reason": "已处于发布阶段（release），使用发布接口创建带版本号的部署",
        }

    next_stage = PIPELINE_STAGES[idx + 1]
    tasks = list(
        (
            await db.execute(
                select(RequirementTask).where(RequirementTask.requirement_id == requirement.id)
            )
        )
        .scalars()
        .all()
    )

    reason = ""
    if current == "requirement":
        if not tasks:
            reason = "先执行「AI 拆解为任务列表（SDD）」生成任务"
        elif not all((t.test_code or "").strip() for t in tasks):
            reason = "存在尚未生成测试的任务（TDD 红灯阶段未完成）"
    elif current == "sdd":
        if not all((t.test_code or "").strip() for t in tasks):
            reason = "所有任务需先生成测试代码"
    elif current == "tdd":
        incomplete = [t for t in tasks if t.status != "completed"]
        if incomplete:
            reason = f"{len(incomplete)} 个任务未完成（需生成实现并通过测试）"
    elif current == "review":
        latest = await _latest_review(db, requirement.id)
        if latest is None:
            reason = "尚未送审（先执行「提交 AI 审查」）"
        elif latest.status != "completed":
            reason = f"审查仍在进行中（{latest.status}）"
        elif latest.verdict == "request_changes":
            reason = "AI 审查结论为 request_changes，修复问题后重新送审"
    elif current == "gate":
        latest = await _latest_review(db, requirement.id)
        if latest is None or latest.manual_review_status != "approved":
            reason = "人工门禁未批准（在审查报告中完成人工复核并通过）"
    elif current == "testing":
        gate = await evaluate_gate(db, requirement)
        if not gate["passed"]:
            reason = "质量门禁未通过：" + "; ".join(b["detail"] for b in gate["blockers"])

    if reason:
        return {"advanced": False, "stage": current, "next_stage": next_stage, "reason": reason}

    requirement.pipeline_stage = next_stage
    requirement.updated_at = utcnow()
    await db.commit()
    logger.info(
        "Requirement %s advanced %s -> %s", requirement.id, current, next_stage
    )
    return {
        "advanced": True,
        "stage": next_stage,
        "previous_stage": current,
        "next_stage": next_stage,
        "reason": "",
    }


async def next_version(db: AsyncSession, requirement: Requirement) -> str:
    """Compute the next release version for a requirement (v1.0, v1.1, ...)."""
    succeeded = int(
        (
            await db.execute(
                select(func.count(Deployment.id)).where(
                    Deployment.requirement_id == requirement.id,
                    Deployment.version.isnot(None),
                )
            )
        ).scalar_one()
        or 0
    )
    return f"v1.{succeeded}"


async def release_requirement(
    db: AsyncSession,
    requirement: Requirement,
    *,
    user_id: UUID,
    environment: str = "dev",
    host_id: UUID | None = None,
) -> Deployment:
    """Gate-checked, versioned release bound to the latest linked review."""
    gate = await evaluate_gate(db, requirement)
    if not gate["passed"]:
        raise GateBlockedError(gate)

    latest = await _latest_review(db, requirement.id)
    version = await next_version(db, requirement)
    deployment = Deployment(
        owner_id=user_id,
        title=f"发布 {version}：{requirement.title}"[:255],
        requirement_id=requirement.id,
        review_id=latest.id if latest is not None else None,
        host_id=host_id,
        environment=environment,
        version=version,
        status="pending",
        steps=[],
        gate_summary={
            "gate": "release",
            "passed": True,
            "version": version,
            "checks": gate["checks"],
            "review_id": str(latest.id) if latest is not None else None,
        },
    )
    db.add(deployment)
    await db.commit()
    await db.refresh(deployment)

    requirement.pipeline_stage = "release"
    requirement.updated_at = utcnow()
    await db.commit()

    launch_deployment_task(deployment.id, session_factory_from_db(db))
    logger.info(
        "Released requirement %s as %s (deployment %s)", requirement.id, version, deployment.id
    )
    return deployment
