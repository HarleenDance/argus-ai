"""Check common omissions, grounded disagreement, bounded retries and feedback scope."""
from datetime import timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from app.db.base import utcnow
from app.models.review import Review
from app.services import debate, review_consensus as c, verification as v
from app.services.review_context import Context
from app.services.review_runner import wait_for_review_task
from .conftest import register_user, auth_headers
from .test_review_context import DIFF, FILES
from .test_verification import report, result


async def session(monkeypatch, first, second, *, rate=100, finding=None, ids=None, limit=5, enabled=True,
                  timeout=False, truncated=False):
    async def peer(*args):
        return SimpleNamespace(model="second")

    async def context(*args):
        return Context(FILES, DIFF)

    async def fake(**kwargs):
        schema = kwargs["response_model"]
        if schema == c.Probe:
            if timeout:
                raise TimeoutError("do not store")
            return result(c.Probe(checked_ids=ids or [1], observation="checked", finding=finding))
        if schema == debate.Challenge:
            return result(debate.Challenge(questions=["guard?"], terms=["send"]))
        if schema == debate.Rebuttal:
            return result(debate.Rebuttal(stance="confirmed", citations=[1], reason="ok"))
        if schema == debate.Decision:
            return result(debate.Decision(stance="confirmed", citations=[1], reason="ok", unresolved="none"))
        return result(second)

    monkeypatch.setattr(v, "verifier", peer)
    monkeypatch.setattr(v.llm, "chat_structured", fake)
    job = v.Verification(None, uuid4(), uuid4(), dict(provider_id="id", debate=enabled,
                         max_calls=limit, sample_percent=rate), None)
    monkeypatch.setattr(job, "load_context", context)
    output = await job.run(result(first), DIFF, truncated=truncated)
    return output, job.trace


@pytest.mark.asyncio
async def test_empty_not_perfect_or_immune(monkeypatch):
    out, trace = await session(monkeypatch, report(), report(), finding=report(2).issues[0])
    audit = trace["audit"]
    assert audit["agreement"] is None and audit["total"] == 0
    assert audit["route"] == "sampled" and audit["probe"] == "lead"
    assert [s["stage"] for s in trace["steps"]] == ["independent", "probe", "challenge", "evidence", "decision"]
    assert out.verdict == "request_changes" and out.issues[0].line_number == 2
    assert trace["items"][0]["origin"] == "probe"
    assert "a.py:2" in str(c.markdown(trace, None))


@pytest.mark.asyncio
@pytest.mark.parametrize("roll,route", [(9, "sampled"), (10, "recorded")])
async def test_sampling_boundary_logged(monkeypatch, roll, route):
    monkeypatch.setattr(c.secrets, "randbelow", lambda n: roll)
    out, trace = await session(monkeypatch, report(), report(), rate=10)
    assert trace["audit"]["route"] == route and trace["audit"]["draw"] == roll
    assert trace["audit"]["agreement"] is None and "共同漏报" in out.summary
    assert out.verdict == "approve"
    assert len(trace["steps"]) == (2 if roll == 9 else 1)


@pytest.mark.asyncio
async def test_unverified_probe_cannot_pass(monkeypatch):
    for kwargs in (dict(ids=[42]), dict(finding=report(99).issues[0]), dict(timeout=True),
                   dict(limit=1), dict(truncated=True)):
        out, trace = await session(monkeypatch, report(), report(), **kwargs)
        assert trace["audit"]["needs_manual"] and out.verdict == "comment" and not out.issues
        assert "do not store" not in str(trace)


@pytest.mark.asyncio
async def test_same_title_is_not_evidence(monkeypatch):
    other = report(2)
    other.issues[0].evidence_snippet = "not here"
    out, trace = await session(monkeypatch, report(2), other, enabled=False)
    row = trace["items"][0]
    assert row["sources"][0]["evidence"]["line"] == 2
    assert row["sources"][1]["evidence"] is None and row["reason"] == "unsupported"
    assert trace["audit"]["agreement"] == 0 and trace["audit"]["route"] == "disputed"
    assert len(trace["steps"]) == 1 and out.issues[0].needs_manual_confirmation


