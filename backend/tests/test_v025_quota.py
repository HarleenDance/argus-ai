"""v0.25.0 monthly token quota: admin config, invocation gate, usage dashboard."""

from __future__ import annotations

from decimal import Decimal
from uuid import UUID

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.llm.client import LLMQuotaExceededError, _check_monthly_quota, llm
from app.models.llm_usage import LLMUsageLog
from app.models.user import User
from app.prompts.sdd_decompose import LLMDecomposeOutput
from tests.conftest import auth_headers, register_user

_FALLBACK_DECOMPOSE = LLMDecomposeOutput(
    tasks=[
        {
            "title": "降级任务",
            "description": "配额耗尽时的确定性输出",
            "acceptance_criteria": ["可执行"],
        }
    ]
)


async def _user_id(db: AsyncSession, username: str) -> UUID:
    row = (await db.execute(select(User).where(User.username == username))).scalar_one()
    return row.id


def _usage(user_id: UUID, tokens: int, *, status: str = "success") -> LLMUsageLog:
    return LLMUsageLog(
        user_id=user_id,
        operation="code_review",
        model="test-model",
        prompt_tokens=tokens - 1,
        completion_tokens=1,
        total_tokens=tokens,
        estimated_cost_usd=Decimal("0.000010"),
        latency_ms=12,
        status=status,
        is_fallback=status != "success",
    )


