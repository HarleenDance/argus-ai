"""v0.26.0 Composer multi-file edit (Cursor parity) tests.

Covers: proposal generation (create/update matching, file_id pairing),
prompt context injection (project tree + selected file contents + AGENTS.md
rules), dedup / cap, fallback on LLM errors, user isolation, auth.
"""

from __future__ import annotations

from typing import Any

import httpx
import pytest
from app.llm.client import LLMStructuredResult
from app.prompts.composer import ComposeFileSpec, LLMComposeOutput
from app.api.routes import workspace as workspace_route
from tests.conftest import auth_headers, register_user

_RULES = "# 项目规则\n- 使用中文注释\n- 函数命名 snake_case\n"


class _FakeCapture:
    def __init__(self, output: LLMComposeOutput) -> None:
        self.output = output
        self.calls: list[dict[str, Any]] = []

    async def __call__(self, *, messages, response_model, fallback_fn=None, **kwargs):
        self.calls.append(
            {"messages": messages, "response_model": response_model, **kwargs}
        )
        return LLMStructuredResult(
            data=self.output,
            model="fake-composer",
            prompt_tokens=10,
            completion_tokens=20,
            total_tokens=30,
            estimated_cost_usd=None,
            latency_ms=1,
            is_fallback=False,
            status="success",
        )


