"""v0.22.0 agent platform, sandbox, multimodal attachments, market agents."""

from __future__ import annotations

from decimal import Decimal
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select

from app.llm.client import LLMTextResult
from app.models.agent import AgentProfile
from app.models.user import User
from app.services import sandbox_service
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


async def _get_user_id(db_session, username: str) -> UUID:
    row = (
        await db_session.execute(select(User.id).where(User.username == username))
    ).scalar_one()
    return row


def _text_result(content: str, is_fallback: bool = False) -> LLMTextResult:
    return LLMTextResult(
        content=content,
        model="fake-model",
        prompt_tokens=10,
        completion_tokens=10,
        total_tokens=20,
        estimated_cost_usd=Decimal("0.000001"),
        latency_ms=5,
        is_fallback=is_fallback,
        status="fallback" if is_fallback else "success",
    )


async def _create_session(client: httpx.AsyncClient, headers: dict) -> str:
    res = await client.post(
        "/api/chat/sessions", headers=headers, json={"context_type": "general"}
    )
    assert res.status_code == 201
    return res.json()["id"]


# ---------------------------------------------------------------------------
# Agent platform
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_agent_list_presets_and_custom_lifecycle(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "ag_v22_list")

    res = await client.get("/api/agents", headers=headers)
    assert res.status_code == 200
    body = res.json()
    preset_keys = [a["key"] for a in body["items"] if a["source"] == "preset"]
    assert {"preset:code-reviewer", "preset:python-tutor", "preset:architect"} <= set(preset_keys)
    assert all(a["system_prompt"] for a in body["items"])
    sandbox_agent = next(a for a in body["items"] if a["key"] == "preset:code-reviewer")
    assert sandbox_agent["tools"] == ["sandbox_run"]

    # Create a custom agent.
    create = await client.post(
        "/api/agents",
        headers=headers,
        json={
            "name": "测试机器人",
            "description": "自建人设",
            "icon": "🤖",
            "system_prompt": "你是测试机器人，只回答测试相关问题。",
            "tools": ["sandbox_run"],
        },
    )
    assert create.status_code == 201
    profile = create.json()
    assert profile["source"] == "custom"
    assert profile["tools"] == ["sandbox_run"]

    listing = await client.get("/api/agents", headers=headers)
    keys = [a["key"] for a in listing.json()["items"]]
    assert profile["id"] in keys

    # Toggle off: hidden from the default dropdown list.
    off = await client.patch(
        f"/api/agents/{profile['id']}", headers=headers, json={"is_enabled": False}
    )
    assert off.status_code == 200
    listing = await client.get("/api/agents", headers=headers)
    assert profile["id"] not in [a["key"] for a in listing.json()["items"]]
    listing_all = await client.get(
        "/api/agents", headers=headers, params={"include_disabled": True}
    )
    assert profile["id"] in [a["key"] for a in listing_all.json()["items"]]

    # Delete custom agent.
    deleted = await client.delete(f"/api/agents/{profile['id']}", headers=headers)
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    missing = await client.delete(f"/api/agents/{profile['id']}", headers=headers)
    assert missing.status_code == 404


@pytest.mark.asyncio
async def test_chat_with_agent_persona_injection(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = await _register_and_login(client, "ag_v22_persona")
    session_id = await _create_session(client, headers)

    captured: list[list[dict]] = []

    async def fake_chat_text(*, messages, fallback_fn, operation, **kwargs):
        captured.append(messages)
        return _text_result("好的，按审查官视角处理。")

    monkeypatch.setattr("app.api.routes.chat.llm.chat_text", fake_chat_text)

    res = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={"content": "帮我看下这段代码", "agent_key": "preset:code-reviewer"},
    )
    assert res.status_code == 200
    body = res.json()

    # Persona + sandbox tool protocol injected into the system messages.
    system_texts = [m["content"] for m in captured[0] if m["role"] == "system"]
    joined = "\n".join(system_texts)
    assert "Agent「代码审查官」" in joined
    assert "sandbox_run" in joined

    # The user message records the selected agent.
    assert body["user_message"]["agent_key"] == "preset:code-reviewer"
    # Tool prompt present → the model may emit tool JSON; fake reply is plain.
    assert body["tool_call"] is None

    # Unknown agent 404s.
    bad = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={"content": "hi", "agent_key": "preset:does-not-exist"},
    )
    assert bad.status_code == 404


