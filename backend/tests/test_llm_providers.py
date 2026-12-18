"""BYOK LLM provider tests: CRUD, activation, masking, isolation, and LLM routing."""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select

from app.core.config import settings
from app.llm.client import llm
from app.models.llm_usage import LLMUsageLog
from app.services.review_runner import wait_for_review_task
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


def _provider_payload(name: str, model: str = "byok-model", active: bool = True) -> dict:
    return {
        "name": name,
        "base_url": "https://byok.example.com/v1",
        "api_key": "sk-byok-secret-123",
        "model": model,
        "is_active": active,
    }


@pytest.mark.asyncio
async def test_provider_crud_activation_and_masking(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "byok_user1")
    created = await client.post(
        "/api/llm-providers", headers=headers, json=_provider_payload("DeepSeek")
    )
    assert created.status_code == 201
    provider = created.json()
    assert provider["is_active"] is True
    assert provider["model"] == "byok-model"
    # The raw key must never be echoed back; only a masked form.
    assert "sk-byok-secret-123" not in json.dumps(provider)
    assert provider["api_key_masked"].startswith("sk-b")
    assert provider["api_key_masked"].endswith("-123")

    dup = await client.post(
        "/api/llm-providers", headers=headers, json=_provider_payload("DeepSeek")
    )
    assert dup.status_code == 400

    # A second provider marked active must deactivate the first.
    second = await client.post(
        "/api/llm-providers", headers=headers, json=_provider_payload("Ollama 本地", "qwen2.5-coder")
    )
    assert second.status_code == 201
    listing = (await client.get("/api/llm-providers", headers=headers)).json()
    active_rows = [p for p in listing["items"] if p["is_active"]]
    assert len(active_rows) == 1
    assert active_rows[0]["name"] == "Ollama 本地"

    # Explicit activate switches back.
    back = await client.post(f"/api/llm-providers/{provider['id']}/activate", headers=headers)
    assert back.status_code == 200
    listing = (await client.get("/api/llm-providers", headers=headers)).json()
    active_rows = [p for p in listing["items"] if p["is_active"]]
    assert active_rows[0]["id"] == provider["id"]

    # Update without api_key keeps the stored key.
    patched = await client.patch(
        f"/api/llm-providers/{provider['id']}",
        headers=headers,
        json={"base_url": "https://new.example.com/v1", "model": "new-model"},
    )
    assert patched.status_code == 200
    body = patched.json()
    assert body["base_url"] == "https://new.example.com/v1"
    assert body["model"] == "new-model"
    assert body["api_key_masked"].startswith("sk-b")

    deleted = await client.delete(f"/api/llm-providers/{provider['id']}", headers=headers)
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    final = (await client.get("/api/llm-providers", headers=headers)).json()
    assert all(p["id"] != provider["id"] for p in final["items"])


@pytest.mark.asyncio
async def test_provider_owner_isolation(client: httpx.AsyncClient) -> None:
    owner = await _register_and_login(client, "byok_owner")
    other = await _register_and_login(client, "byok_other")
    created = await client.post(
        "/api/llm-providers", headers=owner, json=_provider_payload("私有配置")
    )
    provider_id = created.json()["id"]

    forbidden_patch = await client.patch(
        f"/api/llm-providers/{provider_id}", headers=other, json={"model": "steal"}
    )
    assert forbidden_patch.status_code == 403
    forbidden_delete = await client.delete(f"/api/llm-providers/{provider_id}", headers=other)
    assert forbidden_delete.status_code == 403
    listing = await client.get("/api/llm-providers", headers=other)
    assert all(p["id"] != provider_id for p in listing.json()["items"])