async def _create_file(
    client: httpx.AsyncClient,
    token: str,
    *,
    filename: str,
    content: str,
    path: str = "",
    language: str = "python",
) -> str:
    resp = await client.post(
        "/api/workspace/files",
        json={"filename": filename, "language": language, "content": content, "path": path},
        headers=auth_headers(token),
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


@pytest.mark.asyncio
async def test_compose_proposal_with_context_and_matching(
    client: httpx.AsyncClient,
    db_session: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One instruction yields a multi-file proposal: existing file -> update
    with file_id, new file -> create; prompt carries tree + file content +
    AGENTS.md rules; operation telemetry is composer."""
    reg = await register_user(client, "composer", "composer@example.com", "Passw0rd!123")
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    utils_id = await _create_file(
        client, token, filename="utils.py", content="def add(a, b):\n    return a + b\n"
    )
    # AGENTS.md 规则文件（根目录）
    await _create_file(
        client, token, filename="AGENTS.md", content=_RULES, language="markdown"
    )
    await _create_file(
        client, token, filename="other.py", content="print('hi')\n"
    )

    output = LLMComposeOutput(
        files=[
            ComposeFileSpec(
                path="", filename="utils.py", language="python",
                action="update", content="def add(a, b):\n    # 两数相加\n    return a + b\n",
                reason="补充中文注释",
            ),
            ComposeFileSpec(
                path="api", filename="routes.py", language="python",
                action="create", content="# new module\n",
                reason="新增 API 模块",
            ),
        ]
    )
    capture = _FakeCapture(output)
    # 实例属性风格 patch（与既有测试一致，避免跨测试污染）
    monkeypatch.setattr(workspace_route.llm, "chat_structured", capture, raising=True)

    resp = await client.post(
        "/api/workspace/compose",
        json={
            "instruction": "给 add 函数加中文注释，并新增 api/routes.py 模块",
            "context_file_ids": [utils_id],
        },
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["model"] == "fake-composer"
    assert body["is_fallback"] is False
    assert body["instruction"] == "给 add 函数加中文注释，并新增 api/routes.py 模块"
    assert len(body["files"]) == 2

    update_item = next(f for f in body["files"] if f["filename"] == "utils.py")
    assert update_item["action"] == "update"
    assert update_item["file_id"] == utils_id
    assert update_item["original_content"] == "def add(a, b):\n    return a + b\n"
    assert update_item["original_updated_at"]
    assert "# 两数相加" in update_item["content"]

    create_item = next(f for f in body["files"] if f["filename"] == "routes.py")
    assert create_item["action"] == "create"
    assert create_item["file_id"] is None
    assert create_item["path"] == "api"
    assert create_item["reason"] == "新增 API 模块"

    # prompt 注入：指令 + 项目文件树 + 上下文文件全文 + AGENTS.md 规则
    assert len(capture.calls) == 1
    call = capture.calls[0]
    assert call["response_model"] is LLMComposeOutput
    assert call["operation"] == "composer"
    assert call["temperature"] == 0.2
    user_prompt = call["messages"][1]["content"]
    system_prompt = call["messages"][0]["content"]
    assert "给 add 函数加中文注释" in user_prompt
    assert "/utils.py" in user_prompt
    assert "/other.py" in user_prompt
    assert "=== /utils.py ===" in user_prompt
    assert "def add(a, b):" in user_prompt
    assert "AGENTS.md" in system_prompt
    assert "snake_case" in system_prompt

    path = f"/api/workspace/files/{utils_id}"
    payload = {"content": update_item["content"], "expected_updated_at": update_item["original_updated_at"]}
    assert (await client.put(path, headers=headers, json=payload)).status_code == 200
    assert (await client.put(path, headers=headers, json={**payload, "content": "older"})).status_code == 409
    assert (await client.get(path, headers=headers)).json()["content"] == update_item["content"]
    clash = await client.post("/api/workspace/files", headers=headers,
                              json={"require_new": True, "filename": "utils.py"})
    assert clash.status_code == 409


@pytest.mark.asyncio
async def test_compose_fallback_on_llm_error(
    client: httpx.AsyncClient,
    db_session: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An unexpected LLM failure degrades to an empty proposal (not a 500)."""
    reg = await register_user(client, "composerfb", "composerfb@example.com", "Passw0rd!123")
    headers = auth_headers(reg.json()["access_token"])

    async def fake_chat_structured(**kwargs):
        raise RuntimeError("provider exploded")

    monkeypatch.setattr(
        workspace_route.llm, "chat_structured", fake_chat_structured, raising=True
    )

    resp = await client.post(
        "/api/workspace/compose",
        json={"instruction": "重构全部模块"},
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["files"] == []
    assert body["is_fallback"] is True
    assert body["model"] == "deterministic-fallback"


@pytest.mark.asyncio
async def test_compose_dedup_cap_and_isolation(
    client: httpx.AsyncClient,
    db_session: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Duplicate (path, filename) entries collapse; the proposal is capped at
    8 files; another user's files never leak into the project tree; anonymous
    requests are rejected."""
    reg_a = await register_user(client, "compa", "compa@example.com", "Passw0rd!123")
    reg_b = await register_user(client, "compb", "compb@example.com", "Passw0rd!123")
    token_a = reg_a.json()["access_token"]
    headers_a = auth_headers(token_a)
    headers_b = auth_headers(reg_b.json()["access_token"])

    await _create_file(client, token_a, filename="app.py", content="print('a')\n")
    await _create_file(client, reg_b.json()["access_token"], filename="secret.py", content="print('b')\n")

    specs = [
        ComposeFileSpec(path="", filename="dup.py", content="first\n"),
        ComposeFileSpec(path="", filename="dup.py", content="second\n"),
    ] + [
        ComposeFileSpec(path="pkg", filename=f"m{i}.py", content=f"# {i}\n")
        for i in range(9)
    ]
    capture = _FakeCapture(LLMComposeOutput(files=specs))
    monkeypatch.setattr(workspace_route.llm, "chat_structured", capture, raising=True)

    resp = await client.post(
        "/api/workspace/compose",
        json={"instruction": "批量生成模块"},
        headers=headers_a,
    )
    assert resp.status_code == 200
    files = resp.json()["files"]
    # 去重：dup.py 只留一份；截断：共 10 个 spec -> 8 条
    assert len(files) == 8
    dup_count = sum(1 for f in files if f["filename"] == "dup.py")
    assert dup_count == 1
    assert files[0]["content"] == "first\n"

    # B 的 secret.py 不在 A 的 prompt 上下文中
    user_prompt_a = capture.calls[0]["messages"][1]["content"]
    assert "secret.py" not in user_prompt_a
    assert "/app.py" in user_prompt_a

    # 匿名 401
    resp_anon = await client.post(
        "/api/workspace/compose", json={"instruction": "x"}
    )
    assert resp_anon.status_code == 401
