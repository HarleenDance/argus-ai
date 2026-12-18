"""v0.26.0 inline Tab completion (Cursor-style ghost text) tests."""

from __future__ import annotations

import asyncio
from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy import select

from app.llm.client import LLMTextResult
from app.models.llm_usage import LLMUsageLog
from tests.conftest import auth_headers, register_user


@pytest.mark.asyncio
async def test_inline_complete_no_key_fallback_and_usage_log(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """No BYOK key -> 200 with empty ghost text, fallback usage log recorded."""
    reg = await register_user(client, "tabuser", "tabuser@example.com", "Passw0rd!123")
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    resp = await client.post(
        "/api/workspace/complete",
        json={
            "path": "src/app.py",
            "filename": "app.py",
            "language": "python",
            "prefix": "def greet(name):\n    return ",
            "suffix": "\n\nprint(greet('a'))",
        },
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["completion"] == ""
    assert body["is_fallback"] is True
    assert body["model"] == "deterministic-fallback"

    logs = (
        (await db_session.execute(select(LLMUsageLog).order_by(LLMUsageLog.created_at)))
        .scalars()
        .all()
    )
    tab_logs = [log for log in logs if log.operation == "inline_complete"]
    assert len(tab_logs) == 1
    assert tab_logs[0].status == "fallback"
    assert tab_logs[0].user_id is not None


@pytest.mark.asyncio
async def test_inline_complete_prompt_and_sanitization(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Monkeypatched LLM: operation/prompt assembly + fence stripping + cap."""
    captured: dict[str, Any] = {}

    async def fake_chat_text(
        *,
        messages: list[dict],
        fallback_fn: Any,
        operation: str,
        db: Any = None,
        user_id: Any = None,
        review_id: Any = None,
        issue_id: Any = None,
        temperature: float = 0.4,
    ) -> LLMTextResult:
        captured["messages"] = messages
        captured["operation"] = operation
        captured["fallback_fn"] = fallback_fn
        return LLMTextResult(
            content="```python\n    return f'hello {name}'\n```",
            model="test-model",
            prompt_tokens=10,
            completion_tokens=8,
            total_tokens=18,
            estimated_cost_usd=Decimal("0.000012"),
            latency_ms=42,
            is_fallback=False,
            status="success",
            error_message=None,
        )

    from app.api.routes import workspace as workspace_route

    # 实例属性风格 patch（与老测试一致）：类属性 patch 会被此前实例 patch
    # 撤销时写回实例 __dict__ 的绑定方法遮蔽，导致跨测试失败。
    monkeypatch.setattr(
        workspace_route.llm, "chat_text", fake_chat_text, raising=True
    )

    reg = await register_user(client, "tabuser2", "tabuser2@example.com", "Passw0rd!123")
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    resp = await client.post(
        "/api/workspace/complete",
        json={
            "path": "src/utils.py",
            "filename": "utils.py",
            "language": "python",
            "prefix": "def square(x):\n    return ",
            "suffix": "",
        },
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    # 围栏被剥离，只留内部补全
    assert body["completion"] == "    return f'hello {name}'"
    assert body["is_fallback"] is False
    assert body["model"] == "test-model"
    assert body["latency_ms"] == 42

    assert captured["operation"] == "inline_complete"
    user_prompt = captured["messages"][1]["content"]
    assert "<光标前的代码>" in user_prompt
    assert "def square(x):" in user_prompt
    assert "src/utils.py" in user_prompt
    system_prompt = captured["messages"][0]["content"]
    assert "行内补全引擎" in system_prompt

    # 复读输入的输出应被判为无效补全
    async def echo_chat_text(**kwargs: Any) -> LLMTextResult:
        return LLMTextResult(
            content="语言: python\n<光标前的代码>\ndef square(x):",
            model="test-model",
            prompt_tokens=1,
            completion_tokens=1,
            total_tokens=2,
            estimated_cost_usd=Decimal("0"),
            latency_ms=1,
            is_fallback=False,
            status="success",
            error_message=None,
        )

    monkeypatch.setattr(workspace_route.llm, "chat_text", echo_chat_text)
    resp2 = await client.post(
        "/api/workspace/complete",
        json={"language": "python", "prefix": "def square(x):", "suffix": ""},
        headers=headers,
    )
    assert resp2.status_code == 200
    assert resp2.json()["completion"] == ""

    # 超长输出截断到 800 字符
    async def long_chat_text(**kwargs: Any) -> LLMTextResult:
        return LLMTextResult(
            content="x" * 5000,
            model="test-model",
            prompt_tokens=1,
            completion_tokens=1,
            total_tokens=2,
            estimated_cost_usd=Decimal("0"),
            latency_ms=1,
            is_fallback=False,
            status="success",
            error_message=None,
        )

    monkeypatch.setattr(workspace_route.llm, "chat_text", long_chat_text)
    resp3 = await client.post(
        "/api/workspace/complete",
        json={"language": "python", "prefix": "def f():", "suffix": ""},
        headers=headers,
    )
    assert resp3.status_code == 200
    assert len(resp3.json()["completion"]) == 800


@pytest.mark.asyncio
async def test_inline_complete_validation(client: httpx.AsyncClient) -> None:
    """Null bytes and oversized payloads are rejected with 422."""
    reg = await register_user(client, "tabuser3", "tabuser3@example.com", "Passw0rd!123")
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    resp = await client.post(
        "/api/workspace/complete",
        json={"language": "python", "prefix": "bad\x00prefix", "suffix": ""},
        headers=headers,
    )
    assert resp.status_code == 422

    resp2 = await client.post(
        "/api/workspace/complete",
        json={"language": "python", "prefix": "x" * 20_001, "suffix": ""},
        headers=headers,
    )
    assert resp2.status_code == 422

    # 未认证拒绝
    resp3 = await client.post(
        "/api/workspace/complete",
        json={"language": "python", "prefix": "x", "suffix": ""},
    )
    assert resp3.status_code == 401
