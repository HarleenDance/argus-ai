"""Chat agent-mode tests: tool-call protocol parsing and the tool result loop."""

from __future__ import annotations

from decimal import Decimal

import httpx
import pytest

from app.llm.agent_tools import parse_tool_call
from app.llm.client import LLMTextResult
from tests.conftest import auth_headers, register_user


async def _register_and_login(client: httpx.AsyncClient, username: str) -> dict:
    reg = await register_user(client, username, f"{username}@t.io", "secret123")
    assert reg.status_code == 201
    login = await client.post(
        "/api/auth/login",
        json={"username_or_email": username, "password": "secret123"},
    )
    assert login.status_code == 200
    return auth_headers(login.json()["access_token"])


def _text_result(content: str) -> LLMTextResult:
    return LLMTextResult(
        content=content,
        model="fake-model",
        prompt_tokens=10,
        completion_tokens=10,
        total_tokens=20,
        estimated_cost_usd=Decimal("0.000001"),
        latency_ms=5,
        is_fallback=False,
        status="success",
    )


# ---------------------------------------------------------------------------
# parse_tool_call unit tests
# ---------------------------------------------------------------------------


def test_parse_fenced_tool_call() -> None:
    text = "我先看一下这个文件。\n```json\n{\"tool\": \"read_file\", \"args\": {\"path\": \"src/app.py\"}}\n```\n"
    parsed = parse_tool_call(text)
    assert parsed is not None
    assert parsed.tool == "read_file"
    assert parsed.args == {"path": "src/app.py"}
    assert "```" not in parsed.cleaned_text
    assert "我先看一下这个文件。" in parsed.cleaned_text


def test_parse_bare_tool_call_with_braces_in_content() -> None:
    text = (
        '我建议改写该文件：\n'
        '{"tool": "write_file", "args": {"path": "src/main.py", "content": "def f():\\n    return {\'a\': 1}\\n"}}\n'
        "请确认后应用。"
    )
    parsed = parse_tool_call(text)
    assert parsed is not None
    assert parsed.tool == "write_file"
    assert parsed.args["path"] == "src/main.py"
    assert "{'a': 1}" in parsed.args["content"]
    assert "请确认后应用。" in parsed.cleaned_text
    assert '"tool"' not in parsed.cleaned_text


def test_parse_rejects_unknown_tool_and_bad_args() -> None:
    assert parse_tool_call('{"tool": "delete_file", "args": {"path": "x"}}') is None
    assert parse_tool_call('{"tool": "read_file", "args": {}}') is None
    assert parse_tool_call('{"tool": "run_command", "args": {"command": ""}}') is None
    assert parse_tool_call("plain answer without json") is None
    assert parse_tool_call("") is None


def test_parse_run_command() -> None:
    parsed = parse_tool_call('{"tool": "run_command", "args": {"command": "pytest -q"}}')
    assert parsed is not None
    assert parsed.tool == "run_command"
    assert parsed.args["command"] == "pytest -q"


# ---------------------------------------------------------------------------
# API: agent turn with scripted LLM replies
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_agent_roundtrip_read_then_final(client: httpx.AsyncClient, monkeypatch) -> None:
    headers = await _register_and_login(client, "agent_user1")
    session = (
        await client.post("/api/chat/sessions", headers=headers, json={"context_type": "general"})
    ).json()
    session_id = session["id"]

    replies = [
        _text_result('```json\n{"tool": "read_file", "args": {"path": "src/app.py"}}\n```'),
        _text_result("这个文件实现了一个入口函数，逻辑简洁，无需修改。"),
    ]
    calls: list[list[dict]] = []

    async def fake_chat_text(**kwargs):
        calls.append(kwargs["messages"])
        return replies.pop(0)

    monkeypatch.setattr("app.api.routes.chat.llm.chat_text", fake_chat_text)

    sent = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={
            "content": "帮我看看 src/app.py",
            "agent": True,
            "tools": ["read_file", "write_file"],
        },
    )
    assert sent.status_code == 200
    body = sent.json()
    assert body["agent_finished"] is False
    assert body["tool_call"] == {"tool": "read_file", "args": {"path": "src/app.py"}}
    assert "```" not in body["assistant_message"]["content"]
    assert body["assistant_message"]["tool_status"] == "pending"

    # Tool prompt injected into the model call.
    assert any("Agent tool protocol" in m["content"] for m in calls[0] if m["role"] == "system")

    fed = await client.post(
        f"/api/chat/sessions/{session_id}/tools/result",
        headers=headers,
        json={
            "assistant_message_id": body["assistant_message"]["id"],
            "tool": "read_file",
            "ok": True,
            "output": "def main():\n    print('hi')\n",
            "tools": ["read_file", "write_file"],
        },
    )
    assert fed.status_code == 200
    fed_body = fed.json()
    assert fed_body["agent_finished"] is True
    assert fed_body["tool_call"] is None
    assert "无需修改" in fed_body["assistant_message"]["content"]
    # The tool result was surfaced to the model as a user turn.
    assert any("[TOOL_RESULT]" in m["content"] for m in calls[1] if m["role"] == "user")

    detail = (await client.get(f"/api/chat/sessions/{session_id}", headers=headers)).json()
    roles = [m["role"] for m in detail["messages"]]
    assert "tool" in roles
    tool_msg = [m for m in detail["messages"] if m["role"] == "tool"][0]
    assert "print('hi')" in tool_msg["content"]

    # Double submit -> 409.
    again = await client.post(
        f"/api/chat/sessions/{session_id}/tools/result",
        headers=headers,
        json={
            "assistant_message_id": body["assistant_message"]["id"],
            "tool": "read_file",
            "ok": True,
            "output": "again",
        },
    )
    assert again.status_code == 409


