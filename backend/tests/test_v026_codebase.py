"""v0.26.0 @codebase full-repo retrieval (Cursor parity) tests.

Covers: automatic chunk indexing on workspace CRUD, keyword/semantic search
over indexed files, the explicit reindex endpoint, and chat context
injection when a message mentions ``@codebase`` (or sets use_codebase).
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy import select

from app.llm.client import LLMTextResult
from app.models.rag import RagChunk
from tests.conftest import auth_headers, register_user

_PASSWORD_VALIDATOR_CONTENT = (
    "def validate_password(pw: str) -> bool:\n"
    "    # password validator: min length 8, needs digit\n"
    "    return len(pw) >= 8 and any(c.isdigit() for c in pw)\n"
)

_ROUTER_CONTENT = (
    "def setup_router(app):\n"
    "    # web router cache mapping\n"
    "    app.routes['/health'] = health_handler\n"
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
        json={"filename": filename, "path": path, "language": "python", "content": content},
        headers=headers,
    )
    assert resp.status_code == 201
    return resp.json()


@pytest.mark.asyncio
async def test_codebase_keyword_search_and_crud_sync(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """No embedding key -> keyword-mode retrieval; index follows file CRUD."""
    reg = await register_user(client, "cbuser", "cbuser@example.com", "Passw0rd!123")
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    # 创建两个文件：一个 password validator，一个无关 router
    file_a = await _create_file(
        client, headers,
        filename="validator.py", path="auth", content=_PASSWORD_VALIDATOR_CONTENT,
    )
    await _create_file(
        client, headers,
        filename="router.py", path="web", content=_ROUTER_CONTENT,
    )

    # 关键词检索命中 validator（无 key -> keyword 模式）
    resp = await client.post(
        "/api/workspace/codebase/search",
        json={"query": "password validator digit"},
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] >= 1
    top = body["items"][0]
    assert top["mode"] == "keyword"
    assert top["filename"] == "validator.py"
    assert top["path"] == "auth"
    assert top["file_id"] == file_a["id"]
    assert "validate_password" in top["snippet"]

    # 查不存在的主题 -> 空
    resp_absent = await client.post(
        "/api/workspace/codebase/search",
        json={"query": "kubernetes helm chart"},
        headers=headers,
    )
    assert resp_absent.status_code == 200
    assert resp_absent.json()["total"] == 0

    # 保存新内容 -> 索引同步刷新（旧内容不再命中）
    resp_save = await client.put(
        f"/api/workspace/files/{file_a['id']}",
        json={"content": "def compute_tax(rate: float) -> float:\n    return rate * 0.13\n"},
        headers=headers,
    )
    assert resp_save.status_code == 200
    resp_old = await client.post(
        "/api/workspace/codebase/search",
        json={"query": "validate_password digit"},
        headers=headers,
    )
    assert resp_old.status_code == 200
    assert resp_old.json()["total"] == 0
    resp_new = await client.post(
        "/api/workspace/codebase/search",
        json={"query": "compute tax rate"},
        headers=headers,
    )
    assert resp_new.status_code == 200
    assert resp_new.json()["items"][0]["filename"] == "validator.py"

    # 删除文件 -> 索引同步删除
    resp_del = await client.delete(f"/api/workspace/files/{file_a['id']}", headers=headers)
    assert resp_del.status_code == 204
    resp_after_del = await client.post(
        "/api/workspace/codebase/search",
        json={"query": "compute tax rate"},
        headers=headers,
    )
    assert resp_after_del.status_code == 200
    assert resp_after_del.json()["total"] == 0

    # 用户隔离：B 检索不到 A 的文件
    reg_b = await register_user(client, "cbuserb", "cbuserb@example.com", "Passw0rd!123")
    headers_b = auth_headers(reg_b.json()["access_token"])
    resp_b = await client.post(
        "/api/workspace/codebase/search",
        json={"query": "router cache"},
        headers=headers_b,
    )
    assert resp_b.status_code == 200
    assert resp_b.json()["total"] == 0


@pytest.mark.asyncio
async def test_codebase_semantic_search_and_chat_injection(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Fake embeddings -> semantic hits; chat @codebase injects file chunks."""

    vocab = ["password", "validator", "router", "cache"]

    def _vec(text: str) -> list[float]:
        lowered = (text or "").lower()
        return [1.0 if kw in lowered else 0.0 for kw in vocab]

    # 实例属性风格 patch（与老测试一致）：类属性 patch 会被此前实例 patch
    # 撤销时写回实例 __dict__ 的绑定方法遮蔽，导致跨测试失败。
    async def fake_embed_texts(texts, *, db=None, user_id=None):
        return [_vec(t) for t in texts]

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
        captured.setdefault("messages", []).append(messages)
        return LLMTextResult(
            content="已检查 password validator 逻辑。",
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

    from app.services import rag_service

    monkeypatch.setattr(rag_service.llm, "embed_texts", fake_embed_texts, raising=True)
    monkeypatch.setattr(rag_service.llm, "chat_text", fake_chat_text, raising=True)

    reg = await register_user(client, "cbuser2", "cbuser2@example.com", "Passw0rd!123")
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    # 建两个文件：语义上与查询相关 vs 无关
    await _create_file(
        client, headers,
        filename="pw.py", path="auth",
        content="password validator helper\n def check(pw):\n    return True\n",
    )
    await _create_file(
        client, headers,
        filename="misc.py", path="web", content="router cache setup only\n",
    )

    # 语义检索：只命中 password validator 相关文件
    resp = await client.post(
        "/api/workspace/codebase/search",
        json={"query": "how does the password validator work", "limit": 5},
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 1
    assert body["items"][0]["mode"] == "semantic"
    assert body["items"][0]["filename"] == "pw.py"

    # 建会话并发送 @codebase 消息
    session_resp = await client.post(
        "/api/chat/sessions", json={"title": "codebase chat"}, headers=headers
    )
    assert session_resp.status_code == 201
    session_id = session_resp.json()["id"]

    send_resp = await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        json={"content": "帮我看下 password validator 的实现 @codebase"},
        headers=headers,
    )
    assert send_resp.status_code == 200
    assert send_resp.json()["assistant_message"]["content"] == "已检查 password validator 逻辑。"

    sent = captured["messages"][0]
    codebase_blocks = [
        m for m in sent if m["role"] == "system" and "@codebase" in m["content"]
    ]
    assert len(codebase_blocks) == 1
    assert "auth/pw.py" in codebase_blocks[0]["content"]
    assert "check(pw)" in codebase_blocks[0]["content"]

    # 不带 @codebase 的普通消息：不注入
    await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        json={"content": "普通闲聊问题"},
        headers=headers,
    )
    sent2 = captured["messages"][1]
    assert not [m for m in sent2 if m["role"] == "system" and "@codebase" in m["content"]]

    # use_codebase=true 显式开关同样注入
    await client.post(
        f"/api/chat/sessions/{session_id}/messages",
        json={"content": "再看看 validator", "use_codebase": True},
        headers=headers,
    )
    sent3 = captured["messages"][2]
    assert [m for m in sent3 if m["role"] == "system" and "@codebase" in m["content"]]


