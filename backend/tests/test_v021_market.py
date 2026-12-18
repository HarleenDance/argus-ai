"""v0.21.0 plugin marketplace: catalog, install lifecycle, AI search, isolation."""

from __future__ import annotations

from decimal import Decimal
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select, update

from app.llm.client import LLMTextResult
from app.models.market import PluginInstall
from app.models.skill import Skill
from app.models.user import User
from app.services import skill_service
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


@pytest.mark.asyncio
async def test_catalog_browse_filters_and_sort(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "mk_v21_browse")

    res = await client.get("/api/market/plugins", headers=headers)
    assert res.status_code == 200
    body = res.json()
    assert body["total"] >= 10
    assert {"key": "review", "label": "代码审查"} in body["categories"]

    # Popular sort: featured plugins first.
    popular = await client.get(
        "/api/market/plugins", headers=headers, params={"sort": "popular"}
    )
    items = popular.json()["items"]
    assert items[0]["featured"] is True

    # Category filter narrows the catalog.
    review = await client.get(
        "/api/market/plugins", headers=headers, params={"category": "security"}
    )
    security_items = review.json()["items"]
    assert security_items and all(i["category"] == "security" for i in security_items)

    # Keyword search hits name/description/tags.
    hit = await client.get(
        "/api/market/plugins", headers=headers, params={"q": "pytest"}
    )
    assert hit.json()["total"] == 1
    assert hit.json()["items"][0]["slug"] == "test-generator"

    # Nothing installed yet.
    assert all(i["installed"] is False for i in items)


@pytest.mark.asyncio
async def test_plugin_detail_previews_skill_prompts(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "mk_v21_detail")

    res = await client.get("/api/market/plugins/code-review-pro", headers=headers)
    assert res.status_code == 200
    body = res.json()
    assert body["name"] == "代码审查专家"
    assert body["installed"] is False
    assert body["skill_count"] == len(body["skills"]) >= 1
    # DSH-style transparency: full prompt visible BEFORE install.
    assert all(s["prompt"] for s in body["skills"])
    assert body["category_label"] == "代码审查"

    missing = await client.get("/api/market/plugins/does-not-exist", headers=headers)
    assert missing.status_code == 404


@pytest.mark.asyncio
async def test_install_creates_market_skills_and_idempotent(
    client: httpx.AsyncClient, db_session
) -> None:
    headers = await _register_and_login(client, "mk_v21_install")

    res = await client.post("/api/market/plugins/test-generator/install", headers=headers)
    assert res.status_code == 201
    body = res.json()
    assert body["replaced"] is False
    assert body["install"]["plugin_slug"] == "test-generator"
    assert body["install"]["is_enabled"] is True
    assert body["install"]["skill_count"] == len(body["created_skills"]) == 1
    assert body["created_skills"][0]["source"] == "market"

    # Skills landed in the skill center, enabled and injectable.
    user_id = await _get_user_id(db_session, "mk_v21_install")
    prompt = await skill_service.get_active_skill_prompt(db_session, user_id, "universal")
    assert prompt is not None
    assert "测试金字塔生成法" in prompt

    skills = await client.get("/api/skills", headers=headers)
    names = [s["name"] for s in skills.json()["items"]]
    assert "测试金字塔生成法" in names

    # Same version re-install is rejected with a friendly 409.
    again = await client.post("/api/market/plugins/test-generator/install", headers=headers)
    assert again.status_code == 409

    # Catalog now reflects the installed state.
    listing = await client.get("/api/market/plugins", headers=headers)
    item = next(i for i in listing.json()["items"] if i["slug"] == "test-generator")
    assert item["installed"] is True and item["enabled"] is True
    assert item["update_available"] is False

    unknown = await client.post("/api/market/plugins/nope/install", headers=headers)
    assert unknown.status_code == 404


@pytest.mark.asyncio
async def test_toggle_and_uninstall_lifecycle(
    client: httpx.AsyncClient, db_session
) -> None:
    headers = await _register_and_login(client, "mk_v21_toggle")

    install = (
        await client.post("/api/market/plugins/sre-troubleshoot/install", headers=headers)
    ).json()
    install_id = install["install"]["id"]

    # Disable via PATCH: install and every bundled skill switch off together.
    off = await client.patch(
        f"/api/market/installs/{install_id}", headers=headers, json={"is_enabled": False}
    )
    assert off.status_code == 200
    assert off.json()["is_enabled"] is False

    user_id = await _get_user_id(db_session, "mk_v21_toggle")
    skills = list(
        (
            await db_session.execute(
                select(Skill).where(Skill.owner_id == user_id, Skill.source == "market")
            )
        )
        .scalars()
        .all()
    )
    assert skills and all(s.is_enabled is False for s in skills)

    # Uninstall removes the install AND exactly its market skills.
    removed = await client.delete(f"/api/market/installs/{install_id}", headers=headers)
    assert removed.status_code == 200
    assert removed.json()["deleted"] is True
    assert removed.json()["removed_skills"] == len(skills)

    left = (
        await db_session.execute(
            select(Skill).where(Skill.owner_id == user_id, Skill.source == "market")
        )
    ).scalars()
    assert list(left) == []

    installs = await client.get("/api/market/installs", headers=headers)
    assert installs.json()["total"] == 0


