"""Verified GitHub Actions signals, scoped by an operator's per-project mapping."""

import asyncio
from urllib.parse import quote
from uuid import UUID, uuid4

import httpx

from fastapi import HTTPException
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select, update

from app.core.config import settings
from app.db.base import utcnow
from app.models import CIWatch, ProjectAudit, ProjectBuild, RequirementTask, TeamProject


class Repository(BaseModel):
    full_name: str = Field(pattern=r"^[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+$", max_length=200)


class WorkflowRun(BaseModel):
    id: int = Field(gt=0, lt=2**63)
    run_number: int = Field(gt=0, lt=2**63)
    run_attempt: int = Field(gt=0, lt=2**31)
    head_sha: str = Field(pattern="^[a-f0-9]{40}$")
    head_branch: str | None
    head_repository: Repository | None
    workflow_id: int
    event: str
    status: str
    conclusion: str | None = Field(default=None, pattern="^[a-z_]{1,30}$")


def connection(pid):
    return settings.PROJECT_CONNECTIONS.get(str(pid), {})


def source(pid):
    cfg = connection(pid)
    if not all(cfg.get(k) for k in ("repo", "branch", "workflow_id")):
        return None
    return f"{str(cfg['repo']).lower()}@{cfg['branch']}#{cfg['workflow_id']}"


async def invalidate(db, rids):
    if rids:
        await db.execute(update(RequirementTask).where(RequirementTask.requirement_id.in_(rids))
                         .values(evidence_version=uuid4().hex, updated_at=utcnow()))


async def receive(db, payload):
    try:
        repo = Repository.model_validate(payload.get("repository")).full_name.lower()
        run = WorkflowRun.model_validate(payload.get("workflow_run"))
    except ValidationError:
        raise HTTPException(422, "GitHub Actions 事件字段不完整") from None
    if run.event != "push" or not run.head_repository or run.head_repository.full_name.lower() != repo:
        return 0
    phase = {"requested": 1, "in_progress": 2, "completed": 3}.get(payload.get("action"))
    if not phase or (phase == 3 and (run.status != "completed" or not run.conclusion)):
        return 0
    signal = f"{repo}@{run.head_branch}#{run.workflow_id}"
    changed = 0
    for key in sorted(settings.PROJECT_CONNECTIONS):
        if source(key) != signal:
            continue
        try:
            pid = UUID(key)
        except ValueError:
            continue
        # Serialize against watch changes. Re-deliveries, old attempts and older runs never regress state.
        exists = await db.execute(update(TeamProject).where(TeamProject.id == pid).values(updated_at=TeamProject.updated_at))
        if not exists.rowcount:
            continue
        last = await db.get(ProjectBuild, pid)
        if last and last.source == signal:
            if (run.run_number, run.run_attempt, phase) <= (last.number, last.attempt, last.phase):
                continue
            if run.run_number == last.number and (last.run_id != run.id or last.sha != run.head_sha):
                continue
        record = last or ProjectBuild(project_id=pid)
        record.run_id, record.sha, record.source = run.id, run.head_sha, signal
        record.attempt, record.number, record.phase = run.run_attempt, run.run_number, phase
        record.state = run.conclusion if phase == 3 else "running"
        db.add(record)
        rids = list(await db.scalars(select(CIWatch.requirement_id)
                                     .where(CIWatch.project_id == pid, CIWatch.source == signal)))
        await invalidate(db, rids)
        db.add(ProjectAudit(project_id=pid, action="ci.run",
                            subject=f"{run.head_sha} #{run.id}.{run.run_attempt} {record.state}"))
        changed += 1
    await db.commit()
    return changed


def build_info(build, expected):
    if not expected or not build or build.source != expected:
        return {"state": "waiting", "stamp": ""}
    return {"state": build.state, "sha": build.sha, "run_id": str(build.run_id), "attempt": build.attempt,
            "stamp": f"GitHub Actions #{build.run_id}.{build.attempt} · {build.sha} · {build.state}"}


def live_required(pid):
    return str(connection(pid).get("verify_live", "")).lower() in ("true", "1", "yes")


async def verify_live(cfg, build):
    """Check for missing webhooks, newer branch commits and retried runs before sign-off."""
    token = settings.GITHUB_TOKEN.strip()
    if not token:
        return "实时核对未完成，请管理员配置仓库读取权限。"
    try:
        repo = Repository(full_name=cfg["repo"]).full_name
        branch = str(cfg["branch"])
        workflow = int(cfg["workflow_id"])
        base = settings.GITHUB_API_BASE_URL.rstrip("/") + "/repos/" + repo
        headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}
        async with httpx.AsyncClient(timeout=5, headers=headers, follow_redirects=False) as client:
            head, runs = await asyncio.gather(
                client.get(base + "/branches/" + quote(branch, safe="")),
                client.get(f"{base}/actions/workflows/{workflow}/runs",
                           params={"branch": branch, "event": "push", "per_page": 1}),
            )
            head.raise_for_status()
            runs.raise_for_status()
            sha = head.json()["commit"]["sha"]
            latest = WorkflowRun.model_validate(runs.json()["workflow_runs"][0])
    except (httpx.HTTPError, ValueError, TypeError, KeyError, IndexError):
        return "无法核对 GitHub 当前分支或工作流，请检查连接、配额与读取权限后重试。"
    if sha != build.sha or latest.head_sha != sha or latest.head_branch != branch:
        return "目标分支提交与当前凭证不符，请核对最新提交与工作流。"
    if (latest.id != build.run_id or latest.run_attempt != build.attempt or latest.workflow_id != workflow
            or latest.status != "completed" or latest.conclusion != "success" or latest.event != "push"
            or not latest.head_repository or latest.head_repository.full_name.lower() != repo.lower()):
        return "最新工作流或重试结果与凭证不符，请刷新并核对。"
    return None


async def evidence(db, rid, *, verify=False):
    watch = await db.scalar(select(CIWatch).where(CIWatch.requirement_id == rid))
    if not watch:
        return None
    if source(watch.project_id) != watch.source:
        return {"state": "config_changed", "stamp": ""}
    build = await db.get(ProjectBuild, watch.project_id)
    info = build_info(build, watch.source)
    info["verify_live"] = live_required(watch.project_id)
    if verify and info["verify_live"] and info["state"] == "success":
        reason = await verify_live(connection(watch.project_id), build)
        if reason:
            info.update(state="unverified", reason=reason)
    return info


async def project_ci(db, pid):
    expected = source(pid)
    watches = list(await db.scalars(select(CIWatch).where(CIWatch.project_id == pid)))
    return dict(source=expected, verify_live=live_required(pid), watched=[w.requirement_id for w in watches],
                outdated=[w.requirement_id for w in watches if w.source != expected],
                **build_info(await db.get(ProjectBuild, pid), expected))
