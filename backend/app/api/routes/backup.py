"""Admin backup endpoints: full JSON export, manual snapshot, backup listing."""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import Response
from pydantic import BaseModel

from app.api.deps import get_current_user
from app.core.config import settings
from app.db.session import async_session_factory
from app.models.user import User
from app.services import backup_service

router = APIRouter(prefix="/admin/backup", tags=["backup"])


def _require_admin(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Admin role required for backups"
        )
    return current_user


class BackupRunResponse(BaseModel):
    filename: str
    size_bytes: int
    path: str


class BackupEntry(BaseModel):
    filename: str
    size_bytes: int
    created_at: str


class BackupListResponse(BaseModel):
    items: list[BackupEntry]
    dir: str
    keep_count: int
    interval_hours: int
    enabled: bool


@router.get("/export")
async def export_backup(
    _admin: User = Depends(_require_admin),
) -> Response:
    """Download the full business-data backup as one JSON document."""
    payload = await backup_service.build_backup_payload(async_session_factory)
    content = backup_service.render_backup_json(payload)
    total = sum(int(n) for n in payload["meta"]["counts"].values())
    stamp = payload["meta"]["exported_at"][:19].replace(":", "").replace("-", "")
    return Response(
        content,
        media_type="application/json",
        headers={
            "Content-Disposition": f'attachment; filename="argus-backup-{stamp}.json"',
            "X-Argus-Backup-Rows": str(total),
        },
    )


@router.post("/run", response_model=BackupRunResponse)
async def run_backup_now(
    _admin: User = Depends(_require_admin),
) -> BackupRunResponse:
    """Write one backup snapshot to the configured BACKUP_DIR immediately."""
    try:
        target: Path = await backup_service.run_backup(async_session_factory)
    except Exception as exc:  # noqa: BLE001 - disk failures surface as 502
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=f"备份写入失败：{exc}"
        ) from exc
    return BackupRunResponse(
        filename=target.name,
        size_bytes=target.stat().st_size,
        path=str(target),
    )


@router.get("/list", response_model=BackupListResponse)
async def list_backups(
    _admin: User = Depends(_require_admin),
) -> BackupListResponse:
    entries = backup_service.list_backups()
    return BackupListResponse(
        items=[BackupEntry(**e) for e in entries],
        dir=backup_service.backup_dir().as_posix(),
        keep_count=int(settings.BACKUP_KEEP_COUNT),
        interval_hours=int(settings.BACKUP_INTERVAL_HOURS),
        enabled=bool(settings.BACKUP_ENABLED),
    )
