"""Audit what was compared. A shared omission has no measurable issue agreement."""
from __future__ import annotations

import hashlib
import secrets
from datetime import timedelta

from pydantic import Field, StrictInt
from sqlalchemy import func, select

from app.db.base import utcnow
from app.models.review import Review
from app.schemas.review import LLMReviewIssueOutput
from app.services import debate
from app.services.diff_processor import process_diff

FEEDBACK_DAYS = 30


async def policy(db, owner, repo, options):
    recent = False
    if repo and repo.strip() and db is not None:
        recent = bool(await db.scalar(select(Review.id).where(
            Review.owner_id == owner,
            func.lower(Review.repo_name) == repo.strip().lower(),
            Review.missed_issue_at >= utcnow() - timedelta(days=FEEDBACK_DAYS),
        ).limit(1)))
    base = options.get("sample_percent", 10)
    # Explicit zero is a spending preference, including during a feedback window.
    rate = max(base, 30) if recent and base else base
    return {"feedback_active": recent, "confidence_floor": .85 if recent else .70,
            "base_percent": base, "sample_percent": rate if options.get("debate") else 0}


def changes(diff):
    return {(s.file_path, n): text for s in process_diff(diff).kept_files
            for n, text in s.added_lines if text.strip() and len(text) <= 320}


def proof(item, lines):
    key = item.file_path, item.line_number
    text = lines.get(key)
    if not text or text.strip() not in (s.strip() for s in item.evidence_snippet.splitlines()):
        return None
    return {"path": key[0], "line": key[1], "text": text, "kind": "diff"}


def audit(output, rows, diff, policy, models, verdicts, truncated, context, debate_enabled):
    lines = changes(diff)
    reasons = []
    if verdicts[0] != verdicts[1]:
        reasons.append("verdict")
    if truncated:
        reasons.append("truncated")
    if debate_enabled and (context is None or context.warnings):
        reasons.append("snapshot")
    for item, row in zip(output.issues, rows):
        row["anchor"] = context.anchor(item) if context else proof(item, lines)
        sources = row["sources"]
        problems = []
        if not row["agreement"]:
            problems.append("disagreement")
        if not row["anchor"] or not all(s["evidence"] for s in sources):
            problems.append("unsupported")
        if item.needs_manual_confirmation:
            problems.append("manual")
        confidence = item.confidence
        if (confidence is not None and confidence < policy["confidence_floor"]) or (
            any(s["confidence"] is None for s in sources) and policy["feedback_active"]
        ):
            problems.append("uncertain")
        row["flags"] = problems
        if problems:
            reasons.extend(problems)
            debate.manual(item, row, problems[0])
    if not lines:
        reasons.append("no_anchor")
    if not rows and verdicts != ["approve", "approve"]:
        reasons.append("missing_findings")
    agreed = sum(not r["flags"] for r in rows)
    count = len(rows)
    draw = secrets.randbelow(100) if not reasons and policy["sample_percent"] else None
    sampled = draw is not None and draw < policy["sample_percent"]
    return {
        **policy, "models": models, "verdicts": verdicts,
        "diff_sha256": hashlib.sha256(diff.encode()).hexdigest(),
        "agreed": agreed, "total": count, "agreement": round(agreed / count, 4) if count else None,
        "flags": list(dict.fromkeys(reasons)), "draw": draw, "sampled": sampled,
        "route": "disputed" if reasons else "sampled" if sampled else "recorded",
    }


class Probe(debate.Answer):
    checked_ids: list[StrictInt] = Field(min_length=1, max_length=5)
    observation: str = Field(min_length=1, max_length=300)
    finding: LLMReviewIssueOutput | None