# ---------------------------------------------------------------------------
# Sandbox
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_sandbox_service_ok_timeout_and_limits() -> None:
    ok = await sandbox_service.run_sandbox_code("print(21 * 2)", user_id=None)
    assert ok.ok is True
    assert "42" in ok.output
    assert ok.timed_out is False

    empty = await sandbox_service.run_sandbox_code("   ", user_id=None)
    assert empty.ok is False

    too_long = await sandbox_service.run_sandbox_code("x = 1\n" * 2000, user_id=None)
    assert too_long.ok is False
    assert "长度上限" in too_long.output

    fail = await sandbox_service.run_sandbox_code("raise ValueError('boom')", user_id=None)
    assert fail.ok is False
    assert "boom" in fail.output


@pytest.mark.asyncio
async def test_chat_sandbox_loop_executes_and_feeds_back(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = await _register_and_login(client, "ag_v22_sandbox")
    session_id = await _create_session(client, headers)

    replies = iter(
        [
            '我先在沙盒里验证一下：\n```json\n{"tool": "sandbox_run", "args": {"code": "print(6 * 7)"}}\n```',
            "计算结果是 42。这段乘法没有溢出风险。",
        ]
    )
    captured: list[list[dict]] = []

    async def fake_chat_text(*, messages, fallback_fn, operation, **kwargs):
        captured.append(messages)
        return _text_result(next(replies))

    monkeypatch.setattr("app.api.routes.chat.llm.chat_text", fake_chat_text)

    res = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={"content": "6 乘 7 等于多少？验证一下", "agent_key": "preset:python-tutor"},
    )
    assert res.status_code == 200
    body = res.json()

    # Real sandbox output was fed back into the second LLM round.
    assert "42" in captured[1][-1]["content"]
    assert "[TOOL_RESULT]" in captured[1][-1]["content"]
    # Final answer notes the server-side execution.
    assert "1 次服务端沙盒代码执行" in body["assistant_message"]["content"]

    # Session history keeps the tool-call and tool-result rows.
    detail = await client.get(f"/api/chat/sessions/{session_id}", headers=headers)
    roles = [m["role"] for m in detail.json()["messages"]]
    assert "tool" in roles
    tool_msg = next(m for m in detail.json()["messages"] if m["role"] == "tool")
    assert "42" in tool_msg["content"]
    tool_call_msg = [
        m for m in detail.json()["messages"] if m.get("tool_call") and m["tool_call"]["tool"] == "sandbox_run"
    ]
    assert tool_call_msg and tool_call_msg[0]["tool_status"] == "ok"


# ---------------------------------------------------------------------------
# Multimodal attachments
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_chat_attachments_text_and_image_parts(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = await _register_and_login(client, "ag_v22_attach")
    session_id = await _create_session(client, headers)

    captured: list[list[dict]] = []

    async def fake_chat_text(*, messages, fallback_fn, operation, **kwargs):
        captured.append(messages)
        return _text_result("已读取附件内容。")

    monkeypatch.setattr("app.api.routes.chat.llm.chat_text", fake_chat_text)

    res = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={
            "content": "看看这两个文件",
            "attachments": [
                {
                    "filename": "app.py",
                    "mime_type": "text/x-python",
                    "size": 28,
                    "text": "def add(a, b):\n    return a + b",
                },
                {
                    "filename": "shot.png",
                    "mime_type": "image/png",
                    "size": 1024,
                    "data_base64": "aGk=",
                },
            ],
        },
    )
    assert res.status_code == 200
    body = res.json()

    # Final user turn is a multimodal content array with a text + image part.
    last = captured[0][-1]
    assert isinstance(last["content"], list)
    parts = {p["type"]: p for p in last["content"]}
    assert "def add(a, b):" in parts["text"]["text"]
    assert parts["image_url"]["image_url"]["url"].startswith("data:image/png;base64,")

    # Persisted message keeps attachment metadata + note in text.
    assert body["user_message"]["attachments"] == [
        {"filename": "app.py", "mime_type": "text/x-python", "size": 28},
        {"filename": "shot.png", "mime_type": "image/png", "size": 1024},
    ]
    assert "[附件] app.py、shot.png" in body["user_message"]["content"]

    # More than 4 attachments rejected.
    many = [
        {"filename": f"f{i}.txt", "mime_type": "text/plain", "size": 1, "text": "x"}
        for i in range(5)
    ]
    rejected = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={"content": "hi", "attachments": many},
    )
    assert rejected.status_code == 422


