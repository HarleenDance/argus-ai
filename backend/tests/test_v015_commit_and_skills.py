"""v0.15.0 features: AI commit-message generation and skill import/export."""

from __future__ import annotations

from decimal import Decimal

import httpx
import pytest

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


# ---------------------------------------------------------------------------
# POST /api/chat/commit-message
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_commit_message_success(client: httpx.AsyncClient, monkeypatch) -> None:
    headers = await _register_and_login(client, "commit_user1")
    calls: list[list[dict]] = []

    async def fake_chat_text(**kwargs):
        calls.append(kwargs["messages"])
        return _text_result("feat(auth): add login audit\n\n一些正文说明")

    monkeypatch.setattr("app.api.routes.chat.llm.chat_text", fake_chat_text)

    resp = await client.post(
        "/api/chat/commit-message",
        headers=headers,
        json={"diff": "diff --git a/app.py b/app.py\n+import logging", "branch": "feat/auth"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["message"] == "feat(auth): add login audit"
    # The diff and branch hint are injected into the model call.
    assert any("diff --git" in m["content"] for m in calls[0] if m["role"] == "user")
    assert any("feat/auth" in m["content"] for m in calls[0] if m["role"] == "user")


@pytest.mark.asyncio
async def test_commit_message_without_provider_409(
    client: httpx.AsyncClient, monkeypatch
) -> None:
    headers = await _register_and_login(client, "commit_user2")

    async def fake_chat_text(**kwargs):
        return _text_result("", is_fallback=True)

    monkeypatch.setattr("app.api.routes.chat.llm.chat_text", fake_chat_text)

    resp = await client.post(
        "/api/chat/commit-message",
        headers=headers,
        json={"diff": "+some change"},
    )
    assert resp.status_code == 409
    assert "LLM Provider" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_commit_message_requires_diff(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "commit_user3")
    resp = await client.post(
        "/api/chat/commit-message",
        headers=headers,
        json={"diff": "   "},
    )
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# GET /api/skills/export + POST /api/skills/import
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_skills_export_import_roundtrip(client: httpx.AsyncClient) -> None:
    user_a = await _register_and_login(client, "skill_io_a")
    user_b = await _register_and_login(client, "skill_io_b")

    # Opening the skill center seeds the 3 presets for user A first.
    seeded = await client.get("/api/skills", headers=user_a)
    assert seeded.json()["total"] == 3

    # A creates a custom skill on top of the 3 seeded presets.
    created = await client.post(
        "/api/skills",
        headers=user_a,
        json={"name": "导出测试技能", "prompt": "回答前先复述问题。", "category": "chat"},
    )
    assert created.status_code == 201

    exported = await client.get("/api/skills/export", headers=user_a)
    assert exported.status_code == 200
    bundle = exported.json()
    assert bundle["version"] == 1
    assert bundle["total"] == 4
    names = {item["name"] for item in bundle["skills"]}
    assert "导出测试技能" in names
    item = next(i for i in bundle["skills"] if i["name"] == "导出测试技能")
    assert item["prompt"] == "回答前先复述问题。"
    assert set(item.keys()) == {"name", "description", "category", "prompt", "is_enabled"}

    # B imports the bundle: 4 imported, sources are marked as "import".
    imported = await client.post("/api/skills/import", headers=user_b, json=bundle)
    assert imported.status_code == 201
    result = imported.json()
    assert result["imported"] == 4
    assert result["skipped"] == 0

    b_skills = (await client.get("/api/skills", headers=user_b)).json()
    assert b_skills["total"] == 4
    imported_entry = next(s for s in b_skills["items"] if s["name"] == "导出测试技能")
    assert imported_entry["source"] == "import"
    assert imported_entry["prompt"] == "回答前先复述问题。"

    # Re-importing the same bundle skips every same-name skill.
    again = await client.post("/api/skills/import", headers=user_b, json=bundle)
    assert again.status_code == 201
    assert again.json()["imported"] == 0
    assert again.json()["skipped"] == 4
    assert set(again.json()["skipped_names"]) == names


@pytest.mark.asyncio
async def test_skills_import_validation(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "skill_io_c")
    empty = await client.post("/api/skills/import", headers=headers, json={"skills": []})
    assert empty.status_code == 422

    bad = await client.post(
        "/api/skills/import",
        headers=headers,
        json={"skills": [{"name": "空提示技能", "prompt": ""}]},
    )
    assert bad.status_code == 422