async def probe(job, output, rows, diff, context):
    """Search the diff even when both models returned an empty list."""
    audit = job.trace["audit"]
    lines = changes(diff)
    if not context or context.warnings or not lines or not job.can_ask():
        audit["probe"] = "unavailable"
        return
    entries = [{"path": p, "line": n, "text": text} for (p, n), text in lines.items()]
    # Keep the verification prompt bounded, even for many tiny changes.
    focus = secrets.SystemRandom().sample(entries, 30) if len(entries) > 30 else entries
    data = {"diff": diff, "changes": dict(enumerate(focus, 1))}
    response = await job.ask("probe", debate.messages(
        "Independently check this change for an overlooked correctness or boundary case. "
        "Report a short factual observation and 1-based checked_ids of inspected additions. "
        "Return finding=null if no concrete issue is supported. Otherwise reference an inspected "
        "change with an exact file_path, line_number and verbatim evidence_snippet.", data, Probe
    ), Probe, job.peer)
    if any(i < 1 or i > len(focus) for i in response.checked_ids):
        audit["probe"] = "unsupported"
        return
    checked = [focus[i - 1] for i in dict.fromkeys(response.checked_ids)]
    audit.update(checked=checked, observation=response.observation)
    lead = response.finding
    if not lead:
        audit["probe"] = "no_lead"
        return
    anchor = context.anchor(lead)
    if not anchor or not any((r["path"], r["line"]) == (anchor["path"], anchor["line"]) for r in checked):
        audit["probe"] = "unsupported"
        return
    for item, row in zip(output.issues, rows):
        if (item.file_path, item.line_number, item.category, item.title) == (
                lead.file_path, lead.line_number, lead.category, lead.title):
            debate.manual(item, row, "probe")
            row["probe"] = True
            break
    else:
        lead.needs_manual_confirmation = True
        output.issues.append(lead)
        rows.append(dict(title=lead.title[:255], path=lead.file_path, category=lead.category, line=lead.line_number,
                         decision="manual", origin="probe", agreement=False, anchor=anchor, probe=True,
                         sources=[{"model": job.peer.model, "evidence": anchor}], flags=["probe"]))
    audit["probe"] = "lead"


def finish(output, audit):
    """Never turn incomplete checks, unresolved disagreement or uncertainty into approval."""
    unresolved = any(i.needs_manual_confirmation for i in output.issues)
    blocked = ("no_anchor" in audit["flags"] or "truncated" in audit["flags"] or "snapshot" in audit["flags"]
               or audit.get("probe") in ("unavailable", "unsupported", "incomplete")
               or (not audit["total"] and bool(audit["flags"])))
    if blocked or unresolved:
        if output.verdict == "approve":
            output.verdict = "comment"
            output.score = min(output.score, 89)
        audit["needs_manual"] = True
        if "待人工确认" not in output.summary:
            output.summary += " · 尚有疑点待人工确认。"
    if not audit["total"] and not audit["flags"] and not output.issues and not blocked:
        message = {
            "lead": "抽检提出的新疑点已根据证据撤回。",
            "no_lead": "抽检未发现新线索。",
        }.get(audit.get("probe"), "本次未抽检。")
        output.summary = "初审与独立复核均未报告问题。" + message + "仍可能存在共同漏报。"
    return output


def markdown(trace, missed_at):
    lines = []
    if missed_at:
        lines += [f"后续确认漏报 · {missed_at.isoformat()}", ""]
    if not trace or not trace.get("audit"):
        if trace and trace.get("status") != "complete":
            lines.extend(["独立复核未完成，无法计算一致度。", ""])
        return lines
    audit = trace["audit"]
    ratio = f'{audit["agreed"]}/{audit["total"]}' if audit["total"] else "无候选问题，无法计算"
    route = {"recorded": "未检出争议，留痕直通", "sampled": "未检出争议，命中抽检", "disputed": "检出疑点"}
    lines += ["## 初审与复核记录", "",
              f'- {route[audit["route"]]} · 问题一致度 {ratio} · 复核状态 {trace["status"]}',
              f'- 抽检比例 {audit["sample_percent"]}% · 置信度门槛 {audit["confidence_floor"]}',
              f'- Diff 摘要 `{audit["diff_sha256"]}`',
              "- 模型判断 " + " / ".join(f"{name} ({v})" for name, v in zip(audit["models"], audit["verdicts"]))]
    if audit.get("draw") is not None:
        lines.append(f'- 抽签值 {audit["draw"]} / 0–99 · 小于抽检比例时命中')
    if audit.get("probe"):
        checks = {"lead": "发现线索", "no_lead": "未发现线索", "unsupported": "无法核对引用",
                  "incomplete": "抽检未完成", "unavailable": "无法抽检"}
        lines.append(f'- 补查结果 {checks.get(audit["probe"], "待复核")}')
    refs = list(audit.get("checked", []))
    for index, row in enumerate(trace["items"], 1):
        outcome = {"confirmed": "保留", "withdrawn": "撤回", "manual": "待人工确认", "merged": "合并"}
        lines.append(f'- 候选 {index} · {outcome[row["decision"]]} · 质证 {len(row.get("attempts", []))} 轮')
        refs.extend(s["evidence"] for s in row.get("sources", []) if s.get("evidence"))
        refs.extend(row.get("evidence", []))
        refs.extend(row.get("connecting", []))
        for attempt in row.get("attempts", []):
            refs.extend(attempt.get("evidence", []))
    for path, n in dict.fromkeys((r["path"], r["line"]) for r in refs):
        safe_path = path.replace("`", "").replace("<", "").replace(">", "")
        lines.append(f"- 引用 `{safe_path}:{n}`")
    lines.extend(["", "一致度只描述两次报告的匹配程度，无法排除共同漏报。", ""])
    return lines