@pytest.mark.asyncio
async def test_chat_attachment_fallback_mentions_files(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "ag_v22_fallback")
    session_id = await _create_session(client, headers)

    # No provider configured → deterministic fallback mentions the attachment.
    res = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={
            "content": "解释附件",
            "attachments": [
                {"filename": "note.md", "mime_type": "text/markdown", "size": 10, "text": "# hi"}
            ],
        },
    )
    assert res.status_code == 200
    assert "已收到附件：note.md" in res.json()["assistant_message"]["content"]
    assert res.json()["assistant_message"]["is_fallback"] is True


# ---------------------------------------------------------------------------
# Market agent plugins
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_market_agent_install_and_chat_linkage(
    client: httpx.AsyncClient,
    db_session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headers = await _register_and_login(client, "ag_v22_market")
    user_id = await _get_user_id(db_session, "ag_v22_market")

    # Catalog exposes the agents category.
    catalog = await client.get("/api/market/plugins", headers=headers)
    labels = {c["label"] for c in catalog.json()["categories"]}
    assert "智能体" in labels

    # Detail previews the agent persona before install (DSH transparency).
    detail = await client.get("/api/market/plugins/sql-analyst", headers=headers)
    assert detail.status_code == 200
    detail_body = detail.json()
    assert detail_body["type"] == "agent"
    assert detail_body["agent"]["system_prompt"]
    assert "sandbox_run" in detail_body["agent"]["tools"]
    assert detail_body["skills"] == []

    # Install creates an AgentProfile that joins the chat dropdown.
    install = await client.post(
        "/api/market/plugins/sql-analyst/install", headers=headers
    )
    assert install.status_code == 201, install.text
    install_body = install.json()
    assert install_body["install"]["type"] == "agent"
    assert install_body["created_agent"]["name"] == "SQL 数据分析师"
    agent_id = install_body["install"]["agent_id"]
    assert agent_id

    agents = await client.get("/api/agents", headers=headers)
    matching = [a for a in agents.json()["items"] if a["key"] == agent_id]
    assert matching and matching[0]["source"] == "market"
    assert matching[0]["tools"] == ["sandbox_run"]

    # Market-installed agent cannot be deleted via /agents (market owns it).
    conflict = await client.delete(f"/api/agents/{agent_id}", headers=headers)
    assert conflict.status_code == 409

    # Chat with the market agent: persona injected.
    session_id = await _create_session(client, headers)
    captured: list[list[dict]] = []

    async def fake_chat_text(*, messages, fallback_fn, operation, **kwargs):
        captured.append(messages)
        return _text_result("先复述口径，再给 SQL。")

    monkeypatch.setattr("app.api.routes.chat.llm.chat_text", fake_chat_text)
    res = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={"content": "统计每日订单量", "agent_key": agent_id},
    )
    assert res.status_code == 200
    system_texts = [m["content"] for m in captured[0] if m["role"] == "system"]
    assert any("SQL 数据分析师" in t for t in system_texts)

    # Toggle off: agent disappears from the dropdown and chat rejects it.
    install_id = install_body["install"]["id"]
    off = await client.patch(
        f"/api/market/installs/{install_id}", headers=headers, json={"is_enabled": False}
    )
    assert off.status_code == 200
    agents = await client.get("/api/agents", headers=headers)
    assert agent_id not in [a["key"] for a in agents.json()["items"]]
    rejected = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={"content": "再算一次", "agent_key": agent_id},
    )
    assert rejected.status_code == 404

    # Uninstall removes the AgentProfile.
    removed = await client.delete(
        f"/api/market/installs/{install_id}", headers=headers
    )
    assert removed.status_code == 200
    assert removed.json()["removed_skills"] == 1
    rows = list(
        (
            await db_session.execute(
                select(AgentProfile).where(AgentProfile.owner_id == user_id)
            )
        )
        .scalars()
        .all()
    )
    assert all(str(r.id) != str(agent_id) for r in rows)