@pytest.mark.asyncio
async def test_quota_admin_patch_and_usage_dashboard(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """Admin sets/clears the quota; user and admin usage views report it correctly."""

    # First registered user becomes admin automatically.
    reg_admin = await register_user(client, "quota_admin", "qadmin@example.com", "Password123!")
    assert reg_admin.status_code == 201
    headers_admin = auth_headers(reg_admin.json()["access_token"])
    reg_user = await register_user(client, "quota_user", "quser@example.com", "Password123!")
    headers_user = auth_headers(reg_user.json()["access_token"])
    user_id = await _user_id(db_session, "quota_user")

    # Non-admin cannot touch quotas.
    denied = await client.patch(
        f"/api/admin/users/{user_id}", headers=headers_user, json={"monthly_token_quota": 10}
    )
    assert denied.status_code == 403

    patched = await client.patch(
        f"/api/admin/users/{user_id}", headers=headers_admin, json={"monthly_token_quota": 10}
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["monthly_token_quota"] == 10

    # Burn past the quota this month.
    db_session.add_all([_usage(user_id, 4), _usage(user_id, 8)])
    await db_session.commit()

    usage = await client.get("/api/stats/usage", headers=headers_user)
    assert usage.status_code == 200, usage.text
    body = usage.json()
    assert body["quota"] == 10
    assert body["quota_used"] == 12
    assert body["quota_remaining"] == -2
    assert body["month_tokens"] == 12
    assert body["month_calls"] == 2
    assert body["window_days"] == 30
    assert body["by_model"][0]["model"] == "test-model"
    assert body["by_model"][0]["calls"] == 2
    assert body["by_model"][0]["total_tokens"] == 12
    assert body["by_model"][0]["fallback_calls"] == 0
    assert body["by_day"][-1]["total_tokens"] == 12
    assert body["by_operation"][0]["operation"] == "code_review"
    assert body["by_operation"][0]["total_tokens"] == 12

    # Another plain user sees only their own (empty) usage and no quota.
    reg_other = await register_user(client, "quota_other", "qother@example.com", "Password123!")
    other = await client.get(
        "/api/stats/usage", headers=auth_headers(reg_other.json()["access_token"])
    )
    other_body = other.json()
    assert other_body["quota"] is None
    assert other_body["month_tokens"] == 0

    # Admin view aggregates the platform and reports no per-account quota.
    admin_view = await client.get("/api/stats/usage?view=admin", headers=headers_admin)
    admin_body = admin_view.json()
    assert admin_view.status_code == 200
    assert admin_body["quota"] is None
    assert admin_body["month_tokens"] == 12
    assert admin_body["month_calls"] == 2

    # Days window parameter is validated.
    for bad_days in ("0", "366"):
        invalid = await client.get(
            f"/api/stats/usage?days={bad_days}", headers=headers_user
        )
        assert invalid.status_code == 422

    # Explicit null clears the quota back to unlimited.
    cleared = await client.patch(
        f"/api/admin/users/{user_id}", headers=headers_admin, json={"monthly_token_quota": None}
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["monthly_token_quota"] is None
    after_clear = await client.get("/api/stats/usage", headers=headers_user)
    assert after_clear.json()["quota"] is None
    assert after_clear.json()["quota_remaining"] is None


@pytest.mark.asyncio
async def test_quota_gate_fallback_error_and_recovery(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Over-quota invocations serve fallback (logged as quota_exceeded) or raise."""

    reg_admin = await register_user(client, "gate_admin", "gadmin@example.com", "Password123!")
    headers_admin = auth_headers(reg_admin.json()["access_token"])
    reg_user = await register_user(client, "gate_user", "guser@example.com", "Password123!")
    user_id = await _user_id(db_session, "gate_user")

    patched = await client.patch(
        f"/api/admin/users/{user_id}", headers=headers_admin, json={"monthly_token_quota": 10}
    )
    assert patched.status_code == 200

    # Under quota: the gate stays open.
    db_session.add(_usage(user_id, 5))
    await db_session.commit()
    open_gate, open_msg = await _check_monthly_quota(db_session, user_id)
    assert open_gate is False
    assert open_msg == ""

    # Over quota: fallback_on_error=True serves the deterministic output.
    db_session.add(_usage(user_id, 7))
    await db_session.commit()
    monkeypatch.setattr(settings, "LLM_API_KEY", "test-key")

    res = await llm.chat_structured(
        messages=[{"role": "user", "content": "拆解需求"}],
        response_model=LLMDecomposeOutput,
        fallback_fn=lambda: _FALLBACK_DECOMPOSE,
        operation="sdd_decompose",
        db=db_session,
        user_id=user_id,
        fallback_on_error=True,
    )
    assert res.is_fallback is True
    assert res.status == "fallback"
    assert res.model == "deterministic-fallback"
    assert res.data.tasks[0].title == "降级任务"
    assert "配额" in (res.error_message or "")

    quota_logs = (
        await db_session.execute(
            select(func.count(LLMUsageLog.id)).where(
                LLMUsageLog.user_id == user_id,
                LLMUsageLog.status == "quota_exceeded",
            )
        )
    ).scalar_one()
    assert quota_logs == 1

    # fallback_on_error=False raises a clean quota error without double logging.
    with pytest.raises(LLMQuotaExceededError) as exc_info:
        await llm.chat_structured(
            messages=[{"role": "user", "content": "拆解需求"}],
            response_model=LLMDecomposeOutput,
            fallback_fn=lambda: _FALLBACK_DECOMPOSE,
            operation="sdd_decompose",
            db=db_session,
            user_id=user_id,
            fallback_on_error=False,
        )
    assert "配额" in str(exc_info.value)
    quota_logs_after = (
        await db_session.execute(
            select(func.count(LLMUsageLog.id)).where(
                LLMUsageLog.user_id == user_id,
                LLMUsageLog.status == "quota_exceeded",
            )
        )
    ).scalar_one()
    assert quota_logs_after == 1

    # quota_exceeded logs do not count toward usage, so the meter never inflates.
    used = (
        await db_session.execute(
            select(func.coalesce(func.sum(LLMUsageLog.total_tokens), 0)).where(
                LLMUsageLog.user_id == user_id,
                LLMUsageLog.status != "quota_exceeded",
            )
        )
    ).scalar_one()
    assert used == 12

    # Clearing the quota reopens the gate.
    cleared = await client.patch(
        f"/api/admin/users/{user_id}", headers=headers_admin, json={"monthly_token_quota": None}
    )
    assert cleared.status_code == 200
    reopened, reopened_msg = await _check_monthly_quota(db_session, user_id)
    assert reopened is False
    assert reopened_msg == ""

    # And a fresh user with no quota never trips the gate.
    await register_user(client, "gate_free", "gfree@example.com", "Password123!")
    free_id = await _user_id(db_session, "gate_free")
    gate_free, _ = await _check_monthly_quota(db_session, free_id)
    assert gate_free is False
