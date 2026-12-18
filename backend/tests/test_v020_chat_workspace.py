"""v0.20.0 dual-form workspace: project-level analysis endpoint + agent tools."""

from __future__ import annotations

from decimal import Decimal

import httpx
import pytest

from app.llm.agent_tools import AGENT_TOOLS, TOOL_RUN_COMMAND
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


def _project_payload() -> dict:
    return {
        "files": [
            {"path": "", "filename": "README.md", "language": "markdown", "content": "# demo\n"},
            {"path": "backend/app", "filename": "main.py", "language": "python", "content": "print('hi')\n"},
            {"path": "backend/app", "filename": "utils.py", "language": "python", "content": "def f():\n    return 1\n"},
            {"path": "frontend/src", "filename": "index.ts", "language": "typescript", "content": "export {};\n"},
        ]
    }


@pytest.mark.asyncio
async def test_analyze_requires_project_files(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "ws_v20_empty")

    res = await client.post("/api/workspace/analyze", headers=headers, json={})
    assert res.status_code == 409
    assert "项目文件" in res.json()["detail"]


@pytest.mark.asyncio
async def test_analyze_llm_report_saved_and_upserted(
    client: httpx.AsyncClient, monkeypatch
) -> None:
    headers = await _register_and_login(client, "ws_v20_llm")

    imported = await client.post(
        "/api/workspace/files/batch", headers=headers, json=_project_payload()
    )
    assert imported.status_code == 201

    reports = [
        _text_result("## 技术栈与依赖\n\nPython + TypeScript。\n\n## 模块结构\n\nbackend/app 与 frontend/src。"),
        _text_result("## 技术栈与依赖\n\n（第二版报告）"),
    ]
    calls: list[dict] = []

    async def fake_chat_text(**kwargs):
        calls.append(kwargs)
        return reports.pop(0)

    monkeypatch.setattr("app.api.routes.workspace.llm.chat_text", fake_chat_text)

    first = await client.post(
        "/api/workspace/analyze", headers=headers, json={"save_to_workspace": True}
    )
    assert first.status_code == 200
    body = first.json()
    assert body["is_fallback"] is False
    assert body["model"] == "fake-model"
    assert body["file_count"] == 4
    assert "技术栈" in body["content"]
    assert body["saved_file_path"] == "analysis/PROJECT_ANALYSIS.md"
    assert body["saved_file_id"]

    # The analysis request carried the project files + the fixed 5-section prompt.
    assert calls[0]["operation"] == "workspace_analyze"
    assert calls[0]["temperature"] == 0.2

    # Report persisted into the workspace file list.
    listing = (await client.get("/api/workspace/files", headers=headers)).json()
    paths = {f["path"] + "/" + f["filename"] for f in listing["items"]}
    assert "analysis/PROJECT_ANALYSIS.md" in paths
    assert listing["total"] == 5
    report_file = next(
        f for f in listing["items"] if f["path"] == "analysis"
    )
    assert report_file["language"] == "markdown"
    assert "项目分析报告" in report_file["content"]
    assert "技术栈" in report_file["content"]

    # Second run upserts instead of duplicating, and the report file is
    # excluded from its own analysis (file_count stays 4).
    second = await client.post(
        "/api/workspace/analyze", headers=headers, json={"save_to_workspace": True}
    )
    assert second.status_code == 200
    assert second.json()["file_count"] == 4
    listing2 = (await client.get("/api/workspace/files", headers=headers)).json()
    assert listing2["total"] == 5
    report2 = next(f for f in listing2["items"] if f["path"] == "analysis")
    assert "第二版报告" in report2["content"]


@pytest.mark.asyncio
async def test_analyze_llm_failure_falls_back_to_deterministic_report(
    client: httpx.AsyncClient, monkeypatch
) -> None:
    headers = await _register_and_login(client, "ws_v20_fb")

    imported = await client.post(
        "/api/workspace/files/batch", headers=headers, json=_project_payload()
    )
    assert imported.status_code == 201

    async def broken_chat_text(**kwargs):
        raise RuntimeError("provider exploded")

    monkeypatch.setattr("app.api.routes.workspace.llm.chat_text", broken_chat_text)

    res = await client.post("/api/workspace/analyze", headers=headers, json={})
    assert res.status_code == 200
    body = res.json()
    assert body["is_fallback"] is True
    assert body["model"] == "deterministic-fallback"
    assert body["file_count"] == 4
    # Deterministic fallback: language stats + directory tree skeleton.
    assert "python" in body["content"].lower()
    assert "backend/app" in body["content"]
    # save_to_workspace defaulted to the request schema default (True).
    assert body["saved_file_path"] == "analysis/PROJECT_ANALYSIS.md"


@pytest.mark.asyncio
async def test_analyze_cross_user_isolation(client: httpx.AsyncClient, monkeypatch) -> None:
    headers_a = await _register_and_login(client, "ws_v20_iso_a")
    imported = await client.post(
        "/api/workspace/files/batch", headers=headers_a, json=_project_payload()
    )
    assert imported.status_code == 201

    async def fake_chat_text(**kwargs):
        return _text_result("## 技术栈与依赖\n\nA 的报告。")

    monkeypatch.setattr("app.api.routes.workspace.llm.chat_text", fake_chat_text)

    done = await client.post("/api/workspace/analyze", headers=headers_a, json={})
    assert done.status_code == 200

    # Another user has no project files -> 409, and cannot read A's report.
    headers_b = await _register_and_login(client, "ws_v20_iso_b")
    empty = await client.post("/api/workspace/analyze", headers=headers_b, json={})
    assert empty.status_code == 409
    listing_b = (await client.get("/api/workspace/files", headers=headers_b)).json()
    assert listing_b["total"] == 0


def test_run_command_tool_description_mentions_ssh() -> None:
    """The agent tool protocol must advertise the SSH remote channel (v0.20.0)."""
    description = AGENT_TOOLS[TOOL_RUN_COMMAND]
    assert "SSH" in description
    assert "云端工作区" in description
    assert "本地项目" in description