@pytest.mark.asyncio
async def test_active_endpoint_reports_user_vs_global(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "byok_user2")
    empty = (await client.get("/api/llm-providers/active", headers=headers)).json()
    assert empty["source"] == "global"
    assert empty["model"] == settings.LLM_MODEL
    # No user provider + empty global key -> fallback mode flagged.
    assert empty["configured"] is (settings.LLM_API_KEY != "")

    await client.post(
        "/api/llm-providers",
        headers=headers,
        json=_provider_payload("生产模型", "deepseek-chat"),
    )
    active = (await client.get("/api/llm-providers/active", headers=headers)).json()
    assert active["source"] == "user"
    assert active["name"] == "生产模型"
    assert active["model"] == "deepseek-chat"
    assert active["base_url"] == "https://byok.example.com/v1"
    # A user BYOK provider always means a real model is configured.
    assert active["configured"] is True


@pytest.mark.asyncio
async def test_chat_text_routes_through_byok_provider(
    client: httpx.AsyncClient,
    db_session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The active BYOK provider must override global settings for LLM calls."""
    headers = await _register_and_login(client, "byok_route")
    me = (await client.get("/api/auth/me", headers=headers)).json()
    user_id = UUID(me["id"])
    created = await client.post(
        "/api/llm-providers", headers=headers, json=_provider_payload("路由验证")
    )
    assert created.status_code == 201

    # Even with a global key set, the BYOK provider must win.
    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-global-key")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 0)

    captured: dict[str, Any] = {}

    async def _mock_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        captured["url"] = str(url)
        captured["headers"] = kwargs.get("headers") or {}
        captured["json"] = kwargs.get("json") or {}
        return httpx.Response(
            200,
            json={
                "id": "chatcmpl-byok",
                "model": "byok-model",
                "choices": [
                    {"index": 0, "message": {"role": "assistant", "content": "byok-reply"}}
                ],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            },
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_post)

    result = await llm.chat_text(
        messages=[{"role": "user", "content": "hello"}],
        fallback_fn=lambda: "global-fallback",
        operation="chat",
        db=db_session,
        user_id=user_id,
    )
    assert result.content == "byok-reply"
    assert result.is_fallback is False
    assert result.model == "byok-model"
    assert captured["url"] == "https://byok.example.com/v1/chat/completions"
    assert captured["json"]["model"] == "byok-model"
    assert captured["headers"]["Authorization"] == "Bearer sk-byok-secret-123"

    logs = list(
        (
            await db_session.execute(
                select(LLMUsageLog).where(LLMUsageLog.user_id == user_id)
            )
        )
        .scalars()
        .all()
    )
    assert logs and logs[0].status == "success"
    assert logs[0].model == "byok-model"


@pytest.mark.asyncio
async def test_chat_text_falls_back_without_provider(
    client: httpx.AsyncClient,
    db_session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A user with no active provider keeps the legacy global-settings behavior."""
    headers = await _register_and_login(client, "byok_nofallback")
    me = (await client.get("/api/auth/me", headers=headers)).json()
    user_id = UUID(me["id"])

    monkeypatch.setattr(settings, "LLM_API_KEY", "")
    result = await llm.chat_text(
        messages=[{"role": "user", "content": "hello"}],
        fallback_fn=lambda: "deterministic-reply",
        operation="chat",
        db=db_session,
        user_id=user_id,
    )
    assert result.content == "deterministic-reply"
    assert result.is_fallback is True


@pytest.mark.asyncio
async def test_background_review_routes_through_byok_provider(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Background review tasks must call the owner's active BYOK provider.

    Regression guard for the "deterministic-fallback despite active provider"
    bug: review_runner passes db=None to the LLM call, so the provider must be
    resolved up-front via a short-lived session and injected as an override.
    """
    headers = await _register_and_login(client, "byok_review")
    created = await client.post(
        "/api/llm-providers", headers=headers, json=_provider_payload("审查路由")
    )
    assert created.status_code == 201

    # Global key set on purpose: the BYOK provider must win.
    monkeypatch.setattr(settings, "LLM_API_KEY", "sk-global-key")
    monkeypatch.setattr(settings, "LLM_MAX_RETRIES", 0)

    captured: dict[str, Any] = {}
    orig_post = httpx.AsyncClient.post

    async def _mock_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        # Passthrough for the ASGI test client's own POSTs (e.g. /api/reviews).
        if not str(url).endswith("/chat/completions"):
            return await orig_post(self, url, **kwargs)
        captured["url"] = str(url)
        captured["json"] = kwargs.get("json") or {}
        return httpx.Response(
            200,
            json={
                "id": "chatcmpl-byok-review",
                "model": "byok-model",
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": json.dumps(
                                {
                                    "verdict": "request_changes",
                                    "score": 61,
                                    "summary": "BYOK 审查：发现 SQL 拼接风险。",
                                    "issues": [
                                        {
                                            "title": "SQL 拼接查询",
                                            "severity": "high",
                                            "category": "security",
                                            "file_path": "app/db.py",
                                            "line_number": 3,
                                            "evidence_snippet": 'conn.execute(f"SELECT {x}")',
                                            "description": "拼接用户输入导致 SQL 注入。",
                                            "suggestion": "使用参数化查询。",
                                            "needs_manual_confirmation": False,
                                        }
                                    ],
                                }
                            ),
                        },
                    }
                ],
                "usage": {"prompt_tokens": 800, "completion_tokens": 200, "total_tokens": 1000},
            },
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_post)

    diff = (
        "diff --git a/app/db.py b/app/db.py\n"
        "--- a/app/db.py\n"
        "+++ b/app/db.py\n"
        "@@ -1,1 +1,2 @@\n"
        "+def run(x):\n"
        '+    conn.execute(f"SELECT {x}")\n'
    )
    create_resp = await client.post(
        "/api/reviews",
        headers=headers,
        json={"title": "BYOK Review", "raw_diff": diff},
    )
    assert create_resp.status_code == 201, create_resp.text
    review_id = UUID(create_resp.json()["id"])
    await wait_for_review_task(review_id)

    detail = (await client.get(f"/api/reviews/{review_id}", headers=headers)).json()
    assert detail["status"] == "completed"
    assert detail["model_used"] == "byok-model"
    assert detail["is_fallback"] is False
    assert detail["verdict"] == "request_changes"
    assert detail["score"] == 61
    # The HTTP call must target the BYOK base_url, not global settings.
    assert captured["url"] == "https://byok.example.com/v1/chat/completions"
    assert captured["json"]["model"] == "byok-model"


@pytest.mark.asyncio
async def test_provider_test_endpoint(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headers = await _register_and_login(client, "byok_test")
    created = await client.post(
        "/api/llm-providers", headers=headers, json=_provider_payload("待测试")
    )
    provider_id = created.json()["id"]

    async def _mock_post_ok(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        if not str(url).endswith("/chat/completions"):
            return await _orig_post(self, url, **kwargs)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"role": "assistant", "content": "pong"}}]},
            request=httpx.Request("POST", url),
        )

    _orig_post = httpx.AsyncClient.post
    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_post_ok)
    ok = await client.post(f"/api/llm-providers/{provider_id}/test", headers=headers)
    assert ok.status_code == 200
    assert ok.json()["ok"] is True
    assert "pong" in ok.json()["detail"]

    async def _mock_post_500(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        if not str(url).endswith("/chat/completions"):
            return await _orig_post(self, url, **kwargs)
        return httpx.Response(500, text="boom", request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx.AsyncClient, "post", _mock_post_500)
    failed = await client.post(f"/api/llm-providers/{provider_id}/test", headers=headers)
    assert failed.status_code == 200
    assert failed.json()["ok"] is False
    assert "500" in failed.json()["detail"]

    listing = (await client.get("/api/llm-providers", headers=headers)).json()["items"]
    row = [p for p in listing if p["id"] == provider_id][0]
    assert row["last_test_status"] == "failed"