@pytest.mark.asyncio
async def test_agent_tool_result_mismatch_and_cross_user(
    client: httpx.AsyncClient, monkeypatch
) -> None:
    headers_a = await _register_and_login(client, "agent_user2")
    session = (
        await client.post("/api/chat/sessions", headers=headers_a, json={"context_type": "general"})
    ).json()

    async def fake_chat_text(**kwargs):
        return _text_result('{"tool": "read_file", "args": {"path": "a.py"}}')

    monkeypatch.setattr("app.api.routes.chat.llm.chat_text", fake_chat_text)

    sent = await client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers_a,
        json={"content": "读一下 a.py", "agent": True, "tools": ["read_file"]},
    )
    assert sent.status_code == 200
    msg_id = sent.json()["assistant_message"]["id"]

    # Wrong tool name -> 409.
    wrong = await client.post(
        f"/api/chat/sessions/{session['id']}/tools/result",
        headers=headers_a,
        json={"assistant_message_id": msg_id, "tool": "run_command", "ok": True, "output": "x"},
    )
    assert wrong.status_code == 409

    # Another user cannot submit the result.
    headers_b = await _register_and_login(client, "agent_user3")
    foreign = await client.post(
        f"/api/chat/sessions/{session['id']}/tools/result",
        headers=headers_b,
        json={"assistant_message_id": msg_id, "tool": "read_file", "ok": True, "output": "x"},
    )
    assert foreign.status_code == 403


@pytest.mark.asyncio
async def test_agent_mode_off_keeps_tool_json_verbatim(
    client: httpx.AsyncClient, monkeypatch
) -> None:
    headers = await _register_and_login(client, "agent_user4")
    session = (
        await client.post("/api/chat/sessions", headers=headers, json={"context_type": "general"})
    ).json()

    raw = '示例 JSON：{"tool": "read_file", "args": {"path": "x.py"}}'

    async def fake_chat_text(**kwargs):
        return _text_result(raw)

    monkeypatch.setattr("app.api.routes.chat.llm.chat_text", fake_chat_text)

    sent = await client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={"content": "你好"},
    )
    assert sent.status_code == 200
    body = sent.json()
    assert body["agent_finished"] is True
    assert body["tool_call"] is None
    assert body["assistant_message"]["content"] == raw


@pytest.mark.asyncio
async def test_agent_fallback_reply_finishes_loop(client: httpx.AsyncClient, monkeypatch) -> None:
    headers = await _register_and_login(client, "agent_user5")
    session = (
        await client.post("/api/chat/sessions", headers=headers, json={"context_type": "general"})
    ).json()

    # No provider row and no API key -> deterministic fallback (never a tool call).
    monkeypatch.setattr("app.llm.client.settings.LLM_API_KEY", "")

    sent = await client.post(
        f"/api/chat/sessions/{session['id']}/messages",
        headers=headers,
        json={"content": "帮我分析项目", "agent": True, "tools": ["read_file", "write_file"]},
    )
    assert sent.status_code == 200
    body = sent.json()
    assert body["agent_finished"] is True
    assert body["tool_call"] is None
    assert body["assistant_message"]["is_fallback"] is True
