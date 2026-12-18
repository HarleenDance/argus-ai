"""Background deployment pipeline runner with a simulated step state machine.

When a deployment is bound to an SSH host (``host_id``), the deploy/verify steps
execute REAL commands on that server through ``ssh_service`` and every command is
written to the terminal audit trail.
"""

from __future__ import annotations

import asyncio
import logging
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.base import utcnow
from app.db.session import async_session_factory
from app.models.deployment import Deployment
from app.models.requirement import RequirementTask
from app.models.terminal import TerminalCommand, TerminalHost
from app.services import ssh_service
from app.services.notification_service import add_notification
from app.services.sandbox_service import run_tdd_suite

logger = logging.getLogger(__name__)

_active_tasks: dict[UUID, asyncio.Task[None]] = {}

_STEP_DELAYS: dict[str, float] = {
    "prepare": 0.9,
    "build": 1.4,
    "test": 1.2,
    "deploy": 1.6,
    "verify": 0.8,
}


def _initial_steps() -> list[dict]:
    return [
        {"name": "prepare", "status": "pending", "log": "", "started_at": None, "finished_at": None},
        {"name": "build", "status": "pending", "log": "", "started_at": None, "finished_at": None},
        {"name": "test", "status": "pending", "log": "", "started_at": None, "finished_at": None},
        {"name": "deploy", "status": "pending", "log": "", "started_at": None, "finished_at": None},
        {"name": "verify", "status": "pending", "log": "", "started_at": None, "finished_at": None},
    ]


def _update_step(steps: list[dict], name: str, **values: object) -> list[dict]:
    updated: list[dict] = []
    for step in steps:
        if step.get("name") == name:
            merged = dict(step)
            merged.update(values)
            updated.append(merged)
        else:
            updated.append(dict(step))
    return updated


async def _load_deployment(session: AsyncSession, deployment_id: UUID) -> Deployment | None:
    res = await session.execute(select(Deployment).where(Deployment.id == deployment_id))
    return res.scalar_one_or_none()


async def _run_remote_commands(
    factory: async_sessionmaker[AsyncSession],
    deployment_id: UUID,
    host_id: UUID,
    commands: list[str],
) -> tuple[bool, str]:
    """Execute commands on the bound SSH host, audit each one, return (ok, log)."""
    async with factory() as session:
        host = (
            await session.execute(select(TerminalHost).where(TerminalHost.id == host_id))
        ).scalar_one_or_none()
        if host is None:
            return False, "SSH host not found (deleted during pipeline run?)."
        owner_id = host.owner_id

    effective = [c for c in commands if c.strip()]
    outcome = await ssh_service.run_commands(host, effective)
    if not outcome["ok"]:
        return False, f"SSH connection failed: {outcome['error']}"

    log_lines: list[str] = []
    for command, res in zip(effective, outcome["results"]):
        exit_code = res["exit_code"]
        stdout = str(res["stdout"]).strip()
        stderr = str(res["stderr"]).strip()
        excerpt = (stdout or stderr)[:4000]
        log_lines.append(f"$ {command}\n{stdout or stderr or '(no output)'}")
        async with factory() as session:
            session.add(
                TerminalCommand(
                    owner_id=owner_id,
                    host_id=host_id,
                    session_id=None,
                    command=command[:8000],
                    source="deployment",
                    risk_level="safe",
                    result_action="executed" if exit_code == 0 else "failed",
                    exit_code=exit_code,
                    output_excerpt=excerpt,
                )
            )
            await session.commit()
        if exit_code != 0:
            return False, "\n".join(log_lines)
    return True, "\n".join(log_lines)


async def _remote_deploy_log(
    factory: async_sessionmaker[AsyncSession],
    deployment_id: UUID,
    host_id: UUID,
) -> tuple[bool, str]:
    """Real deploy step: stage a release directory on the target host."""
    async with factory() as session:
        deployment = await _load_deployment(session, deployment_id)
        if deployment is None:
            return False, "Deployment row vanished."
        title = (deployment.title or "").replace("'", "")
        environment = deployment.environment or "dev"

    tag = str(deployment_id)[:8]
    deploy_dir = f"~/argus-deployments/{tag}"
    commands = [
        f"mkdir -p {deploy_dir}",
        (
            f"printf 'deployment=%s\\ntitle=%s\\nenvironment=%s\\n' "
            f"'{deployment_id}' '{title}' '{environment}' > {deploy_dir}/manifest.txt"
        ),
        "uname -srm",
        f"ls -la {deploy_dir}",
    ]
    return await _run_remote_commands(factory, deployment_id, host_id, commands)


