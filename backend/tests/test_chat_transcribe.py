"""Unit tests for high-accuracy neural ASR endpoint POST /api/chat/transcribe."""

from __future__ import annotations

import base64
import struct

import httpx
import pytest

from tests.conftest import auth_headers, register_user


def _make_sample_wav_b64() -> str:
    """Create a tiny valid 16kHz 16-bit mono PCM WAV (~0.1s) encoded as base64."""
    num_samples = 1600
    data_size = num_samples * 2
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + data_size,
        b"WAVE",
        b"fmt ",
        16,
        1,
        1,
        16000,
        32000,
        2,
        16,
        b"data",
        data_size,
    )
    pcm = b"\x01\x00" * num_samples
    return base64.b64encode(header + pcm).decode("ascii")


async def _login_headers(client: httpx.AsyncClient, username: str) -> dict[str, str]:
    reg = await register_user(client, username, f"{username}@t.io", "secret123")
    assert reg.status_code == 201
    login = await client.post(
        "/api/auth/login",
        json={"username_or_email": username, "password": "secret123"},
    )
    assert login.status_code == 200
    return auth_headers(login.json()["access_token"])


@pytest.mark.asyncio
async def test_transcribe_zhipu_bigmodel_and_validation(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    wav_b64 = _make_sample_wav_b64()

    # 1. Unauthenticated rejected (401)
    anon = await client.post("/api/chat/transcribe", json={"audio_base64": wav_b64})
    assert anon.status_code == 401

    headers = await _login_headers(client, "asr_zhipu_user")

    # 2. Invalid base64 rejected (400)
    bad = await client.post(
        "/api/chat/transcribe",
        headers=headers,
        json={"audio_base64": "!!!not-valid-base64!!!"},
    )
    assert bad.status_code == 400

    # 3. Without any ASR provider configured -> clear 422
    monkeypatch.setattr("app.api.routes.chat.settings.LLM_API_KEY", "")
    no_prov = await client.post(
        "/api/chat/transcribe",
        headers=headers,
        json={"audio_base64": wav_b64},
    )
    assert no_prov.status_code == 422

    # 4. Seed Zhipu BigModel provider -> auto-routes to /audio/transcriptions with glm-asr-2512
    prov_res = await client.post(
        "/api/llm-providers",
        headers=headers,
        json={
            "name": "智谱 GLM",
            "base_url": "https://open.bigmodel.cn/api/paas/v4",
            "api_key": "zhipu-test-key-123456",
            "model": "glm-5.3",
        },
    )
    assert prov_res.status_code == 201
    provider_id = prov_res.json()["id"]

    captured: list[dict] = []

    class FakeResp:
        status_code = 200
        text = '{"text":"帮我重构 FastAPI 的 SQL 查询并优化索引"}'

        def json(self):
            return {"text": "帮我重构 FastAPI 的 SQL 查询并优化索引"}

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url, *, headers=None, data=None, files=None, **kwargs):
            captured.append({"url": url, "headers": headers, "data": data, "files": files})
            return FakeResp()

    monkeypatch.setattr("app.api.routes.chat.httpx.AsyncClient", FakeAsyncClient)

    res = await client.post(
        "/api/chat/transcribe",
        headers=headers,
        json={"audio_base64": wav_b64, "provider_id": provider_id},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["text"] == "帮我重构 FastAPI 的 SQL 查询并优化索引"
    assert body["model"] == "glm-asr-2512"
    assert body["provider_name"] == "智谱 GLM"
    assert len(captured) == 1
    assert captured[0]["url"] == "https://open.bigmodel.cn/api/paas/v4/audio/transcriptions"
    assert captured[0]["data"]["model"] == "glm-asr-2512"
    assert captured[0]["data"]["stream"] == "false"
    assert captured[0]["headers"]["Authorization"] == "Bearer zhipu-test-key-123456"
