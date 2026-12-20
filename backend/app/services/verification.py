"""Optional second opinion. The verifier never receives the first model's findings."""
from __future__ import annotations

import asyncio
import time
from decimal import Decimal
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select

from app.core.config import settings
from app.llm.client import LLMQuotaExceededError, ProviderOverride, llm, provider_from_row
from app.models.llm_provider import LLMProvider
from app.prompts.code_review import build_code_review_messages
from app.schemas.review import LLMReviewOutput, VerificationOptions
from app.services import debate, review_consensus as consensus
from app.services.review_metrics import location
from app.services.review_context import Context, snapshot


_slots = asyncio.Semaphore(settings.REVIEW_VERIFICATION_PARALLEL)


def eligible(owner):
    users = {s.strip().lower() for s in settings.REVIEW_VERIFICATION_USERS.split(",") if s.strip()}
    return settings.REVIEW_VERIFICATION_ENABLED and (not users or str(owner).lower() in users)


class BudgetReached(Exception):
    """No further model calls for this review."""


async def verifier(db, owner, key):
    row = await db.scalar(select(LLMProvider).where(
        LLMProvider.id == UUID(str(key)), LLMProvider.owner_id == owner,
    ))
    if not row or not row.model.strip() or not row.base_url.strip():
        raise HTTPException(422, "请选择本人已配置的复核模型")
    return provider_from_row(row)


async def prepare_options(db, owner, options: VerificationOptions) -> dict:
    if not eligible(owner):
        raise HTTPException(403, "此账号尚未开放跨模型复核")
    if options.debate and options.max_calls < 4:
        raise HTTPException(422, "单轮质证至少需要 4 次额外调用预算")
    if options.debate and not options.workspace_folder:
        raise HTTPException(422, "单轮质证需要指定工作区目录")
    secondary = await verifier(db, owner, options.provider_id)
    primary = await db.scalar(select(LLMProvider.model).where(
        LLMProvider.owner_id == owner, LLMProvider.is_active.is_(True),
    ))
    if secondary.model.casefold() == (primary or settings.LLM_MODEL).strip().casefold():
        raise HTTPException(422, "复核模型名称必须不同于主审模型")
    result = options.model_dump(mode="json")
    if options.workspace_folder:
        _, result["snapshot"] = await snapshot(db, owner, options.workspace_folder)
    return result


def reconcile(original: LLMReviewOutput, independent: LLMReviewOutput, diff="", models=("primary", "secondary")):

    """Retain dissenting findings from either side. Never vote away an issue."""
    output = original.model_copy(deep=True)
    remaining = list(independent.issues)
    records = []
    lines = consensus.changes(diff) if diff else {}

    def source(item, index):
        return {"model": models[index], "evidence": consensus.proof(item, lines),
                "severity": item.severity, "confidence": item.confidence,
                "manual": item.needs_manual_confirmation}

    for item in output.issues:
        # Identical coordinates alone do not establish identical consequences.
        match = next((i for i in remaining if location(i) == location(item)
                      and i.title.strip().casefold() == item.title.strip().casefold()), None)
        sources = [source(item, 0)]
        if match:
            sources.append(source(match, 1))
        agree = bool(match and match.severity == item.severity)
        if match:
            remaining.remove(match)
            levels = ("info", "low", "medium", "high", "critical")
            item.severity = max(item.severity, match.severity, key=levels.index)
            if match.confidence is not None:
                item.confidence = min(item.confidence if item.confidence is not None else 1, match.confidence)
        if not agree or (match and match.needs_manual_confirmation):
            item.needs_manual_confirmation = True
        records.append({"origin": "both" if match else "primary", "agreement": agree, "sources": sources})
    for item in remaining:
        output.issues.append(item.model_copy(update={"needs_manual_confirmation": True}))
        records.append({"origin": "secondary", "agreement": False, "sources": [source(item, 1)]})
    for item, row in zip(output.issues, records):
        row.update(category=item.category, title=item.title[:255], path=item.file_path[:512], line=item.line_number,
                   decision="manual" if item.needs_manual_confirmation else "confirmed")
    if remaining or original.verdict != independent.verdict or any(not r["agreement"] for r in records):
        output.score = min(original.score, independent.score)
        output.verdict = "request_changes" if (
            "request_changes" in (original.verdict, independent.verdict)
            or any(i.severity in ("high", "critical") for i in output.issues)
        ) else "comment"
    if any(not row["agreement"] for row in records):
        output.score = min(output.score, 69 if output.verdict == "request_changes" else 89)
        output.summary = f"两次审查共保留 {len(output.issues)} 项，存在分歧，请核对标记项。"
    return output, records


