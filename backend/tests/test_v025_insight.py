"""v0.25.0 prompt self-evolution: failure aggregation, suggestions, adoption."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.client import llm
from app.models.knowledge import TeamKnowledge
from app.models.llm_usage import LLMUsageLog
from app.models.user import User
from tests.conftest import auth_headers, register_user


async def _user_id(db: AsyncSession, username: str) -> UUID:
    row = (await db.execute(select(User).where(User.username == username))).scalar_one()
    return row.id


def _failed_usage(user_id: UUID, operation: str, status: str, message: str) -> LLMUsageLog:
    return LLMUsageLog(
        user_id=user_id,
        operation=operation,
        model="test-model",
        prompt_tokens=10,
        completion_tokens=5,
        total_tokens=15,
        estimated_cost_usd=Decimal("0.000010"),
        latency_ms=30,
        status=status,
        is_fallback=status != "success",
        error_message=message,
    )


@pytest.mark.asyncio
async def test_generate_list_adopt_knowledge_and_isolation(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """Suggestion generation (fallback path), adoption into knowledge, isolation."""

    reg = await register_user(client, "insight_user", "insight@example.com", "Password123!")
    assert reg.status_code == 201
    headers = auth_headers(reg.json()["access_token"])
    user_id = await _user_id(db_session, "insight_user")

    # No failures yet -> 400.
    empty = await client.post("/api/insights/generate", headers=headers, json={"days": 14})
    assert empty.status_code == 400, empty.text

    # Seed failures: 2 errors + 1 fallback (a success log must be ignored).
    db_session.add_all(
        [
            _failed_usage(user_id, "code_review", "error", "ValidationError: field required"),
            _failed_usage(user_id, "code_review", "error", "LLM HTTP 502: upstream"),
            _failed_usage(user_id, "sdd_decompose", "fallback", "LLM HTTP 429"),
            _failed_usage(user_id, "chat", "success", ""),
        ]
    )
    await db_session.commit()

    # Generate via the deterministic fallback (no LLM key in tests).
    created = await client.post("/api/insights/generate", headers=headers, json={"days": 14})
    assert created.status_code == 201, created.text
    body = created.json()
    insight_id = body["id"]
    assert body["status"] == "pending"
    assert body["is_fallback"] is True
    assert body["model_used"] == "deterministic-fallback"
    assert "失败模式诊断" in body["suggestion_text"]
    assert "code_review" in body["suggestion_text"]
    digest_ops = [e["operation"] for e in body["failure_digest"]["operations"]]
    assert digest_ops == ["code_review", "sdd_decompose"]
    assert body["failure_digest"]["operations"][0]["error_count"] == 2
    assert "chat" not in digest_ops

    listed = await client.get("/api/insights", headers=headers)
    assert listed.status_code == 200
    assert listed.json()["total"] == 1

    # Adopt: the suggestion lands in the team knowledge base.
    adopt = await client.post(f"/api/insights/{insight_id}/adopt", headers=headers)
    assert adopt.status_code == 200, adopt.text
    adopt_body = adopt.json()
    assert adopt_body["insight"]["status"] == "adopted"
    assert adopt_body["insight"]["adopted_knowledge_id"] == adopt_body["knowledge_id"]
    assert "Prompt 优化建议" in adopt_body["knowledge_title"]

    knowledge_rows = list(
        (
            await db_session.execute(
                select(TeamKnowledge).where(TeamKnowledge.owner_id == user_id)
            )
        )
        .scalars()
        .all()
    )
    assert len(knowledge_rows) == 1
    entry = knowledge_rows[0]
    assert entry.source == "prompt_evolution"
    assert entry.k_type == "standard"
    assert entry.enabled is True
    assert entry.source_ref["insight_id"] == str(insight_id)
    assert "失败模式诊断" in entry.content

    # Double adopt is rejected.
    again = await client.post(f"/api/insights/{insight_id}/adopt", headers=headers)
    assert again.status_code == 404

    # Isolation: another user sees nothing and cannot adopt.
    reg2 = await register_user(client, "insight_intruder", "ins2@example.com", "Password123!")
    headers2 = auth_headers(reg2.json()["access_token"])
    other_list = await client.get("/api/insights", headers=headers2)
    assert other_list.json()["total"] == 0
    other_adopt = await client.post(f"/api/insights/{insight_id}/adopt", headers=headers2)
    assert other_adopt.status_code == 404

    # Adopted insights are kept for audit and cannot be deleted.
    delete_adopted = await client.delete(f"/api/insights/{insight_id}", headers=headers)
    assert delete_adopted.status_code == 404


@pytest.mark.asyncio
async def test_llm_path_dismiss_and_delete(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """LLM path (monkeypatched), dismiss flow, and deletion of pending insights."""

    reg = await register_user(client, "insight_llm", "insllm@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    user_id = await _user_id(db_session, "insight_llm")

    db_session.add(
        _failed_usage(user_id, "tdd_generate", "error", "ValueError: missing choices[0]")
    )
    await db_session.commit()

    captured: dict[str, object] = {}

    async def _fake_chat_text(*, messages, fallback_fn, **kwargs):
        captured["messages"] = messages
        captured["operation"] = kwargs.get("operation")
        return SimpleNamespace(
            content="## 失败模式诊断\nLLM 专属报告",
            model="gpt-insight-test",
            is_fallback=False,
        )

    monkeypatch.setattr(llm, "chat_text", _fake_chat_text)

    created = await client.post("/api/insights/generate", headers=headers, json={"days": 14})
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["is_fallback"] is False
    assert body["model_used"] == "gpt-insight-test"
    assert "LLM 专属报告" in body["suggestion_text"]
    assert captured["operation"] == "prompt_evolution"
    prompt_text = " ".join(str(m.get("content", "")) for m in captured["messages"])
    assert "tdd_generate" in prompt_text
    assert "missing choices[0]" in prompt_text

    insight_id = body["id"]

    # Dismiss keeps the row for audit.
    dismissed = await client.post(f"/api/insights/{insight_id}/dismiss", headers=headers)
    assert dismissed.status_code == 200
    assert dismissed.json()["status"] == "dismissed"

    # Pending/dismissed insights can be deleted.
    deleted = await client.delete(f"/api/insights/{insight_id}", headers=headers)
    assert deleted.status_code == 204
    after = await client.get("/api/insights", headers=headers)
    assert after.json()["total"] == 0

    # days bounds are validated.
    for bad_days in ("0", "91"):
        invalid = await client.post(
            "/api/insights/generate", headers=headers, json={"days": int(bad_days)}
        )
        assert invalid.status_code == 422
