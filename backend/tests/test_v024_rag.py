"""v0.24.0 RAG: indexing hooks, keyword fallback, semantic cosine retrieval."""

from __future__ import annotations

from uuid import UUID

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, AsyncEngine

from app.llm.client import llm
from app.models.rag import RagChunk
from app.models.user import User
from app.services import rag_service
from tests.conftest import auth_headers, register_user


async def _user_id(db: AsyncSession, username: str) -> UUID:
    row = (
        await db.execute(select(User).where(User.username == username))
    ).scalar_one()
    return row.id


@pytest.mark.asyncio
async def test_knowledge_indexed_and_keyword_fallback(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Knowledge creation feeds the RAG index; without embeddings, retrieval
    degrades to keyword search and still finds the relevant entry."""
    # Force the degraded (no-embedding) path regardless of the host's .env key.
    async def _no_embed(texts, **kwargs):
        return None

    monkeypatch.setattr(llm, "embed_texts", _no_embed)

    reg = await register_user(client, "rag_kw_user", "rag_kw@example.com", "Password123!")
    assert reg.status_code == 201, reg.text
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    first = await client.post(
        "/api/knowledge",
        headers=headers,
        json={
            "k_type": "standard",
            "title": "密码强度校验规范",
            "content": "密码必须包含大小写字母与数字，长度至少 8 位",
        },
    )
    assert first.status_code == 201, first.text
    second = await client.post(
        "/api/knowledge",
        headers=headers,
        json={
            "k_type": "standard",
            "title": "日志轮转规范",
            "content": "日志文件按天轮转并压缩归档",
        },
    )
    assert second.status_code == 201, second.text

    uid = await _user_id(db_session, "rag_kw_user")
    rows = list(
        (await db_session.execute(select(RagChunk).where(RagChunk.owner_id == uid)))
        .scalars()
        .all()
    )
    assert len(rows) == 2
    assert all(row.embedding is None for row in rows)  # keyword mode rows

    ctx = await rag_service.build_rag_context(
        db_session, owner_id=uid, query="实现密码强度校验功能，检查位数与字符种类"
    )
    assert "密码强度校验规范" in ctx
    assert "日志轮转" not in ctx
    assert "keyword" in ctx

    # Irrelevant query must not match anything.
    empty = await rag_service.build_rag_context(db_session, owner_id=uid, query="数据库备份策略")
    assert empty == ""


@pytest.mark.asyncio
async def test_semantic_cosine_retrieval(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """With embeddings on both sides, cosine similarity ranks and filters hits."""
    calls: list[list[str]] = []

    async def _fake_embed(texts, **kwargs):
        calls.append(list(texts))
        # Query-like text maps to [1.0, 0.0]; everything else to [0.0, 1.0].
        return [[1.0, 0.0] if "查询" in t or "密码" in t else [0.0, 1.0] for t in texts]

    monkeypatch.setattr(llm, "embed_texts", _fake_embed)

    await rag_service.index_record(
        db_session,
        owner_id=None,
        source_type="knowledge",
        source_id="sem-a",
        title="密码强度",
        content="密码必须包含数字",
    )
    await rag_service.index_record(
        db_session,
        owner_id=None,
        source_type="knowledge",
        source_id="sem-b",
        title="日志轮转",
        content="按天归档",
    )

    hits = await rag_service.search_similar(db_session, owner_id=None, query="密码强度校验查询")
    assert len(hits) == 1
    assert hits[0].source_id == "sem-a"
    assert hits[0].mode == "semantic"
    assert hits[0].score >= 0.99  # identical vectors

    # Unchanged content + existing embedding → skipped (no extra embed calls).
    before = len(calls)
    await rag_service.index_record(
        db_session,
        owner_id=None,
        source_type="knowledge",
        source_id="sem-a",
        title="密码强度",
        content="密码必须包含数字",
    )
    assert len(calls) == before


@pytest.mark.asyncio
async def test_decompose_indexes_requirement_and_tasks(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Decomposition indexes the requirement plus every generated task."""

    async def _no_embed(texts, **kwargs):
        return None

    monkeypatch.setattr(llm, "embed_texts", _no_embed)

    reg = await register_user(client, "rag_idx_user", "rag_idx@example.com", "Password123!")
    assert reg.status_code == 201
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    created = await client.post(
        "/api/requirements",
        headers=headers,
        json={"title": "RAG 索引验证需求", "description": "一个用于验证 RAG 索引的需求"},
    )
    assert created.status_code == 201, created.text
    req_id = created.json()["id"]

    decomposed = await client.post(f"/api/requirements/{req_id}/decompose", headers=headers)
    assert decomposed.status_code == 200, decomposed.text
    assert len(decomposed.json()["requirement"]["tasks"]) > 0

    uid = await _user_id(db_session, "rag_idx_user")
    rows = list(
        (await db_session.execute(select(RagChunk).where(RagChunk.owner_id == uid)))
        .scalars()
        .all()
    )
    types = {row.source_type for row in rows}
    assert "requirement" in types
    assert "task" in types
    assert any(row.source_id == str(req_id) for row in rows)

    # Retrieval must be able to exclude the requirement itself.
    hits = await rag_service.search_similar(
        db_session,
        owner_id=uid,
        query="RAG 索引验证需求",
        exclude_source_ids=[str(req_id)],
    )
    assert all(hit.source_id != str(req_id) for hit in hits)


@pytest.mark.asyncio
async def test_knowledge_disable_and_delete_sync_rag(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Knowledge enable/disable/delete mirrors into the RAG index."""

    async def _no_embed(texts, **kwargs):
        return None

    monkeypatch.setattr(llm, "embed_texts", _no_embed)

    reg = await register_user(client, "rag_sync_user", "rag_sync@example.com", "Password123!")
    assert reg.status_code == 201
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    created = await client.post(
        "/api/knowledge",
        headers=headers,
        json={"k_type": "lesson", "title": "密码教训", "content": "密码校验遗漏空输入检查"},
    )
    assert created.status_code == 201
    entry_id = created.json()["id"]

    disabled = await client.patch(
        f"/api/knowledge/{entry_id}", headers=headers, json={"enabled": False}
    )
    assert disabled.status_code == 200
    row = (
        await db_session.execute(
            select(RagChunk).where(
                RagChunk.source_type == "knowledge", RagChunk.source_id == str(entry_id)
            )
        )
    ).scalar_one_or_none()
    assert row is not None and row.enabled is False

    deleted = await client.delete(f"/api/knowledge/{entry_id}", headers=headers)
    assert deleted.status_code == 204
    row = (
        await db_session.execute(
            select(RagChunk).where(
                RagChunk.source_type == "knowledge", RagChunk.source_id == str(entry_id)
            )
        )
    ).scalar_one_or_none()
    assert row is None
