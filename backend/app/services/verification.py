"""Optional second opinion. The verifier never receives the first model's findings."""
from __future__ import annotations

import asyncio
import time
from decimal import Decimal
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select

from app.core.config import settings
from app.llm.client import ProviderOverride, llm, provider_from_row
from app.models.llm_provider import LLMProvider
from app.prompts.code_review import build_code_review_messages
from app.schemas.review import LLMReviewOutput, VerificationOptions
from app.services import debate
from app.services.review_metrics import location
from app.services.review_context import Context, snapshot


async def verifier(db, owner, key):
    row = await db.scalar(select(LLMProvider).where(
        LLMProvider.id == UUID(str(key)), LLMProvider.owner_id == owner,
    ))
    if not row or not row.model.strip() or not row.base_url.strip():
        raise HTTPException(422, "请选择本人已配置的复核模型")
    return provider_from_row(row)


async def prepare_options(db, owner, options: VerificationOptions) -> dict:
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


def reconcile(original: LLMReviewOutput, independent: LLMReviewOutput) -> tuple[LLMReviewOutput, list]:
    """Retain dissenting findings from either side. Never vote away an issue."""
    output = original.model_copy(deep=True)
    remaining = list(independent.issues)
    records = []
    for item in output.issues:
        match = next((i for i in remaining if location(i) == location(item)), None)
        if match:
            remaining.remove(match)
        agree = bool(match and match.severity == item.severity)
        if not agree or match.needs_manual_confirmation:
            item.needs_manual_confirmation = True
        records.append({"origin": "both" if match else "primary", "agreement": agree})
    for item in remaining:
        output.issues.append(item.model_copy(update={"needs_manual_confirmation": True}))
        records.append({"origin": "secondary", "agreement": False})
    for item, row in zip(output.issues, records):
        row.update(title=item.title[:255], path=item.file_path[:512], line=item.line_number,
                   decision="manual" if item.needs_manual_confirmation else "confirmed")
    if remaining or original.verdict != independent.verdict:
        output.score = min(original.score, independent.score)
        output.verdict = "request_changes" if (
            "request_changes" in (original.verdict, independent.verdict)
            or any(i.severity in ("high", "critical") for i in remaining)
        ) else "comment"
    if any(not row["agreement"] for row in records):
        output.summary += " · 两个模型有分歧，请核对标记项。"
    return output, records


class Verification:
    """One job, one deadline. Usage is also logged by chat_structured."""

    def __init__(self, db, owner, review_id, options: dict, main: ProviderOverride | None):
        self.db, self.owner, self.review_id = db, owner, review_id
        self.main = main
        self.options = options
        self.trace = {"status": "pending", "steps": [], "items": [], "tokens": 0, "estimated_usd": 0}
        self.cost = Decimal(0)

    def can_ask(self):
        return len(self.trace["steps"]) < 5

    async def ask(self, stage, messages, schema, provider):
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

    async def run(self, first, diff):
        if first.is_fallback:
            self.trace["status"] = "fallback"
            return first.data
        try:
            async with asyncio.timeout(45):
                self.peer = await verifier(self.db, self.owner, self.options["provider_id"])
                if self.peer.model.casefold() == first.model.strip().casefold():
                    self.trace["status"] = "same_model"
                    return first.data
                second = await self.ask("independent", build_code_review_messages(diff),
                                        LLMReviewOutput, self.peer)
                output, self.trace["items"] = reconcile(first.data, second)
                context = await self.load_context(diff)
                if context:
                    for item, row in zip(output.issues, self.trace["items"]):
                        row["anchor"] = context.anchor(item)
                self.trace.update(status="complete", verdicts=[first.data.verdict, second.verdict])
                if self.options.get("debate"):
                    selected = debate.candidates(output, self.trace["items"])
                    for item, row in selected[:1]:
                        await debate.one_round(self, context, item, row)
                    await debate.associate(self, context, output, self.trace["items"])
                    if selected or any(r["decision"] == "merged" for r in self.trace["items"]):
                        debate.finalize(output, self.trace["items"])
                return output
        except TimeoutError:
            self.trace["status"] = "timeout"
        except Exception:
            # Never put raw provider errors or request bodies in reports.
            self.trace["status"] = "unavailable"
        self.trace["items"] = []
        return first.data