async def _remote_verify_log(
    factory: async_sessionmaker[AsyncSession],
    deployment_id: UUID,
    host_id: UUID,
) -> tuple[bool, str]:
    """Real verify step: read back the staged manifest."""
    tag = str(deployment_id)[:8]
    commands = [f"cat ~/argus-deployments/{tag}/manifest.txt"]
    return await _run_remote_commands(factory, deployment_id, host_id, commands)


async def run_deployment_task(
    deployment_id: UUID,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> None:
    """Execute prepare -> build -> test -> deploy -> verify pipeline steps."""
    factory = session_factory or async_session_factory
    host_id: UUID | None = None

    try:
        # Step: prepare
        async with factory() as session:
            deployment = await _load_deployment(session, deployment_id)
            if deployment is None:
                return
            deployment.status = "building"
            deployment.steps = _update_step(
                deployment.steps or _initial_steps(),
                "prepare",
                status="running",
                started_at=utcnow().isoformat(),
                log="Collecting artifacts and linked requirement tasks...",
            )
            await session.commit()
            requirement_id = deployment.requirement_id
            host_id = deployment.host_id
        await asyncio.sleep(_STEP_DELAYS["prepare"])

        task_stats: dict[str, int] = {"total": 0, "completed": 0, "test_failed": 0, "not_run": 0}
        pipeline_tasks: list[RequirementTask] = []
        if requirement_id is not None:
            async with factory() as session:
                res = await session.execute(
                    select(RequirementTask).where(RequirementTask.requirement_id == requirement_id)
                )
                pipeline_tasks = list(res.scalars().all())
                task_stats["total"] = len(pipeline_tasks)
                for task in pipeline_tasks:
                    if task.status == "completed":
                        task_stats["completed"] += 1
                    elif task.status in ("test_failed", "failed"):
                        task_stats["test_failed"] += 1
                    elif task.last_test_status == "not_run":
                        task_stats["not_run"] += 1

        async with factory() as session:
            deployment = await _load_deployment(session, deployment_id)
            if deployment is None:
                return
            deployment.steps = _update_step(
                deployment.steps,
                "prepare",
                status="passed",
                finished_at=utcnow().isoformat(),
                log=(
                    f"Linked requirement tasks: {task_stats['total']} "
                    f"(completed={task_stats['completed']}, test_failed={task_stats['test_failed']}, not_run={task_stats['not_run']})"
                ),
            )
            await session.commit()

        # Step: build
        async with factory() as session:
            deployment = await _load_deployment(session, deployment_id)
            if deployment is None:
                return
            deployment.status = "building"
            deployment.steps = _update_step(
                deployment.steps,
                "build",
                status="running",
                started_at=utcnow().isoformat(),
                log="Assembling implementation modules from TDD task outputs...",
            )
            await session.commit()
        await asyncio.sleep(_STEP_DELAYS["build"])
        async with factory() as session:
            deployment = await _load_deployment(session, deployment_id)
            if deployment is None:
                return
            deployment.steps = _update_step(
                deployment.steps,
                "build",
                status="passed",
                finished_at=utcnow().isoformat(),
                log=f"Build succeeded: {task_stats['total']} task artifact(s) assembled.",
            )
            await session.commit()

        # Step: test (real sandbox execution of every Python TDD pair)
        async with factory() as session:
            deployment = await _load_deployment(session, deployment_id)
            if deployment is None:
                return
            deployment.status = "testing"
            deployment.steps = _update_step(
                deployment.steps,
                "test",
                status="running",
                started_at=utcnow().isoformat(),
                log="Re-running every TDD pair inside the server sandbox...",
            )
            await session.commit()

        sandbox_lines: list[str] = []
        sandbox_failed = 0
        executed = 0
        python_tasks = [
            t
            for t in pipeline_tasks
            if t.language.lower() in ("python", "py")
            and (t.test_code or "").strip()
            and (t.implementation_code or "").strip()
        ][:6]
        for task in python_tasks:
            res = await run_tdd_suite(
                task.test_code or "",
                task.implementation_code or "",
                user_id=None,
            )
            if res.mode == "blocked":
                sandbox_failed += 1
                sandbox_lines.append(f"[{task.order_index}] 运行未完成：{res.reason}")
                continue
            if res.mode != "executed":
                sandbox_lines.append(
                    f"[{task.order_index}] {task.title}: 沙盒降级（{res.reason}），沿用任务状态"
                )
                continue
            executed += 1
            mark = "PASS" if res.status == "passed" else "FAIL"
            sandbox_lines.append(
                f"[{task.order_index}] {task.title}: {mark} ({res.duration_ms}ms)"
            )
            if res.status != "passed":
                sandbox_failed += 1
                excerpt = (res.output or "").splitlines()
                fail_excerpt = "\n".join(excerpt[:6])
                if fail_excerpt:
                    sandbox_lines.append("    " + fail_excerpt.replace("\n", "\n    "))
        if len(pipeline_tasks) > len(python_tasks):
            sandbox_lines.append(
                f"(其余 {len(pipeline_tasks) - len(python_tasks)} 个任务跳过真实执行：非 Python 或缺产物)"
            )

        if task_stats["test_failed"] > 0 or sandbox_failed > 0:
            failure_log = (
                f"BLOCKED: {task_stats['test_failed']} task(s) have failing TDD checks"
                + (f", {sandbox_failed} sandbox re-run failure(s)" if sandbox_failed else "")
                + ". Fix them in the requirement workspace before deploying."
                + ("\nSandbox re-run log:\n" + "\n".join(sandbox_lines) if sandbox_lines else "")
            )
            async with factory() as session:
                deployment = await _load_deployment(session, deployment_id)
                if deployment is None:
                    return
                deployment.steps = _update_step(
                    deployment.steps,
                    "test",
                    status="failed",
                    finished_at=utcnow().isoformat(),
                    log=failure_log[:4000],
                )
                for step_name in ("deploy", "verify"):
                    deployment.steps = _update_step(
                        deployment.steps,
                        step_name,
                        status="skipped",
                        log="skipped: test gate failed",
                    )
                deployment.status = "failed"
                deployment.error_message = failure_log[:2000]
                deployment.completed_at = utcnow()
                await session.commit()
            return

        async with factory() as session:
            deployment = await _load_deployment(session, deployment_id)
            if deployment is None:
                return
            sandbox_log = "\n".join(sandbox_lines) if sandbox_lines else "(no sandbox tasks)"
            test_log = (
                f"Test gate passed: {task_stats['completed']}/{task_stats['total']} tasks completed"
                + (f", {task_stats['not_run']} not yet validated" if task_stats["not_run"] else "")
                + f"\nSandbox re-run: {executed} executed, {sandbox_failed} failed\n{sandbox_log}"
            )
            deployment.steps = _update_step(
                deployment.steps,
                "test",
                status="passed",
                finished_at=utcnow().isoformat(),
                log=test_log[:3900],
            )
            await session.commit()

        # Step: deploy (real SSH rollout when a terminal host is bound)
        async with factory() as session:
            deployment = await _load_deployment(session, deployment_id)
            if deployment is None:
                return
            deployment.status = "deploying"
            deployment.steps = _update_step(
                deployment.steps,
                "deploy",
                status="running",
                started_at=utcnow().isoformat(),
                log=(
                    "Shipping artifacts to target environment over SSH..."
                    if host_id is not None
                    else "Shipping artifacts to target environment..."
                ),
            )
            await session.commit()

        if host_id is not None:
            ok, deploy_log = await _remote_deploy_log(factory, deployment_id, host_id)
            async with factory() as session:
                deployment = await _load_deployment(session, deployment_id)
                if deployment is None:
                    return
                if not ok:
                    deployment.steps = _update_step(
                        deployment.steps,
                        "deploy",
                        status="failed",
                        finished_at=utcnow().isoformat(),
                        log=deploy_log[:4000] or "SSH deploy failed.",
                    )
                    deployment.steps = _update_step(
                        deployment.steps,
                        "verify",
                        status="skipped",
                        log="skipped: deploy step failed",
                    )
                    deployment.status = "failed"
                    deployment.error_message = f"SSH deploy failed: {deploy_log[:1500]}"
                    deployment.completed_at = utcnow()
                    await session.commit()
                    return
                deployment.steps = _update_step(
                    deployment.steps,
                    "deploy",
                    status="passed",
                    finished_at=utcnow().isoformat(),
                    log=deploy_log[:4000] or "Remote staging completed.",
                )
                await session.commit()
        else:
            await asyncio.sleep(_STEP_DELAYS["deploy"])
            async with factory() as session:
                deployment = await _load_deployment(session, deployment_id)
                if deployment is None:
                    return
                deployment.steps = _update_step(
                    deployment.steps,
                    "deploy",
                    status="passed",
                    finished_at=utcnow().isoformat(),
                    log="Artifacts deployed (simulated rollout).",
                )
                await session.commit()

        # Step: verify (read back the remote manifest when SSH-bound)
        async with factory() as session:
            deployment = await _load_deployment(session, deployment_id)
            if deployment is None:
                return
            deployment.steps = _update_step(
                deployment.steps,
                "verify",
                status="running",
                started_at=utcnow().isoformat(),
                log="Running post-deploy smoke verification...",
            )
            await session.commit()

        if host_id is not None:
            ok, verify_log = await _remote_verify_log(factory, deployment_id, host_id)
            async with factory() as session:
                deployment = await _load_deployment(session, deployment_id)
                if deployment is None:
                    return
                if not ok:
                    deployment.steps = _update_step(
                        deployment.steps,
                        "verify",
                        status="failed",
                        finished_at=utcnow().isoformat(),
                        log=verify_log[:4000] or "SSH verification failed.",
                    )
                    deployment.status = "failed"
                    deployment.error_message = f"SSH verify failed: {verify_log[:1500]}"
                    deployment.completed_at = utcnow()
                    await session.commit()
                    return
                deployment.steps = _update_step(
                    deployment.steps,
                    "verify",
                    status="passed",
                    finished_at=utcnow().isoformat(),
                    log=verify_log[:4000] or "Remote manifest verified.",
                )
                deployment.status = "succeeded"
                deployment.summary = (
                    f"Pipeline succeeded on remote host: {task_stats['total']} task(s) delivered "
                    f"({task_stats['completed']} completed)."
                )
                deployment.completed_at = utcnow()
                await session.commit()
            return

        await asyncio.sleep(_STEP_DELAYS["verify"])

        async with factory() as session:
            deployment = await _load_deployment(session, deployment_id)
            if deployment is None:
                return
            deployment.steps = _update_step(
                deployment.steps,
                "verify",
                status="passed",
                finished_at=utcnow().isoformat(),
                log="Smoke verification passed.",
            )
            deployment.status = "succeeded"
            deployment.summary = (
                f"Pipeline succeeded: {task_stats['total']} task(s) delivered "
                f"({task_stats['completed']} completed)."
            )
            deployment.completed_at = utcnow()
            add_notification(
                session,
                owner_id=deployment.owner_id,
                type="success",
                title=f"部署成功：{deployment.title}",
                body=f"环境 {deployment.environment} · {deployment.summary}",
                source="deployment",
            )
            await session.commit()

    except Exception as exc:  # pragma: no cover - defensive pipeline failure guard
        logger.exception("Deployment task %s failed: %s", deployment_id, exc)
        err_text = str(exc) or type(exc).__name__
        try:
            async with factory() as session:
                deployment = await _load_deployment(session, deployment_id)
                if deployment is not None:
                    deployment.status = "failed"
                    deployment.error_message = err_text[:2000]
                    deployment.completed_at = utcnow()
                    add_notification(
                        session,
                        owner_id=deployment.owner_id,
                        type="critical",
                        title=f"部署失败：{deployment.title}",
                        body=f"环境 {deployment.environment} · 错误：{err_text[:800]}",
                        source="deployment",
                    )
                    await session.commit()
        except Exception:
            logger.exception("Failed to persist failure status for deployment %s", deployment_id)


def launch_deployment_task(
    deployment_id: UUID,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> asyncio.Task[None]:
    """Launch and track an async background deployment pipeline task."""
    existing = _active_tasks.get(deployment_id)
    if existing is not None and not existing.done():
        return existing

    task = asyncio.create_task(run_deployment_task(deployment_id, session_factory))
    _active_tasks[deployment_id] = task

    def _cleanup(done_task: asyncio.Task[None]) -> None:
        if _active_tasks.get(deployment_id) is done_task:
            _active_tasks.pop(deployment_id, None)

    task.add_done_callback(_cleanup)
    return task


async def drain_deployment_tasks(timeout: float = 20.0) -> None:
    """Await all active deployment tasks (used by tests)."""
    pending = [task for task in list(_active_tasks.values()) if not task.done()]
    if pending:
        await asyncio.wait_for(asyncio.gather(*pending, return_exceptions=True), timeout=timeout)