@pytest.mark.asyncio
async def test_cross_user_isolation(client: httpx.AsyncClient) -> None:
    alice = await _register_and_login(client, "mk_v21_alice")
    bob = await _register_and_login(client, "mk_v21_bob")

    install = (
        await client.post("/api/market/plugins/commit-helper/install", headers=alice)
    ).json()
    install_id = install["install"]["id"]

    # Bob sees the catalog as not installed and cannot touch Alice's install.
    bob_listing = await client.get("/api/market/plugins", headers=bob)
    item = next(i for i in bob_listing.json()["items"] if i["slug"] == "commit-helper")
    assert item["installed"] is False

    forbidden = await client.patch(
        f"/api/market/installs/{install_id}", headers=bob, json={"is_enabled": False}
    )
    assert forbidden.status_code == 403

    gone = await client.delete(f"/api/market/installs/{install_id}", headers=bob)
    assert gone.status_code == 403

    alice_installs = await client.get("/api/market/installs", headers=alice)
    assert alice_installs.json()["total"] == 1


@pytest.mark.asyncio
async def test_version_update_replaces_skills(client: httpx.AsyncClient, db_session) -> None:
    headers = await _register_and_login(client, "mk_v21_update")
    user_id = await _get_user_id(db_session, "mk_v21_update")

    first = (
        await client.post("/api/market/plugins/code-review-pro/install", headers=headers)
    ).json()
    first_skill_ids = {s["id"] for s in first["created_skills"]}

    # Simulate an outdated installed version (catalog moved ahead).
    await db_session.execute(
        update(PluginInstall)
        .where(PluginInstall.owner_id == user_id)
        .values(plugin_version="1.0.0")
    )
    await db_session.commit()

    installs = (await client.get("/api/market/installs", headers=headers)).json()["items"]
    assert installs[0]["update_available"] is True

    second = (
        await client.post("/api/market/plugins/code-review-pro/install", headers=headers)
    ).json()
    assert second["replaced"] is True
    second_skill_ids = {s["id"] for s in second["created_skills"]}
    assert second_skill_ids != first_skill_ids

    rows = (
        await db_session.execute(
            select(Skill.id).where(Skill.owner_id == user_id, Skill.source == "market")
        )
    ).scalars()
    assert set(str(r) for r in rows) == second_skill_ids


@pytest.mark.asyncio
async def test_ai_search_uses_llm_ranking(client: httpx.AsyncClient, monkeypatch) -> None:
    headers = await _register_and_login(client, "mk_v21_aisearch")

    calls: list[dict] = []

    async def fake_chat_text(**kwargs):
        calls.append(kwargs)
        return _text_result('["test-generator", "code-review-pro"]')

    monkeypatch.setattr("app.services.market_service.llm.chat_text", fake_chat_text)

    res = await client.post(
        "/api/market/search", headers=headers, json={"query": "帮我写测试和代码审查"}
    )
    assert res.status_code == 200
    body = res.json()
    assert body["used_ai"] is True
    assert [i["slug"] for i in body["items"]] == ["test-generator", "code-review-pro"]
    assert calls[0]["operation"] == "market_search"
    # The model saw the catalog digest in the system prompt.
    assert "test-generator" in calls[0]["messages"][0]["content"]


@pytest.mark.asyncio
async def test_ai_search_keyword_fallback_without_provider(
    client: httpx.AsyncClient,
) -> None:
    headers = await _register_and_login(client, "mk_v21_kwsearch")

    # No provider configured and no monkeypatched LLM: chat_text runs the
    # fallback_fn, which produces the same keyword-ranked shape.
    res = await client.post(
        "/api/market/search", headers=headers, json={"query": "提交 commit 信息规范"}
    )
    assert res.status_code == 200
    body = res.json()
    assert body["used_ai"] is False
    assert "关键词" in body["message"]
    slugs = [i["slug"] for i in body["items"]]
    assert "commit-helper" in slugs
    assert slugs.index("commit-helper") == 0

    # Whitespace-only query is normalized to an empty result, not an error.
    blank = await client.post("/api/market/search", headers=headers, json={"query": "  "})
    assert blank.status_code == 200
    assert blank.json()["items"] == []
