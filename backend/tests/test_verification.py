from types import SimpleNamespace
from decimal import Decimal
from uuid import uuid4

import pytest

from app.schemas.review import LLMReviewOutput
from app.services import verification as v


def report(*lines):
    return LLMReviewOutput(verdict="request_changes" if lines else "approve", score=50 if lines else 99,
        summary="sample", issues=[dict(title="case", file_path="a.py", line_number=n,
        category="bug", severity="high", evidence_snippet="send(value)") for n in lines])


def result(data, model="first"):
    return SimpleNamespace(data=data, model=model, is_fallback=False,
                           estimated_cost_usd=Decimal("0.02"), total_tokens=25)


def test_preserve_both_sides_of_dispute():
    primary = report(2, 4)
    out, rows = v.reconcile(primary, report(2, 7))
    assert [r["origin"] for r in rows] == ["both", "primary", "secondary"]
    assert [i.needs_manual_confirmation for i in out.issues] == [False, True, True]
    assert not primary.issues[1].needs_manual_confirmation


@pytest.mark.asyncio
async def test_independent_failure_and_success(monkeypatch):
    async def peer(*args):
        return SimpleNamespace(model="second")

    async def ask(**kwargs):
        assert "private finding" not in str(kwargs["messages"])
        return result(report(2), "second")

    monkeypatch.setattr(v, "verifier", peer)
    monkeypatch.setattr(v.llm, "chat_structured", ask)
    session = v.Verification(None, uuid4(), uuid4(), {"provider_id": "id"}, None)
    first = result(report())
    first.data.summary = "private finding"
    out = await session.run(first, "diff")
    assert out.issues[0].needs_manual_confirmation and session.trace["tokens"] == 25

    async def fail(**kwargs):
        raise TimeoutError("no leak")
    monkeypatch.setattr(v.llm, "chat_structured", fail)
    session = v.Verification(None, uuid4(), uuid4(), {"provider_id": "id"}, None)
    failed = await session.run(first, "diff")
    assert failed.verdict == "comment" and "待人工确认" in failed.summary
    assert first.data.verdict == "approve" and session.trace["primary_verdict"] == "approve"
    assert session.trace["status"] == "timeout" and "no leak" not in str(session.trace)


def test_same_line_different_findings_and_severity():
    primary, other = report(2), report(2)
    primary.issues[0].severity = "low"
    other.issues[0].confidence = .3
    out, rows = v.reconcile(primary, other)
    assert not rows[0]["agreement"]
    assert out.issues[0].severity == "high" and out.issues[0].confidence == .3
    other.issues[0].title = "unrelated effect"
    out, rows = v.reconcile(primary, other)
    assert len(out.issues) == 2 and all(i.needs_manual_confirmation for i in out.issues)