@pytest.mark.asyncio
async def test_eligible_reports_respect_zero_and_disabled(monkeypatch):
    for opts in (dict(rate=0), dict(enabled=False)):
        out, trace = await session(monkeypatch, report(2), report(2), **opts)
        assert trace["audit"]["route"] == "recorded" and trace["audit"]["agreement"] == 1
        assert trace["audit"]["draw"] is None and len(trace["steps"]) == 1
        assert out.verdict == "request_changes"  # consensus about a defect is not approval


@pytest.mark.asyncio
async def test_second_lookup_changes_target_or_stops(monkeypatch):
    item = report(2).issues[0]
    ctx = Context({"a.py": FILES["a.py"], "b.py": "def different(num):\n    run(num)"}, DIFF)
    for can_retry, new_term, expected in [(True, True, "verified"), (True, False, "no_new_evidence"),
                                           (False, False, "no_new_evidence")]:
        row = {"anchor": ctx.anchor(item)}
        calls = []

        async def ask(stage, messages, schema, provider):
            calls.append(stage)
            if stage == "challenge":
                if len(calls) == 2:
                    assert "previous" in str(messages)
                return schema(questions=["new?"], terms=["different" if len(calls) > 1 and new_term else "absent"])
            if stage == "evidence":
                return schema(stance="confirmed", citations=[1], reason="ok")
            return schema(stance="confirmed", citations=[1], reason="ok", unresolved="none")

        job = SimpleNamespace(can_ask=lambda n: can_retry, ask=ask, peer=1, main=2)
        await debate.bounded_review(job, ctx, item, row)
        assert row["reason"] == expected
        assert calls.count("challenge") == (2 if can_retry else 1)
        if expected != "verified":
            assert "decision" not in calls and row["decision"] == "manual"


@pytest.mark.asyncio
async def test_miss_tightens_only_same_owners_repo_and_can_be_undone(client, db_session):
    reg = await register_user(client, "audit_user", "au@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    other = await register_user(client, "audit_else", "other@example.com", "Password123!")
    create = await client.post("/api/reviews", headers=headers, json={"raw_diff": DIFF, "repo_name": "org/demo"})
    key = UUID(create.json()["id"])
    await wait_for_review_task(key)
    review = await db_session.get(Review, key)
    endpoint = f"/api/reviews/{key}/missed-issue"
    denied = await client.put(endpoint, headers=auth_headers(other.json()["access_token"]), json={"missed": True})
    assert denied.status_code == 404
    first = await client.put(endpoint, headers=headers, json={"missed": True})
    assert first.status_code == 200 and first.json()["missed_issue_at"]
    repeated = await client.put(endpoint, headers=headers, json={"missed": True})
    assert first.json() == repeated.json()

    async def read(owner=review.owner_id, repo="ORG/DEMO", sample=10):
        return await c.policy(db_session, owner, repo, {"debate": True, "sample_percent": sample})

    strict = await read()
    assert strict["confidence_floor"] == .85 and strict["sample_percent"] == 30
    assert not (await read(repo="org/demo2"))["feedback_active"]
    assert not (await read(owner=uuid4()))["feedback_active"]
    assert (await read(sample=0))["sample_percent"] == 0
    assert (await read(sample=100))["sample_percent"] == 100
    assert (await client.put(endpoint, headers=headers, json={"missed": False})).status_code == 200
    assert (await read())["confidence_floor"] == .7
    review.missed_issue_at = utcnow() - timedelta(days=31)
    await db_session.commit()
    assert not (await read())["feedback_active"]


@pytest.mark.asyncio
async def test_unrelated_source_never_reaches_decision():
    ctx = Context({"a.py": FILES["a.py"], "b.py": "def other(value):\n    return value"}, DIFF)
    item = report(2).issues[0]
    row = {"anchor": ctx.anchor(item)}

    async def ask(stage, messages, schema, provider):
        if stage == "challenge":
            return schema(questions=["related?"], terms=["other"])
        assert stage == "evidence"
        return schema(stance="withdrawn", citations=[1], reason="unrelated")
    await debate.one_round(SimpleNamespace(ask=ask, peer=1, main=2), ctx, item, row)
    assert row["reason"] == "insufficient"
