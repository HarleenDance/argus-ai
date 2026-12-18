"""v0.25.0 data backup: JSON export, disk snapshots, pruning, RBAC."""

from __future__ import annotations

import json
import os
from decimal import Decimal
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import settings
from app.models.knowledge import TeamKnowledge
from app.models.llm_usage import LLMUsageLog
from app.models.user import User
from app.services import backup_service
from tests.conftest import auth_headers, register_user

_OLD_MTIME = 1577836800  # 2020-01-01T00:00:00Z


def _wire_test_factory(monkeypatch: pytest.MonkeyPatch, test_engine) -> async_sessionmaker:
    """Point the backup routes' session factory at the isolated test engine."""
    factory = async_sessionmaker(bind=test_engine, class_=AsyncSession, expire_on_commit=False)
    import app.api.routes.backup as backup_route

    monkeypatch.setattr(backup_route, "async_session_factory", factory)
    return factory


async def _user_id(db: AsyncSession, username: str) -> UUID:
    row = (await db.execute(select(User).where(User.username == username))).scalar_one()
    return row.id


@pytest.mark.asyncio
async def test_export_backup_json(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Admin exports the full backup; secrets are stripped; non-admin is 403."""

    _wire_test_factory(monkeypatch, test_engine)

    reg_admin = await register_user(client, "bk_admin", "bkadmin@example.com", "Password123!")
    headers_admin = auth_headers(reg_admin.json()["access_token"])
    reg_user = await register_user(client, "bk_user", "bkuser@example.com", "Password123!")
    headers_user = auth_headers(reg_user.json()["access_token"])
    user_id = await _user_id(db_session, "bk_user")

    db_session.add(
        TeamKnowledge(
            owner_id=user_id,
            k_type="lesson",
            title="备份样例",
            content="备份内容",
            source="human",
        )
    )
    db_session.add(
        LLMUsageLog(
            user_id=user_id,
            operation="code_review",
            model="test-model",
            total_tokens=10,
            estimated_cost_usd=Decimal("0.000010"),
            status="success",
        )
    )
    await db_session.commit()

    # Non-admin cannot export.
    denied = await client.get("/api/admin/backup/export", headers=headers_user)
    assert denied.status_code == 403

    exported = await client.get("/api/admin/backup/export", headers=headers_admin)
    assert exported.status_code == 200, exported.text
    assert exported.headers["content-type"].startswith("application/json")
    assert "attachment" in exported.headers["content-disposition"]

    payload = json.loads(exported.content.decode("utf-8"))
    assert payload["meta"]["app"] == settings.APP_NAME
    counts = payload["meta"]["counts"]
    assert counts["users"] == 2
    assert counts["team_knowledge"] == 1
    assert counts["llm_usage_logs"] == 1
    assert "llm_providers" in payload["meta"]["excluded_tables"]

    # Password hashes are never exported.
    for user_row in payload["users"]:
        assert "password_hash" not in user_row
        assert user_row["username"] in ("bk_admin", "bk_user")

    assert payload["team_knowledge"][0]["title"] == "备份样例"
    assert payload["llm_usage_logs"][0]["estimated_cost_usd"] == "0.000010"


@pytest.mark.asyncio
async def test_run_backup_list_and_prune(
    client: httpx.AsyncClient,
    test_engine,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Manual snapshot lands on disk, gets listed, and old files are pruned."""

    reg_admin = await register_user(client, "bk2_admin", "bk2admin@example.com", "Password123!")
    headers_admin = auth_headers(reg_admin.json()["access_token"])

    backup_root = tmp_path / "backups"
    monkeypatch.setattr(settings, "BACKUP_DIR", str(backup_root))
    monkeypatch.setattr(settings, "BACKUP_KEEP_COUNT", 2)

    # Empty listing.
    empty = await client.get("/api/admin/backup/list", headers=headers_admin)
    assert empty.status_code == 200
    assert empty.json()["items"] == []
    assert empty.json()["enabled"] is True
    assert empty.json()["keep_count"] == 2

    # Wire the backup routes to the isolated test engine for the snapshot.
    test_factory = _wire_test_factory(monkeypatch, test_engine)

    run = await client.post("/api/admin/backup/run", headers=headers_admin)
    assert run.status_code == 200, run.text
    run_body = run.json()
    assert run_body["filename"].startswith("argus-backup-")
    assert run_body["filename"].endswith(".json")
    assert run_body["size_bytes"] > 0
    target = backup_root / run_body["filename"]
    assert target.exists()
    assert json.loads(target.read_text(encoding="utf-8"))["meta"]["counts"]["users"] == 1

    # Seed stale fake backups (with old mtimes) and prune down to the keep limit.
    for i in range(4):
        stale = backup_root / f"argus-backup-2020010{i}-000000.json"
        stale.write_text("{}", encoding="utf-8")
        os.utime(stale, (_OLD_MTIME, _OLD_MTIME))

    pruned = backup_service.prune_old_backups(backup_root, keep=2)
    assert pruned == 3
    remaining = backup_service.list_backups(backup_root)
    assert len(remaining) == 2
    assert remaining[0]["filename"] == run_body["filename"]

    # Scheduler start/stop is safe and idempotent.
    task = backup_service.start_backup_scheduler(test_factory)
    assert task is not None
    again = backup_service.start_backup_scheduler(test_factory)
    assert again is task
    backup_service.stop_backup_scheduler()
    assert backup_service._backup_task is None
