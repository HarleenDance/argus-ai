"""Build reproducible, owner-scoped quality snapshots. No filesystem or command access."""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import PurePosixPath
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import select

from app.core.config import settings
from app.models import QualityRun, Requirement, RequirementTask, WorkspaceFile
from app.schemas.review import ReviewCreateRequest
from app.services.diff_processor import _match_ignore_rule, process_diff

BATCH_SIZE = 18000
MAX_INPUT = 600000
MAX_FILES = 500
EXPERTS = {
    "logic": ("正确性", "检查分支、计算、类型及边界行为是否符合代码意图。"),
    "tests": ("测试与验收", "核对验收条件和测试覆盖的业务场景，指出缺少的边界用例。"),
    "design": ("架构与集成", "核对接口兼容性、模块依赖及可维护性。"),
    "speed": ("性能", "核对重复计算、循环和不必要的数据访问。"),
    "reliability": ("可靠性", "核对失败处理、重复提交和状态一致性。"),
}
SOURCE = set("py pyw ts tsx js jsx vue svelte java kt kts go rs cs rb php swift c h cpp hpp cc scala dart sql css scss html sh lua m r ex exs groovy".split())


class Plan(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    kind: Literal["diff", "workspace"]
    repo: str = Field(min_length=1, max_length=100)
    branch: str = Field(default="main", min_length=1, max_length=100)
    version: str = Field(default="", max_length=64)
    folder: str = Field(default="", max_length=360)
    mode: Literal["quick", "standard", "deep"] = "standard"
    use_ai: bool = False
    incremental: bool = False
    budget: float = Field(default=0.5, gt=0, le=1000, allow_inf_nan=False)
    requirement_id: UUID | None = None
    diff: Annotated[str, StringConstraints(strip_whitespace=False, max_length=MAX_INPUT)] = ""
    schedule_days: Literal[0, 1, 7] = 0
    snapshot: str = Field(default="", max_length=64)


def digest(data):
    return hashlib.sha256(json.dumps(data, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


async def requirements(db, uid, rid):
    if not rid:
        return []
    req = await db.scalar(select(Requirement).where(Requirement.id == rid, Requirement.owner_id == uid))
    if not req:
        raise HTTPException(404, "未找到本人需求")
    items = await db.scalars(select(RequirementTask).where(
        RequirementTask.requirement_id == rid, RequirementTask.owner_id == uid
    ).order_by(RequirementTask.order_index, RequirementTask.id))
    criteria = list(dict.fromkeys(s.strip() for item in items for s in item.acceptance_criteria if s.strip()))
    values = criteria or [req.description.strip() or req.title]
    if len(values) > 24 or sum(map(len, values)) > 4000:
        raise HTTPException(422, "请将验收标准拆分到 24 条、4000 字以内的需求，再做一致性检查。")
    return values


def eligible(path):
    parts = PurePosixPath(path.lower()).parts
    return (bool(parts) and len(path) <= 512 and path.isprintable() and not path.startswith("/")
            and not any(p in {"..", ".git", "node_modules", "dist", "build", "vendor", ".venv", "venv"} or
                        p.startswith(".env") for p in parts) and not _match_ignore_rule(path)
            and parts[-1].split(".")[-1] in SOURCE)


async def workspace(db, uid, folder):
    stmt = select(WorkspaceFile).where(WorkspaceFile.owner_id == uid)
    if folder:
        stmt = stmt.where((WorkspaceFile.path == folder) | WorkspaceFile.path.startswith(folder + "/", autoescape=True))
    rows = await db.stream_scalars(stmt.order_by(WorkspaceFile.path, WorkspaceFile.filename, WorkspaceFile.id)
                                   .execution_options(yield_per=25))
    files, skipped = {}, []
    size = 0
    async for f in rows:
        path = "/".join(filter(None, (f.path, f.filename)))
        if folder and not path.startswith(folder + "/"):
            continue
        if not eligible(path) or not f.content.strip() or "\0" in f.content:
            skipped.append(path)
            continue
        if path in files:
            raise HTTPException(409, "工作区存在重名文件，请先区分路径再巡检")
        size += len(f.content)
        if size > MAX_INPUT or len(files) >= MAX_FILES:
            raise HTTPException(422, "单次最多 500 个源码文件、60 万字符，请选择更小的目录")
        files[path] = f.content
    return files, skipped


def split_files(files, limit=BATCH_SIZE):
    """Keep exact text and starting lines. A large file may span several batches."""
    batches, current, size = [], [], 0
    for path, text in files.items():
        if current and (size + len(text) > limit or len(current) >= 20):
            batches.append(current)
            current, size = [], 0
        start, number = 0, 1
        while start < len(text):
            end = min(start + limit, len(text))
            if end < len(text):
                br = text.rfind("\n", start + limit // 2, end)
                if br >= start:
                    end = br + 1
            part = text[start:end]
            current.append(dict(path=path, line=number, text=part))
            size += len(part)
            number += part.count("\n")
            start = end
            if start < len(text):
                batches.append(current)
                current, size = [], 0
    if current:
        batches.append(current)
    return batches


async def prepare(db, uid, plan: Plan):
    cfg = plan.model_dump(mode="json", exclude={"diff", "snapshot"})
    if any("\0" in v for v in cfg.values() if isinstance(v, str)):
        raise HTTPException(422, "名称包含无效字符")
    cfg["folder"] = plan.folder.replace("\\", "/").strip("/")
    if plan.kind == "workspace":
        if plan.diff or ".." in cfg["folder"].split("/"):
            raise HTTPException(422, "请使用工作区相对目录")
        files, skipped = await workspace(db, uid, cfg["folder"])
    else:
        if plan.incremental or plan.schedule_days:
            raise HTTPException(422, "增量和定时仅适用于工作区巡检")
        try:
            ReviewCreateRequest(raw_diff=plan.diff)
        except ValueError:
            raise HTTPException(422, "请粘贴统一格式的 Git Diff") from None
        diff = process_diff(plan.diff, MAX_INPUT)
        files, skipped = {}, list(diff.ignored_files)
        for part in diff.kept_files:
            path = part.file_path or "patch"
            if not eligible(path) and path not in ("patch", "unknown", "unknown.file"):
                skipped.append(path)
                continue
            if not any(line.startswith(("+", "-")) and not line.startswith(("+++", "---"))
                       for line in part.raw_section.splitlines()):
                skipped.append(path)
                continue
            files[path] = files.get(path, "") + part.raw_section
    if len(files) > MAX_FILES or len(skipped) > 2000:
        raise HTTPException(422, "文件过多，请按模块拆分")
    criteria = await requirements(db, uid, plan.requirement_id)
    cfg["criteria"] = criteria
    cfg["budget"] = min(settings.QUALITY_MAX_USD, plan.budget)
    scope = digest([uid.hex, plan.kind, plan.repo, plan.branch, cfg["folder"], plan.mode, plan.use_ai,
                    cfg["requirement_id"], criteria])
    previous = await db.scalar(select(QualityRun).where(
        QualityRun.owner_id == uid, QualityRun.scope == scope, QualityRun.state == "completed"
    ).order_by(QualityRun.created_at.desc()).limit(1))
    hashes = {p: digest(v) for p, v in files.items()}
    reused = []
    if previous and plan.incremental:
        reused = [path for path, sha in hashes.items() if previous.manifest["hashes"].get(path) == sha]
        files = {p: v for p, v in files.items() if p not in reused}
    batches = split_files(files)
    risk = "高" if len(files) >= 20 or len(batches) > 3 else "中" if len(files) > 3 or len(batches) > 1 else "低"
    experts = ["logic"]
    if plan.mode != "quick" or criteria:
        experts.append("tests")
    if plan.mode == "deep" or (risk == "高" and plan.mode == "standard"):
        experts += ["design", "speed", "reliability"]
    calls = len(batches) * len(experts)
    if calls > settings.QUALITY_MAX_CALLS:
        raise HTTPException(422, f"需要 {calls} 次分析，超过上限 {settings.QUALITY_MAX_CALLS}。请缩小范围或选择快速模式。")
    baseline = previous.id if previous else None
    manifest = dict(hashes=hashes, skipped=skipped, reused=reused, risk=risk, experts=experts,
                    files=list(files), calls=calls, batches=[[p["path"] for p in b] for b in batches],
                    chars=sum(map(len, files.values())))
    signature = digest([cfg, manifest, str(baseline)])
    return QualityRun(owner_id=uid, scope=scope, title=plan.repo + (" · 工作区巡检" if plan.kind == "workspace" else " · 变更审查"),
                      kind=plan.kind, config=cfg, state="running", lease=uuid4().hex, batches=batches,
                      manifest=manifest, baseline_id=baseline), signature
