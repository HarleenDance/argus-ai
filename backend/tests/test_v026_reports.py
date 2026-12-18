"""v0.26.0 AI daily / weekly activity reports (WorkBuddy parity) tests.

Covers: LLM-generated report with stats injected into the prompt, upsert
semantics (regeneration overwrites the same day), deterministic fallback
without a model key, listing, per-user isolation, and validation.

LLM patches use the instance-attribute style (self-less fakes) shared by
the legacy tests.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy import select

from app.llm.client import LLMTextResult, llm
from app.models.report import ActivityReport
from app.models.user import User
from tests.conftest import auth_headers, register_user


async def _user_id(db_session: Any, username: str) -> str:
    row = (
        await db_session.execute(select(User).where(User.username == username))
    ).scalar_one()
    return str(row.id)


@pytest.mark.asyncio
async def test_report_generate_llm_and_upsert(
    client: httpx.AsyncClient,
    db_session: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """LLM report: stats reach the prompt; regeneration upserts in place."""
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
        captured["operation"] = operation
        captured.setdefault("calls", 0)
        captured["calls"] += 1
        return LLMTextResult(
            content="# AI 日报\n\n## 今日概览\n平台活动活跃。",
            model="test-model",
            prompt_tokens=20,
            completion_tokens=30,
            total_tokens=50,
            estimated_cost_usd=Decimal("0.000050"),
            latency_ms=55,
            is_fallback=False,
            status="success",
            error_message=None,
        )

    monkeypatch.setattr(llm, "chat_text", fake_chat_text)

    reg = await register_user(client, "repuser", "repuser@example.com", "Passw0rd!123")
    headers = auth_headers(reg.json()["access_token"])
    uid = await _user_id(db_session, "repuser")

    # 无 LLM 活动的当天生成日报
    resp = await client.post("/api/reports/generate", json={}, headers=headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()["item"]
    assert body["period"] == "daily"
    assert body["content"].startswith("# AI 日报")
    assert body["model_used"] == "test-model"
    assert body["is_fallback"] is False
    # 统计收集发生在 LLM 调用之前：本次生成不计入，fake 也不落 usage log
    assert body["stats"]["llm_calls"] == 0
    assert captured["operation"] == "daily_report"

    # 统计已注入 prompt（user 消息含 stats JSON）
    user_prompt = captured["messages"][0][-1]["content"]
    assert "requirements_created" in user_prompt
    assert '"llm_tokens"' in user_prompt or "llm_tokens" in user_prompt

    # 再次生成：同一天 upsert（不新增行）
    resp2 = await client.post("/api/reports/generate", json={}, headers=headers)
    assert resp2.status_code == 200
    assert resp2.json()["item"]["id"] == body["id"]

    rows = (
        (
            await db_session.execute(
                select(ActivityReport).where(ActivityReport.period == "daily")
            )
        )
        .scalars()
        .all()
    )
    daily_rows = [r for r in rows if str(r.owner_id) == str(uid)]
    assert len(daily_rows) == 1
    assert daily_rows[0].model_used == "test-model"

    # 指定过去日期生成
    today = dt.date.fromisoformat(body["report_date"])
    past = today - dt.timedelta(days=3)
    resp_past = await client.post(
        "/api/reports/generate",
        json={"period": "daily", "date": past.isoformat()},
        headers=headers,
    )
    assert resp_past.status_code == 200
    assert resp_past.json()["item"]["report_date"] == past.isoformat()

    # 非法日期 422
    resp_bad = await client.post(
        "/api/reports/generate", json={"date": "not-a-date"}, headers=headers
    )
    assert resp_bad.status_code == 422

    # 列表（按日期降序）
    resp_list = await client.get("/api/reports", headers=headers)
    assert resp_list.status_code == 200
    items = resp_list.json()["items"]
    assert len(items) == 2
    dates = [i["report_date"] for i in items]
    assert dates == sorted(dates, reverse=True)

    # 单条读取
    resp_one = await client.get(f"/api/reports/{items[0]['id']}", headers=headers)
    assert resp_one.status_code == 200
    assert resp_one.json()["id"] == items[0]["id"]

    # 404
    resp_missing = await client.get(
        "/api/reports/00000000-0000-0000-0000-000000000000", headers=headers
    )
    assert resp_missing.status_code == 404

    # 匿名拒绝
    resp_anon = await client.get("/api/reports")
    assert resp_anon.status_code == 401


@pytest.mark.asyncio
async def test_report_weekly_and_fallback(
    client: httpx.AsyncClient,
    db_session: Any,
) -> None:
    """Weekly period spans 7 days; no key degrades to the deterministic report."""
    reg = await register_user(client, "repuser2", "repuser2@example.com", "Passw0rd!123")
    headers = auth_headers(reg.json()["access_token"])

    resp = await client.post(
        "/api/reports/generate", json={"period": "weekly"}, headers=headers
    )
    assert resp.status_code == 200, resp.text
    item = resp.json()["item"]
    assert item["period"] == "weekly"
    # 无 BYOK key -> fallback（chat_text 内部降级或直接异常路径）
    assert "AI 周报" in item["content"]
    assert "统计窗口" in item["content"]
    assert isinstance(item["stats"], dict)
    assert "requirements_created" in item["stats"]

    # 周报列表过滤
    resp_list = await client.get("/api/reports?period=weekly", headers=headers)
    assert resp_list.status_code == 200
    assert all(i["period"] == "weekly" for i in resp_list.json()["items"])


@pytest.mark.asyncio
async def test_report_isolation(
    client: httpx.AsyncClient,
) -> None:
    """User B cannot read user A's reports."""
    reg_a = await register_user(client, "repusera", "repusera@example.com", "Passw0rd!123")
    headers_a = auth_headers(reg_a.json()["access_token"])
    resp = await client.post("/api/reports/generate", json={}, headers=headers_a)
    assert resp.status_code == 200
    report_id = resp.json()["item"]["id"]

    reg_b = await register_user(client, "repuserb", "repuserb@example.com", "Passw0rd!123")
    headers_b = auth_headers(reg_b.json()["access_token"])
    resp_b = await client.get(f"/api/reports/{report_id}", headers=headers_b)
    assert resp_b.status_code == 404
    resp_b_list = await client.get("/api/reports", headers=headers_b)
    assert resp_b_list.json()["total"] == 0
