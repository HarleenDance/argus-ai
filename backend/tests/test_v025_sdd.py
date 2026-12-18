"""v0.25.0 SDD requirement factory: template library, keyword generation, conversion."""

from __future__ import annotations

from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.client import llm
from app.models.requirement import Requirement
from app.models.sdd import SddDocument, SddTemplate
from app.models.user import User
from app.prompts.sdd_generate import LLMSddDocumentOutput, LLMSddSection
from tests.conftest import auth_headers, register_user

_LLM_DOC = LLMSddDocumentOutput(
    title="学生成绩管理系统 SDD 文档",
    summary="围绕关键字生成的完整规格文档",
    sections=[
        LLMSddSection(key="background", title="背景与目标", content="学校需要在线管理学生成绩。"),
        LLMSddSection(key="acceptance", title="验收标准", content="- AC1：录入成绩后可查询\n- AC2：非法分数被拒绝"),
    ],
)


@pytest_asyncio.fixture(autouse=True)
async def _reset_llm(monkeypatch: pytest.MonkeyPatch) -> None:
    """Restore the real LLM client state after each test."""
    yield


async def _user_id(db: AsyncSession, username: str) -> UUID:
    row = (await db.execute(select(User).where(User.username == username))).scalar_one()
    return row.id


@pytest.mark.asyncio
async def test_builtin_templates_seeded_and_crud(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """init_db seeds 3 built-in templates; custom template CRUD works and is isolated."""

    reg = await register_user(client, "sdd_user", "sdd@example.com", "Password123!")
    assert reg.status_code == 201
    headers = auth_headers(reg.json()["access_token"])

    resp = await client.get("/api/sdd/templates", headers=headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    names = {item["name"] for item in body["items"]}
    assert {"标准研发流程", "API 服务设计", "数据平台建设"} <= names
    std = next(item for item in body["items"] if item["name"] == "标准研发流程")
    assert std["is_system"] is True
    assert any(s["key"] == "acceptance" for s in std["sections"])

    # Built-in templates cannot be deleted.
    del_resp = await client.delete(f"/api/sdd/templates/{std['id']}", headers=headers)
    assert del_resp.status_code == 403

    # Create a custom template.
    create = await client.post(
        "/api/sdd/templates",
        headers=headers,
        json={
            "name": "我的自定义模板",
            "description": "测试模板",
            "sections": [
                {"key": "goal", "title": "目标", "hint": "要达成什么"},
                {"key": "acceptance", "title": "验收", "hint": "如何验收"},
            ],
        },
    )
    assert create.status_code == 201, create.text
    custom = create.json()
    assert custom["is_system"] is False

    # Patch it.
    patch = await client.patch(
        f"/api/sdd/templates/{custom['id']}",
        headers=headers,
        json={"name": "我的自定义模板 v2"},
    )
    assert patch.status_code == 200
    assert patch.json()["name"] == "我的自定义模板 v2"

    # Another user cannot see or delete it.
    reg2 = await register_user(client, "sdd_user2", "sdd2@example.com", "Password123!")
    headers2 = auth_headers(reg2.json()["access_token"])
    list2 = await client.get("/api/sdd/templates", headers=headers2)
    assert all(item["id"] != custom["id"] for item in list2.json()["items"])
    del2 = await client.delete(f"/api/sdd/templates/{custom['id']}", headers=headers2)
    assert del2.status_code == 403

    # Owner deletes it fine.
    del_own = await client.delete(f"/api/sdd/templates/{custom['id']}", headers=headers)
    assert del_own.status_code == 204


@pytest.mark.asyncio
async def test_generate_edit_and_convert_document(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """keywords -> LLM doc (prompt carries template sections) -> edit -> convert to requirement."""

    captured: dict[str, object] = {}

    async def _fake_chat_structured(*, messages, response_model, fallback_fn=None, **kwargs):
        captured["messages"] = messages
        return SimpleNamespace(data=_LLM_DOC, is_fallback=False)

    monkeypatch.setattr(llm, "chat_structured", _fake_chat_structured)

    reg = await register_user(client, "sdd_gen_user", "sddgen@example.com", "Password123!")
    assert reg.status_code == 201
    headers = auth_headers(reg.json()["access_token"])

    templates = (await client.get("/api/sdd/templates", headers=headers)).json()["items"]
    std = next(t for t in templates if t["name"] == "标准研发流程")

    gen = await client.post(
        "/api/sdd/documents/generate",
        headers=headers,
        json={"template_id": std["id"], "keywords": "学生成绩管理系统"},
    )
    assert gen.status_code == 201, gen.text
    doc = gen.json()
    assert doc["title"] == _LLM_DOC.title
    assert doc["status"] == "generated"
    assert [s["key"] for s in doc["sections"]] == ["background", "acceptance"]

    # The generation prompt embeds template section structure + keywords.
    system_prompt = captured["messages"][0]["content"]
    user_prompt = captured["messages"][1]["content"]
    assert "背景与目标" in system_prompt or "背景与目标" in user_prompt
    assert "学生成绩管理系统" in user_prompt

    # Edit a section.
    patch = await client.patch(
        f"/api/sdd/documents/{doc['id']}",
        headers=headers,
        json={
            "sections": [
                {"key": "background", "title": "背景与目标", "content": "修改后的背景。"},
                {"key": "acceptance", "title": "验收标准", "content": "- AC1：更新后的验收"},
            ]
        },
    )
    assert patch.status_code == 200
    assert patch.json()["sections"][0]["content"] == "修改后的背景。"

    # Convert to a requirement and check serialized markdown lands in description.
    conv = await client.post(
        f"/api/sdd/documents/{doc['id']}/convert",
        headers=headers,
        json={"priority": "high", "language": "python"},
    )
    assert conv.status_code == 201, conv.text
    conv_body = conv.json()
    requirement_id = UUID(conv_body["requirement_id"])

    row = (
        await db_session.execute(select(Requirement).where(Requirement.id == requirement_id))
    ).scalar_one()
    assert row.title == _LLM_DOC.title
    assert row.priority == "high"
    assert "## 背景与目标" in row.description
    assert "修改后的背景。" in row.description
    assert "## 验收标准" in row.description

    # Document now converted; repeat conversion is 409, editing is 409.
    conv2 = await client.post(
        f"/api/sdd/documents/{doc['id']}/convert", headers=headers, json={}
    )
    assert conv2.status_code == 409
    edit2 = await client.patch(
        f"/api/sdd/documents/{doc['id']}", headers=headers, json={"title": "x"}
    )
    assert edit2.status_code == 409


@pytest.mark.asyncio
async def test_generate_falls_back_without_llm(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When the LLM raises, the deterministic skeleton fallback fills every section."""

    async def _broken_chat(*args, **kwargs):
        raise RuntimeError("LLM unreachable")

    monkeypatch.setattr(llm, "chat_structured", _broken_chat)

    reg = await register_user(client, "sdd_fb_user", "sddfb@example.com", "Password123!")
    assert reg.status_code == 201
    headers = auth_headers(reg.json()["access_token"])

    templates = (await client.get("/api/sdd/templates", headers=headers)).json()["items"]
    std = next(t for t in templates if t["name"] == "标准研发流程")

    gen = await client.post(
        "/api/sdd/documents/generate",
        headers=headers,
        json={"template_id": std["id"], "keywords": "内部工具工单系统"},
    )
    assert gen.status_code == 201, gen.text
    doc = gen.json()
    # Fallback fills every template section in order.
    assert len(doc["sections"]) == len(std["sections"])
    assert all(s["content"] for s in doc["sections"])
    assert "内部工具工单系统" in doc["title"]


@pytest.mark.asyncio
async def test_document_isolation(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Other users cannot read or convert someone else's SDD document."""

    async def _fake_chat(*, messages, response_model, fallback_fn=None, **kwargs):
        return SimpleNamespace(data=_LLM_DOC, is_fallback=False)

    monkeypatch.setattr(llm, "chat_structured", _fake_chat)

    reg = await register_user(client, "sdd_owner", "sddown@example.com", "Password123!")
    headers = auth_headers(reg.json()["access_token"])
    reg2 = await register_user(client, "sdd_intruder", "sddint@example.com", "Password123!")
    headers2 = auth_headers(reg2.json()["access_token"])

    templates = (await client.get("/api/sdd/templates", headers=headers)).json()["items"]
    std = next(t for t in templates if t["name"] == "标准研发流程")
    gen = await client.post(
        "/api/sdd/documents/generate",
        headers=headers,
        json={"template_id": std["id"], "keywords": "权限隔离验证"},
    )
    assert gen.status_code == 201
    doc_id = gen.json()["id"]

    resp = await client.get(f"/api/sdd/documents/{doc_id}", headers=headers2)
    assert resp.status_code == 403
    conv = await client.post(
        f"/api/sdd/documents/{doc_id}/convert", headers=headers2, json={}
    )
    assert conv.status_code == 403