@pytest.mark.asyncio
async def test_codebase_reindex_and_validation(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """Reindex endpoint rebuilds chunks; invalid payloads and auth are enforced."""
    reg = await register_user(client, "cbuser3", "cbuser3@example.com", "Passw0rd!123")
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    # 批量导入两个文件（一条 embedding 调用批量建索引）
    batch_resp = await client.post(
        "/api/workspace/files/batch",
        json={
            "files": [
                {"filename": "a.py", "path": "pkg", "content": "alpha helper\n"},
                {"filename": "b.py", "path": "pkg", "content": "beta helper\n"},
            ]
        },
        headers=headers,
    )
    assert batch_resp.status_code == 201
    assert batch_resp.json() == {"created": 2, "updated": 0, "total": 2}

    # 手动重建索引
    resp = await client.post("/api/workspace/codebase/reindex", headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["files"] == 2
    assert body["chunks"] == 2

    # DB 里 rag_chunks 只有该用户的 workspace_file 行
    rows = (
        (
            await db_session.execute(
                select(RagChunk).where(
                    RagChunk.source_type == "workspace_file",
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(rows) == 2
    assert all(r.owner_id is not None for r in rows)

    # 校验：空 query 422、含 null 字节 422、未认证 401
    resp_empty = await client.post(
        "/api/workspace/codebase/search", json={"query": ""}, headers=headers
    )
    assert resp_empty.status_code == 422
    resp_null = await client.post(
        "/api/workspace/codebase/search", json={"query": "bad\x00query"}, headers=headers
    )
    assert resp_null.status_code == 422
    resp_anon = await client.post("/api/workspace/codebase/search", json={"query": "x"})
    assert resp_anon.status_code == 401