class Verification:
    """One job, one deadline. Usage is also logged by chat_structured."""

    def __init__(self, db, owner, review_id, options: dict, main: ProviderOverride | None):
        self.db, self.owner, self.review_id = db, owner, review_id
        self.main = main
        self.options = options
        self.trace = {"status": "pending", "steps": [], "items": [], "tokens": 0, "estimated_usd": 0}
        self.cost = Decimal(0)
        self.limit = options.get("max_calls", 5)
        self.token_limit = options.get("max_tokens", 18000)
        self.trace["policy"] = {k: options.get(k) for k in
                                ("max_calls", "max_tokens", "max_issues", "timeout_seconds", "debate")}

    def can_ask(self, reserve=1):
        return len(self.trace["steps"]) + reserve <= self.limit and self.trace["tokens"] < self.token_limit

    async def ask(self, stage, messages, schema, provider):
        if not self.can_ask():
            raise BudgetReached()
        started = time.monotonic()
        step = {"stage": stage, "model": provider.model if provider else settings.LLM_MODEL,
                "status": "incomplete"}
        self.trace["steps"].append(step)
        try:
            result = await llm.chat_structured(
                messages=messages, response_model=schema, provider_override=provider,
                fallback_fn=lambda: None, fallback_on_error=False, operation="code_review",
                user_id=self.owner, review_id=self.review_id, db=self.db, max_output_tokens=2400,
            )
            if result.is_fallback:
                raise ValueError("verification unavailable")
            self.cost += result.estimated_cost_usd
            self.trace["tokens"] += result.total_tokens
            self.trace["estimated_usd"] = float(self.cost)
            step.update(status="ok", tokens=result.total_tokens, estimated_usd=float(result.estimated_cost_usd))
            return result.data
        finally:
            step["duration_ms"] = int((time.monotonic() - started) * 1000)

    async def load_context(self, diff):
        folder = self.options.get("workspace_folder")
        if not folder:
            return None
        files, digest = await snapshot(self.db, self.owner, folder)
        if digest != self.options.get("snapshot"):
            self.trace["context"] = {"status": "changed"}
            return None
        context = await asyncio.to_thread(Context, files, diff)
        self.trace["context"] = {
            "status": "mismatch" if context.warnings else "ready", "snapshot": digest,
            "files": len(files), "changed_lines": len(context.changed),
            "syntax_errors": context.parse_errors[:10], "mismatched_files": context.warnings[:10],
        }
        return context

    async def arbitrate(self, output, diff, context):
        rows, audit = self.trace["items"], self.trace["audit"]
        # A shared blind spot has no issue to challenge. Explicitly look for one.
        if audit["sampled"] or (audit["flags"] and not any(r["flags"] for r in rows)):
            audit["probe"] = "incomplete"
            await consensus.probe(self, output, rows, diff, context)
        selected = debate.candidates(output, rows, sampled=audit["sampled"])
        for index, (item, row) in enumerate(selected):
            if index >= self.options.get("max_issues", 1) or not self.can_ask(3):
                if row.get("flags") or row.get("probe"):
                    debate.manual(item, row, "budget")
                else:
                    row["reason"] = "budget"
                continue
            try:
                await debate.bounded_review(self, context, item, row)
            except BudgetReached:
                debate.manual(item, row, "budget")
        await debate.associate(self, context, output, rows)
        if selected or any(r["decision"] == "merged" for r in rows):
            debate.finalize(output, rows)

    def unverified(self, first, status):
        # The user asked for independent verification. A missing comparison cannot
        # yield an automatic approval, even when the first reviewer found nothing.
        self.trace.update(status=status, primary_verdict=first.data.verdict)
        result = first.data.model_copy(deep=True)
        if result.verdict == "approve":
            result.verdict, result.score = "comment", min(result.score, 89)
        result.summary += " · 独立复核未完成，待人工确认。"
        for issue in result.issues:
            issue.needs_manual_confirmation = True
        return result

    async def run(self, first, diff, *, truncated=False, repo=None):
        if first.is_fallback:
            return self.unverified(first, "fallback")
        output = None
        try:
            if not eligible(self.owner):
                return self.unverified(first, "disabled")
            async with asyncio.timeout(self.options.get("timeout_seconds", 45)), _slots:
                self.peer = await verifier(self.db, self.owner, self.options["provider_id"])
                if self.peer.model.casefold() == first.model.strip().casefold():
                    return self.unverified(first, "same_model")
                policy = await consensus.policy(self.db, self.owner, repo, self.options)
                second = await self.ask("independent", build_code_review_messages(diff, diff_truncated=truncated),
                                        LLMReviewOutput, self.peer)
                models = [first.model, self.peer.model]
                verdicts = [first.data.verdict, second.verdict]
                output, rows = reconcile(first.data, second, diff, models)
                self.trace.update(items=rows, verdicts=verdicts)
                context = None if truncated else await self.load_context(diff)
                if truncated:
                    self.trace["context"] = {"status": "truncated"}
                enabled = self.options.get("debate", False)
                audit = consensus.audit(output, rows, diff, policy, models, verdicts, truncated, context, enabled)
                self.trace["audit"] = audit
                if enabled:
                    await self.arbitrate(output, diff, context)
                self.trace["status"] = "complete"
                return consensus.finish(output, audit)
        except LLMQuotaExceededError:
            self.trace["status"] = "quota"
        except TimeoutError:
            self.trace["status"] = "timeout"
        except Exception:
            self.trace["status"] = "unavailable"
        # A late timeout must not drop findings from the second reviewer or probe.
        if output is not None:
            for item, row in zip(output.issues, self.trace["items"]):
                debate.manual(item, row, "incomplete")
            if output.verdict == "approve":
                output.verdict, output.score = "comment", min(output.score, 89)
            output.summary = "复核未完成，已保留候选问题，待人工确认。"
            if "audit" in self.trace:
                self.trace["audit"]["needs_manual"] = True
            return output
        return self.unverified(first, self.trace["status"])
