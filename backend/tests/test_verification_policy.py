from decimal import Decimal
from uuid import UUID, uuid4
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.core.config import settings
from app.schemas.review import VerificationOptions
from app.services import verification as v, debate, review_metrics
from app.services.review_runner import wait_for_review_task
from .conftest import register_user, auth_headers
from .test_review_context import DIFF, FILES
from .test_verification import report, result


def test_limits_and_rollout(monkeypatch):
    owner = uuid4()
    monkeypatch.setattr(settings, "REVIEW_VERIFICATION_USERS", str(owner))
    assert v.eligible(owner) and not v.eligible(uuid4())
    monkeypatch.setattr(settings, "REVIEW_VERIFICATION_ENABLED", False)
    assert not v.eligible(owner)
    for field, value in (("max_calls", 9), ("max_tokens", 999), ("max_issues", 3),
                         ("timeout_seconds", 0), ("surprise", 1)):
        with pytest.raises(ValidationError):
            VerificationOptions(provider_id=owner, **{field: value})
    job = v.Verification(None, owner, None, {"max_calls": 4, "max_tokens": 1000}, None)
    job.trace["steps"] = [{}, {}]
    assert job.can_ask() and not job.can_ask(3)
    job.trace["tokens"] = 1000
    assert not job.can_ask()


def test_pairs_exclude_fallback_and_abstentions():
    trace = {"items": [dict(reason="business"), dict(reason="verified", decision="withdrawn",
                        category="bug", path="a.py", line=2)]}
    assert review_metrics.decisions(trace, report(2)) == {"correct_decisions": 0, "decisions": 1}
    rows = [{"paired": True, "verification_status": "timeout"}, {"paired": True, "is_fallback": True}]
    assert review_metrics.paired(rows)["excluded"] == 2


@pytest.mark.asyncio
async def test_api_pair_and_model_isolation(client, monkeypatch):
    async def account(name):
        reg = await register_user(client, name, name + "@example.com", "Password123!")
        return auth_headers(reg.json()["access_token"])

    owner, other = await account("dual_user"), await account("separate_user")

    async def post(path, data, headers=owner, expected=201):
        response = await client.post("/api/" + path, json=data, headers=headers)
        assert response.status_code == expected, response.text[:250]
        return response.json()

    for name, active in [("alpha", True), ("beta", False)]:
        peer = await post("llm-providers", dict(name=name, model=name,
                          is_active=active, base_url="https://model.invalid/v1", api_key="test-only"))
    opt = {"provider_id": peer["id"], "workspace_folder": "sample", "debate": True}
    submission = {"raw_diff": DIFF, "verification": opt}
    await post("reviews", submission, other, 422)
    await post("reviews", {**submission, "verification": {**opt, "max_calls": 2}}, expected=422)
    calls = []

    async def fake(**kwargs):
        model = kwargs["provider_override"].model
        calls.append(model)
        schema = kwargs["response_model"]
        if schema == debate.Challenge:
            data = schema(questions=["guard?"], terms=["send"])
        elif schema == debate.Rebuttal:
            data = schema(stance="withdrawn", citations=[2], reason="guard")
        elif schema == debate.Decision:
            data = schema(stance="withdrawn", citations=[2], reason="guard", unresolved="none")
        else:
            data = report(2) if model == "alpha" else report()
        return SimpleNamespace(**vars(result(data, model)), prompt_tokens=15, completion_tokens=10,
                               latency_ms=1, status="success", error_message=None)

    monkeypatch.setattr(v.llm, "chat_structured", fake)
    monkeypatch.setattr(settings, "LLM_EMBEDDING_MODEL", "")
    for path, content in FILES.items():
        await post("workspace/files", dict(filename=path, path="sample", content=content))
    created = await post("reviews", submission)
    await wait_for_review_task(UUID(created["id"]))
    response = await client.get("/api/reviews/" + created["id"], headers=owner)
    assert "test-only" not in response.text
    record = response.json()
    assert not record["issues"] and record["verification_trace"]["items"][0]["decision"] == "withdrawn"
    assert record["total_tokens"] == 125 and Decimal(str(record["estimated_cost_usd"])) == Decimal("0.1")
    assert calls == ["alpha", "beta", "beta", "alpha", "beta"]
    cases = (await client.get("/api/eval/cases", headers=owner)).json()["items"]
    case_id = cases[0]["id"]
    confirm = await client.patch(f"/api/eval/cases/{case_id}/confirm", headers=owner,
        json={"confirmed": True, "reviewed_output": report().model_dump()})
    assert confirm.status_code == 200
    arena = await post("eval/runs", {"pipeline": "review", "verification": opt})
    assert len(calls) == 10
    comparison = arena["comparison"]
    assert comparison["before"]["false_alarm_rate"] == 1
    assert comparison["after"]["false_alarm_rate"] == 0
    assert comparison["after"]["verification_accuracy"] == 1
    assert comparison["after"]["tokens"] == 125
    assert comparison["before"]["tokens"] == 25
    assert comparison["excluded"] == 0

    # Re-run never reuses an earlier opt-in or silently re-sends code to the peer.
    retried = await client.post("/api/reviews/" + created["id"] + "/rerun", headers=owner)
    assert retried.status_code == 200
    await wait_for_review_task(UUID(created["id"]))
    assert len(calls) == 11 and calls[-1] == "alpha"
    retry_record = (await client.get("/api/reviews/" + created["id"], headers=owner)).json()
    assert not retry_record["verification_trace"] and retry_record["total_tokens"] == 25
