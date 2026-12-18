"""v0.26.0 custom instruction library (Trae parity) tests."""

from __future__ import annotations

import httpx
import pytest

from tests.conftest import auth_headers, register_user


@pytest.mark.asyncio
async def test_instruction_crud_flow(client: httpx.AsyncClient) -> None:
    """Create → duplicate 409 → list → update → use counter → delete → 404."""
    reg = await register_user(client, "libowner", "libowner@example.com", "Passw0rd!123")
    token = reg.json()["access_token"]
    headers = auth_headers(token)

    # 1. 创建
    resp = await client.post(
        "/api/instructions",
        json={
            "name": "代码风格审查",
            "description": "按团队规范审查当前文件",
            "content": "请按照 PEP8 与团队规范审查当前代码，列出问题与修复建议。",
        },
        headers=headers,
    )
    assert resp.status_code == 201
    item = resp.json()
    assert item["name"] == "代码风格审查"
    assert item["usage_count"] == 0
    instruction_id = item["id"]

    # 2. 同名冲突 -> 409（提示改为更新）
    resp_dup = await client.post(
        "/api/instructions",
        json={"name": "代码风格审查", "content": "dup"},
        headers=headers,
    )
    assert resp_dup.status_code == 409

    # 3. 列表
    resp_list = await client.get("/api/instructions", headers=headers)
    assert resp_list.status_code == 200
    assert resp_list.json()["total"] == 1
    assert resp_list.json()["items"][0]["id"] == instruction_id

    # 4. 更新（改名 + 改内容；改名后原名可复用）
    resp_update = await client.put(
        f"/api/instructions/{instruction_id}",
        json={"name": "深度代码审查", "content": "请深度审查代码的安全性与性能。"},
        headers=headers,
    )
    assert resp_update.status_code == 200
    assert resp_update.json()["name"] == "深度代码审查"
    assert "安全" in resp_update.json()["content"]

    # 5. 使用计数：每次插入聊天输入时 +1
    resp_use1 = await client.post(f"/api/instructions/{instruction_id}/use", headers=headers)
    assert resp_use1.status_code == 200
    assert resp_use1.json()["usage_count"] == 1
    resp_use2 = await client.post(f"/api/instructions/{instruction_id}/use", headers=headers)
    assert resp_use2.json()["usage_count"] == 2

    # 6. 删除后 404
    resp_del = await client.delete(f"/api/instructions/{instruction_id}", headers=headers)
    assert resp_del.status_code == 204
    resp_list2 = await client.get("/api/instructions", headers=headers)
    assert resp_list2.json()["total"] == 0
    resp_use_gone = await client.post(f"/api/instructions/{instruction_id}/use", headers=headers)
    assert resp_use_gone.status_code == 404


@pytest.mark.asyncio
async def test_instruction_isolation_and_auth(client: httpx.AsyncClient) -> None:
    """Library entries are personal: other users get 404 and lists stay empty;
    anonymous calls 401."""
    reg_a = await register_user(client, "liba", "liba@example.com", "Passw0rd!123")
    reg_b = await register_user(client, "libb", "libb@example.com", "Passw0rd!123")
    token_a = reg_a.json()["access_token"]
    token_b = reg_b.json()["access_token"]

    resp = await client.post(
        "/api/instructions",
        json={"name": "私有指令", "content": "A 的私有提示词"},
        headers=auth_headers(token_a),
    )
    assert resp.status_code == 201
    instruction_id = resp.json()["id"]

    # B 的列表为空（看不到 A 的条目）
    resp_b_list = await client.get("/api/instructions", headers=auth_headers(token_b))
    assert resp_b_list.json()["total"] == 0

    # B 对 A 的条目更新 / 使用 / 删除一律 404
    resp_b_update = await client.put(
        f"/api/instructions/{instruction_id}",
        json={"content": "hijack"},
        headers=auth_headers(token_b),
    )
    assert resp_b_update.status_code == 404
    resp_b_use = await client.post(
        f"/api/instructions/{instruction_id}/use", headers=auth_headers(token_b)
    )
    assert resp_b_use.status_code == 404
    resp_b_del = await client.delete(
        f"/api/instructions/{instruction_id}", headers=auth_headers(token_b)
    )
    assert resp_b_del.status_code == 404

    # 匿名 -> 401
    resp_anon = await client.get("/api/instructions")
    assert resp_anon.status_code == 401

    # 校验失败（空名 / 空内容）-> 422
    resp_bad = await client.post(
        "/api/instructions",
        json={"name": "", "content": ""},
        headers=auth_headers(token_a),
    )
    assert resp_bad.status_code == 422
