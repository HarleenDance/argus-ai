"""Skill center + self-evolution tests (CRUD, seeding, injection, evolution engine)."""

from __future__ import annotations

from uuid import UUID

import httpx
import pytest
from sqlalchemy import select, update

from app.models.skill import Skill
from app.models.terminal import TerminalCommand, TerminalHost
from app.prompts.chat_reply import build_chat_messages
from app.prompts.terminal_agent import build_plan_messages
from app.services.skill_service import get_active_skill_prompt
from tests.conftest import auth_headers, register_user


def _skill_headers(resp: httpx.Response) -> dict:
    return auth_headers(resp.json()["access_token"])


async def _register_and_login(client: httpx.AsyncClient, username: str) -> dict:
    reg = await register_user(client, username, f"{username}@t.io", "secret123")
    assert reg.status_code == 201
    login = await client.post(
        "/api/auth/login",
        json={"username_or_email": username, "password": "secret123"},
    )
    assert login.status_code == 200
    return auth_headers(login.json()["access_token"])


@pytest.mark.asyncio
async def test_skill_list_seeds_presets(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "skill_user1")
    resp = await client.get("/api/skills", headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 3
    names = {item["name"] for item in body["items"]}
    assert names == {"简洁中文回复", "高危命令双确认", "SRE 排障流程"}
    assert all(item["is_enabled"] for item in body["items"])
    assert all(item["source"] == "preset" for item in body["items"])

    # Seeding happens only once.
    resp2 = await client.get("/api/skills", headers=headers)
    assert resp2.json()["total"] == 3


@pytest.mark.asyncio
async def test_skill_crud_and_toggle(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "skill_user2")
    res = await client.post(
        "/api/skills",
        headers=headers,
        json={
            "name": "自定义风格",
            "description": "回复带 emoji",
            "category": "chat",
            "prompt": "每条回复结尾附一个总结性 emoji。",
        },
    )
    assert res.status_code == 201
    skill = res.json()
    assert skill["is_enabled"] is True
    assert skill["source"] == "manual"

    dup = await client.post(
        "/api/skills", headers=headers, json={"name": "自定义风格", "prompt": "x"}
    )
    assert dup.status_code == 400

    off = await client.patch(f"/api/skills/{skill['id']}", headers=headers, json={"is_enabled": False})
    assert off.status_code == 200
    assert off.json()["is_enabled"] is False

    edited = await client.patch(
        f"/api/skills/{skill['id']}", headers=headers, json={"prompt": "回复结尾附两个 emoji。"}
    )
    assert edited.status_code == 200
    assert edited.json()["version"] == 2

    deleted = await client.delete(f"/api/skills/{skill['id']}", headers=headers)
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    listing = await client.get("/api/skills", headers=headers)
    assert listing.json()["total"] == 3  # presets remain


@pytest.mark.asyncio
async def test_skill_owner_isolation(client: httpx.AsyncClient) -> None:
    owner = await _register_and_login(client, "skill_owner")
    other = await _register_and_login(client, "skill_other")
    res = await client.post(
        "/api/skills",
        headers=owner,
        json={"name": "私有技能", "prompt": "仅本人可见", "category": "universal"},
    )
    skill_id = res.json()["id"]

    forbidden = await client.patch(
        f"/api/skills/{skill_id}", headers=other, json={"is_enabled": False}
    )
    assert forbidden.status_code == 403
    res403 = await client.delete(f"/api/skills/{skill_id}", headers=other)
    assert res403.status_code == 403
    listing = await client.get("/api/skills", headers=other)
    assert all(item["id"] != skill_id for item in listing.json()["items"])


@pytest.mark.asyncio
async def test_skill_feedback_counters(client: httpx.AsyncClient) -> None:
    headers = await _register_and_login(client, "skill_user3")
    skills = (await client.get("/api/skills", headers=headers)).json()["items"]
    target = skills[0]
    for _ in range(2):
        res = await client.post(
            f"/api/skills/{target['id']}/feedback", headers=headers, json={"useful": False}
        )
        assert res.status_code == 200
    res = await client.post(
        f"/api/skills/{target['id']}/feedback", headers=headers, json={"useful": True}
    )
    body = res.json()
    assert body["feedback_not_useful"] == 2
    assert body["feedback_useful"] == 1


@pytest.mark.asyncio
async def test_evolution_creates_skill_from_frequent_commands(
    client: httpx.AsyncClient, db_session
) -> None:
    headers = await _register_and_login(client, "skill_evo1")
    me = (await client.get("/api/auth/me", headers=headers)).json()
    user_id = UUID(me["id"])

    host = TerminalHost(
        owner_id=user_id, name="evo-host", host="127.0.0.1", port=22, username="root"
    )
    db_session.add(host)
    await db_session.flush()
    for _ in range(3):
        db_session.add(
            TerminalCommand(
                owner_id=user_id, host_id=host.id, command="docker ps --format json", source="manual"
            )
        )
    await db_session.commit()

    res = await client.post("/api/skills/evolve", headers=headers)
    assert res.status_code == 200
    summary = res.json()
    assert summary["created"] == 1
    assert summary["scanned_commands"] == 1

    skills = (await client.get("/api/skills", headers=headers)).json()["items"]
    evo = [s for s in skills if s["source"] == "evolution"]
    assert len(evo) == 1
    assert "docker ps" in evo[0]["name"]
    assert evo[0]["category"] == "terminal"
    assert evo[0]["is_enabled"] is True

    logs = (await client.get("/api/skills/evolution-logs", headers=headers)).json()
    assert logs["total"] == 1
    assert logs["items"][0]["event"] == "auto_created"
    assert "docker ps" in logs["items"][0]["skill_name"]

    # Idempotent: a second pass does not duplicate the skill.
    res2 = await client.post("/api/skills/evolve", headers=headers)
    assert res2.json()["created"] == 0


@pytest.mark.asyncio
async def test_evolution_disables_bad_skill(client: httpx.AsyncClient, db_session) -> None:
    headers = await _register_and_login(client, "skill_evo2")
    created = (
        await client.post(
            "/api/skills",
            headers=headers,
            json={"name": "低效技能", "prompt": "无用指导", "category": "chat"},
        )
    ).json()
    skill_id = created["id"]

    for _ in range(3):
        await client.post(f"/api/skills/{skill_id}/feedback", headers=headers, json={"useful": False})

    # Simulate usage so the pruning rule (usage>=3) triggers.
    await db_session.execute(
        update(Skill).where(Skill.id == UUID(skill_id)).values(usage_count=3)
    )
    await db_session.commit()

    res = await client.post("/api/skills/evolve", headers=headers)
    assert res.json()["disabled"] == 1

    skills = (await client.get("/api/skills", headers=headers)).json()["items"]
    bad = [s for s in skills if s["id"] == skill_id][0]
    assert bad["is_enabled"] is False

    logs = (await client.get("/api/skills/evolution-logs", headers=headers)).json()["items"]
    assert any(log["event"] == "auto_disabled" for log in logs)

    # Manual re-enable is always allowed.
    back = await client.patch(f"/api/skills/{skill_id}", headers=headers, json={"is_enabled": True})
    assert back.json()["is_enabled"] is True


@pytest.mark.asyncio
async def test_chat_and_plan_receive_skill_injection(
    client: httpx.AsyncClient, db_session
) -> None:
    """Enabled skills must be passed into LLM message assembly for chat and terminal plans."""
    headers = await _register_and_login(client, "skill_inject")
    res = await client.post(
        "/api/skills",
        headers=headers,
        json={
            "name": "注入验证",
            "description": "e2e",
            "category": "chat",
            "prompt": "INJECTION-MARKER-DO-NOT-REMOVE",
        },
    )
    assert res.status_code == 201

    me = (await client.get("/api/auth/me", headers=headers)).json()
    user_id = UUID(me["id"])

    skills = list(
        (await db_session.execute(select(Skill).where(Skill.owner_id == user_id))).scalars().all()
    )
    assert any("INJECTION-MARKER" in (s.prompt or "") for s in skills)

    ctx = await get_active_skill_prompt(db_session, user_id, "chat")
    assert ctx is not None
    assert "INJECTION-MARKER-DO-NOT-REMOVE" in ctx
    assert "注入验证" in ctx

    # terminal surface must NOT pick up a chat-only custom skill.
    ctx_terminal = await get_active_skill_prompt(db_session, user_id, "terminal")
    assert "INJECTION-MARKER" not in (ctx_terminal or "")

    messages = build_chat_messages(
        context_summary=None, history=[], user_message="hi", skill_context=ctx
    )
    assert messages[0]["role"] == "system"
    assert any("INJECTION-MARKER-DO-NOT-REMOVE" in m["content"] for m in messages)

    plan_msgs = build_plan_messages("goal", "host ctx", ctx)
    assert len(plan_msgs) == 3
    assert plan_msgs[1]["role"] == "system"
    assert "INJECTION-MARKER" in plan_msgs[1]["content"]

    # Usage counters were bumped by the chat-surface call.
    used = [s for s in skills if "INJECTION-MARKER" in (s.prompt or "")][0]
    await db_session.refresh(used)
    assert used.usage_count == 1
