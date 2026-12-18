"""v0.26.0 project rules AGENTS.md (Cursor parity) tests.

Covers: the GET /project-rules endpoint, auto-injection into chat / SDD
decomposition / TDD test generation / Tab inline completion, root-only
resolution, blank-content tolerance, and per-user isolation.

All LLM patches use the instance-attribute style (``monkeypatch.setattr(llm,
...)`` with ``self``-less fakes) shared by the legacy tests: class-attribute
patches get shadowed by bound methods that earlier instance patches leave in
the singleton's ``__dict__`` after undo.
"""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from app.llm.client import llm
from app.llm.client import LLMTextResult
from app.prompts.sdd_decompose import LLMDecomposeOutput, build_decompose_messages
from app.prompts.tdd_generate import build_code_gen_messages, build_test_gen_messages
from tests.conftest import auth_headers, register_user

_RULES_CONTENT = (
    "# 项目规则\n"
    "- 所有函数使用 snake_case 命名\n"
    "- 禁止使用 print，统一走 logger\n"
    "- 测试必须覆盖边界值\n"
)


async def _create_file(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    *,
    filename: str,
    path: str = "",
    content: str,
) -> dict[str, Any]:
    resp = await client.post(
        "/api/workspace/files",
        json={"filename": filename, "path": path, "language": "markdown", "content": content},
        headers=headers,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _fake_chat_text(captured: dict[str, Any]):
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
        captured.setdefault("messages", []).append(messages)
        return LLMTextResult(
            content="按规则回复。",
            model="test-model",
            prompt_tokens=10,
            completion_tokens=5,
            total_tokens=15,
            estimated_cost_usd=Decimal("0.000010"),
            latency_ms=12,
            is_fallback=False,
            status="success",
            error_message=None,
        )

    return fake_chat_text


@pytest.mark.asyncio
async def test_project_rules_endpoint_chat_injection_and_isolation(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """GET endpoint + chat injection; root-only; blank tolerated; isolated."""
    captured: dict[str, Any] = {}
    monkeypatch.setattr(llm, "chat_text", _fake_chat_text(captured))

    reg = await register_user(client, "pruser", "pruser@example.com", "Passw0rd!123")
    headers = auth_headers(reg.json()["access_token"])

    # 无规则文件：GET 返回 content=None；chat 不注入
    resp = await client.get("/api/workspace/project-rules", headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["filename"] == "AGENTS.md"
    assert body["content"] is None
    assert body["injected_chars"] is None

    session_resp = await client.post(
        "/api/chat/sessions", json={"title": "rules chat"}, headers=headers
    )
    session_id = session_resp.json()["id"]
    await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        json={"content": "普通问题"},
        headers=headers,
    )
    assert not [
        m for m in captured["messages"][0]
        if m["role"] == "system" and "AGENTS.md" in m["content"]
    ]

    # 创建根 AGENTS.md：GET 返回全文，chat 自动注入
    await _create_file(
        client, headers, filename="AGENTS.md", path="", content=_RULES_CONTENT
    )
    resp2 = await client.get("/api/workspace/project-rules", headers=headers)
    assert resp2.status_code == 200
    assert resp2.json()["content"] == _RULES_CONTENT.strip()
    assert resp2.json()["injected_chars"] == len(_RULES_CONTENT.strip())

    await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        json={"content": "再问一个问题"},
        headers=headers,
    )
    sent = captured["messages"][1]
    rule_blocks = [
        m for m in sent if m["role"] == "system" and "AGENTS.md" in m["content"]
    ]
    assert len(rule_blocks) == 1
    assert "snake_case" in rule_blocks[0]["content"]
    assert "统一走 logger" in rule_blocks[0]["content"]

    # 用户隔离：B 无规则文件，不注入
    reg_b = await register_user(client, "pruserb", "pruserb@example.com", "Passw0rd!123")
    headers_b = auth_headers(reg_b.json()["access_token"])
    resp_b = await client.get("/api/workspace/project-rules", headers=headers_b)
    assert resp_b.json()["content"] is None

    # 非根目录的 AGENTS.md 不生效（path="docs"）
    reg_c = await register_user(client, "pruserc", "pruserc@example.com", "Passw0rd!123")
    headers_c = auth_headers(reg_c.json()["access_token"])
    await _create_file(
        client, headers_c, filename="AGENTS.md", path="docs", content="nested rules"
    )
    resp_c = await client.get("/api/workspace/project-rules", headers=headers_c)
    assert resp_c.json()["content"] is None

    # 空内容的根 AGENTS.md 视为无规则
    await _create_file(
        client, headers_c, filename="AGENTS.md", path="", content="   \n  "
    )
    resp_c2 = await client.get("/api/workspace/project-rules", headers=headers_c)
    assert resp_c2.json()["content"] is None

    # 匿名访问拒绝
    resp_anon = await client.get("/api/workspace/project-rules")
    assert resp_anon.status_code == 401


@pytest.mark.asyncio
async def test_project_rules_inline_complete_and_builders(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AGENTS.md flows into Tab completion prompts and TDD/SDD builders."""
    captured: dict[str, Any] = {}
    monkeypatch.setattr(llm, "chat_text", _fake_chat_text(captured))

    reg = await register_user(client, "pruser2", "pruser2@example.com", "Passw0rd!123")
    headers = auth_headers(reg.json()["access_token"])
    await _create_file(
        client, headers, filename="AGENTS.md", path="", content=_RULES_CONTENT
    )

    # 行内补全：system prompt 注入规则块
    resp = await client.post(
        "/api/workspace/complete",
        json={"language": "python", "prefix": "def calc(x):", "suffix": ""},
        headers=headers,
    )
    assert resp.status_code == 200
    system = captured["messages"][0][0]["content"]
    assert "AGENTS.md" in system
    assert "snake_case" in system

    # TDD/SDD builder 函数级注入
    msgs = build_test_gen_messages(
        task_title="t", task_description="d", acceptance_criteria=["c"],
        language="python", requirement_title="r", project_rules=_RULES_CONTENT,
    )
    assert "AGENTS.md" in msgs[0]["content"]
    assert "snake_case" in msgs[0]["content"]

    msgs_impl = build_code_gen_messages(
        task_title="t", task_description="d", acceptance_criteria=["c"],
        language="python", requirement_title="r", test_code="pass",
        project_rules=_RULES_CONTENT,
    )
    assert "AGENTS.md" in msgs_impl[0]["content"]

    msgs_dec = build_decompose_messages(
        title="t", description="d", language="python", priority="medium",
        project_rules=_RULES_CONTENT,
    )
    assert "AGENTS.md" in msgs_dec[0]["content"]

    # 不传规则时 builder 输出不含规则块（默认关闭）
    msgs_plain = build_test_gen_messages(
        task_title="t", task_description="d", acceptance_criteria=["c"],
        language="python", requirement_title="r",
    )
    assert "AGENTS.md" not in msgs_plain[0]["content"]


@pytest.mark.asyncio
async def test_project_rules_decompose_injection(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """SDD decomposition API level: AGENTS.md reaches the structured prompt."""

    async def _no_embed(texts, **kwargs):
        return None

    monkeypatch.setattr(llm, "embed_texts", _no_embed)

    captured_systems: list[str] = []

    async def _fake_chat_structured(*, messages, response_model, **kwargs):
        captured_systems.append(messages[0]["content"] if messages else "")
        return SimpleNamespace(
            data=response_model(
                tasks=[],
                notes="decomposed under project rules",
            )
        )

    monkeypatch.setattr(llm, "chat_structured", _fake_chat_structured)

    reg = await register_user(client, "pruser3", "pruser3@example.com", "Passw0rd!123")
    headers = auth_headers(reg.json()["access_token"])
    await _create_file(
        client, headers, filename="AGENTS.md", path="", content=_RULES_CONTENT
    )

    created = await client.post(
        "/api/requirements",
        headers=headers,
        json={"title": "规则注入验证需求", "description": "验证 AGENTS.md 注入分解"},
    )
    assert created.status_code == 201, created.text
    req_id = created.json()["id"]

    decomposed = await client.post(f"/api/requirements/{req_id}/decompose", headers=headers)
    assert decomposed.status_code == 200, decomposed.text
    assert captured_systems, "chat_structured was never invoked"
    assert "AGENTS.md" in captured_systems[0]
    assert "snake_case" in captured_systems[0]
