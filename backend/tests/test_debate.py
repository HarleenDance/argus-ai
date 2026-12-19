from types import SimpleNamespace

import pytest

from app.services import debate as d, verification as v
from app.services.review_context import Context
from .test_review_context import FILES, DIFF
from .test_verification import report


@pytest.mark.asyncio
@pytest.mark.parametrize("stance,refs,expected", [
    ("withdrawn", [2], "withdrawn"), ("confirmed", [1], "confirmed"),
    ("withdrawn", [999], "manual"), ("manual", [1], "manual"),
])
async def test_grounded_decisions(stance, refs, expected):
    output, rows = v.reconcile(report(2), report())
    ctx = Context(FILES, DIFF)
    item = output.issues[0]
    rows[0]["anchor"] = ctx.anchor(item)
    history = []

    async def ask(stage, messages, schema, provider):
        history.append(stage)
        if stage == "challenge":
            return d.Challenge(questions=["Where is validation?"], terms=["send"])
        if stage == "evidence":
            return d.Rebuttal(stance=stance, citations=[1, 2], reason="sample")
        return d.Decision(stance=stance, citations=refs, reason="sample",
                          unresolved="business" if stance == "manual" else "none")

    await d.one_round(SimpleNamespace(ask=ask, peer=1, main=2), ctx, item, rows[0])
    assert history == ["challenge", "evidence", "decision"]
    assert rows[0]["decision"] == expected
    d.finalize(output, rows)
    assert (output.verdict == "approve") == (expected == "withdrawn")
    if expected == "manual":
        assert output.issues[0].needs_manual_confirmation


@pytest.mark.asyncio
async def test_no_new_code_stops_after_challenge():
    out, rows = v.reconcile(report(2), report())
    ctx = Context({"a.py": FILES["a.py"]}, DIFF)
    item = out.issues[0]
    rows[0]["anchor"] = ctx.anchor(item)

    async def ask(stage, *args):
        assert stage == "challenge"
        return d.Challenge(questions=["guard?"], terms=["guard"])
    await d.one_round(SimpleNamespace(ask=ask, peer=1), ctx, item, rows[0])
    assert rows[0]["reason"] == "no_new_evidence"
    assert len(d.candidates(out, rows)) == 1
    item.severity = "low"
    assert not d.candidates(out, rows)
