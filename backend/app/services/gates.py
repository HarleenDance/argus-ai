"""Recompute policy from owned reports. Never trust pass/fail fields supplied by a client."""

from typing import Literal
from fastapi import HTTPException
from pydantic import Field
from sqlalchemy import select
from . import lab
from .diff_processor import process_diff
from .review_context import matches_hunks
from .incremental import findings
from app.models.engineering import LabRecord


class Rules(lab.Context):
    level: Literal["relaxed", "standard", "strict"] = "standard"
    enforce: bool = False
    blocked: list[str] = Field(default_factory=list, max_length=15)
    budget: float = Field(default=0, ge=0, le=500, allow_inf_nan=False)
    require_tests: bool = True
    require_contract: bool = False


async def latest(db, owner, repo, kind):
    return await db.scalar(
        select(LabRecord)
        .where(LabRecord.owner_id == owner, LabRecord.repo == repo, LabRecord.kind == kind)
        .order_by(LabRecord.created.desc())
        .limit(1)
    )


async def linked(db, owner, p):
    if p.review_id and p.path:
        r = await lab.report(db, owner, p.review_id)
        sections = [s for s in process_diff(r.raw_diff).kept_files if s.file_path == p.path]
        if len(sections) == 1 and matches_hunks(p.source.splitlines(), sections[0].raw_section):
            return p.path
        raise HTTPException(409, "文件路径或代码与本次变更行不一致")
    return None


def assess(r, issues, policy, records):
    reasons = []
    trace = r.verification_trace or {}
    audit = trace.get("audit") or {}
    if r.is_fallback or r.diff_truncated or (r.engineering or {}).get("delta", {}).get("skipped"):
        reasons.append("审查降级、截断或仅覆盖部分文件")
    if r.verdict != "approve" or r.manual_review_status == "rejected" or r.missed_issue_at:
        reasons.append("审查未通过或已登记漏报")
    if (trace and trace.get("status") != "complete") or audit.get("needs_manual"):
        reasons.append("复核未完成或等待人工确认")
    if policy.level == "strict" and (
        not audit or not audit.get("total") and audit.get("probe") not in ("lead", "no_lead")
    ):
        reasons.append("严格模式需要独立复核和有效候选或已完成抽检")
    severity = {
        "relaxed": {"critical"},
        "standard": {"critical", "high"},
        "strict": {"critical", "high", "medium", "low", "info"},
    }
    pending = [
        x
        for x in issues
        if x.status == "open"
        and (x.severity in severity[policy.level] or x.needs_manual_confirmation or policy.level == "strict")
    ]
    if pending:
        reasons.append(f"{len(pending)} 条待处理风险")
    if policy.budget and float(r.estimated_cost_usd) > policy.budget:
        reasons.append("超出审查费用预算")
    parsed = process_diff(r.raw_diff)
    if not parsed.kept_files or parsed.ignored_files:
        reasons.append("存在未审查文件或无可用变更")
    added = "\n".join(line for section in parsed.kept_files for _, line in section.added_lines)
    if any(k.casefold() in added.casefold() for k in policy.blocked):
        reasons.append("新增代码命中自定义禁用文本")
    paths = {s.file_path for s in parsed.kept_files}
    covered = set()
    for (kind, path), rec in records.items():
        if kind == "probe":
            if rec["status"] != "passed":
                reasons.append("反例测试失败或未完成")
            elif path:
                covered.add(path)
        if kind == "mutation" and (
            not rec["valid"] or rec["killed"] < rec["valid"] or rec["valid"] != len(rec["rows"])
        ):
            reasons.append("存在未检出或无效变异")
        if kind == "batch":
            reasons.append("存在待重新提交或待复验的多文件补丁")
        if kind == "contract" and rec["status"] != "no_match":
            reasons.append("API 契约存在变化")
    if (policy.require_tests or policy.level == "strict") and (paths - covered):
        reasons.append(f"{len(paths - covered)} 个变更文件缺少匹配的反例执行证据")
    if policy.require_contract and ("contract", None) not in records:
        reasons.append("尚未检查接口契约")
    return dict(
        reasons=list(dict.fromkeys(reasons)),
        verdict="hold" if reasons else "eligible",
        enforce=policy.enforce,
        sha=r.commit_sha,
        matched=sorted(covered),
        rules=policy.model_dump(exclude={"review_id"}),
    )


async def evaluate(db, owner, key):
    r = await lab.report(db, owner, key)
    if not r.repo_name:
        raise HTTPException(422, "需要带仓库名的报告")
    saved = await latest(db, owner, r.repo_name, "policy")
    policy = Rules(**saved.data["rules"]) if saved else Rules(repo=r.repo_name)
    stamp = await lab.bind(db, owner, lab.Context(repo=r.repo_name, review_id=r.id))
    records = {}
    rows = await db.scalars(
        select(LabRecord)
        .where(
            LabRecord.owner_id == owner,
            LabRecord.review_id == key,
            LabRecord.kind.in_(["probe", "batch", "mutation", "contract"]),
        )
        .order_by(LabRecord.created.desc())
    )
    for row in rows:
        if row.data.get("stamp") == stamp:
            records.setdefault((row.kind, row.data.get("path")), row.data)
    return assess(r, await findings(db, r.id), policy, records)
