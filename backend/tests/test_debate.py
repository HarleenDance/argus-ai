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
    assert history == (["challenge", "evidence"] if stance == "manual" else ["challenge", "evidence", "decision"])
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
    assert d.candidates(out, rows) == [(item, rows[0])]  # low severity still needs review


@pytest.mark.asyncio
@pytest.mark.parametrize("action,cites,link", [
    ("merge", [1, 2, 3], True), ("link", [1, 2, 3], True),
    ("separate", [1, 2], False), ("link", [1, 2, 90], False),
])
async def test_distinct_impact_never_removed(action, cites, link):
    ctx = Context(FILES, DIFF)
    output, rows = v.reconcile(report(2, 2, 2), report(2, 2, 2))
    output.issues[2].description = "separate impact"
    for i, row in zip(output.issues, rows):
        row["anchor"] = ctx.anchor(i)

    async def ask(stage, *args):
        assert stage == "relation"
        return d.Relation(action=action, citations=cites, reason="context")

    await d.associate(SimpleNamespace(ask=ask, can_ask=lambda: True, peer=1), ctx, output, rows)
    d.finalize(output, rows)
    assert len(output.issues) == 2 and rows[1]["merged_into"] == 0
    assert bool(rows[2].get("related")) == link


@pytest.mark.asyncio
async def test_cross_file_link_retains_both():
    ctx = Context(FILES, DIFF)
    output, rows = v.reconcile(report(2, 4), report())
    output.issues[1].file_path = "b.py"
    rows[0]["anchor"] = ctx.anchor(output.issues[0])
    rows[1]["anchor"] = ctx.cite("b.py", 1, "change")

    async def ask(*args):
        return d.Relation(action="merge", citations=[1, 2, 3], reason="connected")
    await d.associate(SimpleNamespace(ask=ask, can_ask=lambda: True, peer=1), ctx, output, rows)
    assert rows[0]["related"] == [1] and rows[1]["related"] == [0]
    assert len(output.issues) == 2