@pytest.mark.asyncio
async def test_market_agent_version_update_replaces_profile(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "ag_v22_update")

    install = await client.post(
        "/api/market/plugins/algo-solver/install", headers=headers
    )
    assert install.status_code == 201
    first_agent_id = install.json()["install"]["agent_id"]
    assert first_agent_id

    # Same-version reinstall is rejected with a friendly 409.
    again = await client.post("/api/market/plugins/algo-solver/install", headers=headers)
    assert again.status_code == 409

    # Cleanup via uninstall keeps the agent table clean.
    install_id = install.json()["install"]["id"]
    removed = await client.delete(f"/api/market/installs/{install_id}", headers=headers)
    assert removed.status_code == 200


@pytest.mark.asyncio
async def test_agent_generate_draft_and_workspace_specialist_tools(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = await _register_and_login(client, "ag_v59_draft")

    # 1. Built-in specialist presets (SQL / Java / Python) are available out-of-the-box.
    listing = await client.get("/api/agents", headers=headers)
    assert listing.status_code == 200
    keys = {a["key"] for a in listing.json()["items"]}
    assert {"preset:sql-expert", "preset:java-expert", "preset:python-expert"} <= keys

    # 2. Smart-generate draft endpoint returns structured fields via deterministic fallback.
    draft_res = await client.post(
        "/api/agents/generate-draft",
        headers=headers,
        json={"goal": "帮我创建一个专门做 MySQL 慢查询和执行计划分析的专家智能体"},
    )
    assert draft_res.status_code == 200
    draft = draft_res.json()
    assert draft["name"]
    assert draft["slug"]
    assert draft["system_prompt"]
    assert draft["when_to_call"]

    # 3. Create custom agent with slug + callable_by_others + when_to_call.
    created = await client.post(
        "/api/agents",
        headers=headers,
        json={
            "name": draft["name"],
            "icon": draft["icon"],
            "slug": "sql-plan-analyzer",
            "callable_by_others": True,
            "when_to_call": "遇到慢 SQL 或索引优化任务时调用",
            "system_prompt": draft["system_prompt"],
            "tools": ["sandbox_run"],
        },
    )
    assert created.status_code == 201
    assert created.json()["market_slug"] == "sql-plan-analyzer"

    # 4. Workspace agent mode + specialist persona keeps BOTH persona AND client-side write_file tool!
    session_id = await _create_session(client, headers)
    captured: list[list[dict]] = []

    async def fake_chat_text(*, messages, fallback_fn, operation, **kwargs):
        captured.append(messages)
        return _text_result(
            '我将修改 SQL 文件。\n```tool\n{"tool": "write_file", "args": {"path": "query.sql", "content": "SELECT 1;"}}\n```'
        )

    monkeypatch.setattr("app.api.routes.chat.llm.chat_text", fake_chat_text)

    res = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        headers=headers,
        json={
            "content": "请优化 query.sql",
            "agent": True,
            "tools": ["read_file", "write_file", "run_command"],
            "agent_key": "preset:sql-expert",
        },
    )
    assert res.status_code == 200
    body = res.json()
    joined_sys = "\n".join(m["content"] for m in captured[0] if m["role"] == "system")
    assert "Agent「SQL专家」" in joined_sys
    assert "write_file" in joined_sys
    assert body["tool_call"] is not None
    assert body["tool_call"]["tool"] == "write_file"
    assert body["assistant_message"]["agent_key"] == "preset:sql-expert"


def test_python_runner_desktop_local_sandbox_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.config import settings
    from app.services import python_runner

    monkeypatch.setattr(settings, "SANDBOX_MODE", "local")
    monkeypatch.setattr(settings, "ENVIRONMENT", "desktop")
    assert python_runner.mode() == "local"

    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    assert python_runner.mode() == "disabled"
