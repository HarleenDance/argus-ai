"""Admin user management and platform-wide login audit endpoints."""

from __future__ import annotations

import csv
import io
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.security import hash_password
from app.db.session import get_db
from app.models.login_audit import LoginAudit
from app.models.team_ops import ProjectAudit
from app.models.user import User
from app.schemas.auth import (
    AdminResetPasswordRequest,
    LoginAuditItem,
    LoginAuditListResponse,
    UserAdminUpdateRequest,
    UserPublic,
)

router = APIRouter(prefix="/admin", tags=["admin"])


async def _require_admin(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin role required",
        )
    return current_user


class UserAdminListResponse(BaseModel):
    items: list[UserPublic]
    total: int


@router.get("/users", response_model=UserAdminListResponse)
async def list_users(
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=200, ge=1, le=500),
    _admin: User = Depends(_require_admin),
    db: AsyncSession = Depends(get_db),
) -> UserAdminListResponse:
    """List platform accounts (optional keyword search on username/email/name)."""
    filters = []
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        filters.append(
            or_(
                User.username.ilike(pattern),
                User.email.ilike(pattern),
                User.display_name.ilike(pattern),
            )
        )
    total = (await db.scalar(select(func.count(User.id)).where(*filters))) or 0
    rows = (
        await db.execute(
            select(User).where(*filters).order_by(User.created_at.asc()).limit(limit)
        )
    ).scalars().all()
    return UserAdminListResponse(items=[UserPublic.model_validate(r) for r in rows], total=total)


@router.patch("/users/{user_id}", response_model=UserPublic)
async def update_user(
    user_id: UUID,
    payload: UserAdminUpdateRequest,
    _admin: User = Depends(_require_admin),
    db: AsyncSession = Depends(get_db),
) -> UserPublic:
    """Update a user's role or activation state with self-protection guards."""
    target = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

    if payload.role is not None and payload.role != target.role:
        if target.id == _admin.id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Admins cannot change their own role",
            )
        if target.role == "admin":
            admin_count = (
                await db.scalar(select(func.count(User.id)).where(User.role == "admin"))
            ) or 0
            if admin_count <= 1:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Cannot demote the last remaining admin",
                )
        db.add(ProjectAudit(actor_id=_admin.id, action="account.role",
                            subject=f"{target.username} {target.role} → {payload.role}"))
        target.role = payload.role

    if payload.is_active is not None and payload.is_active != target.is_active:
        if target.id == _admin.id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Admins cannot disable their own account",
            )
        if not payload.is_active and target.role == "admin":
            active_admins = (
                await db.scalar(
                    select(func.count(User.id)).where(User.role == "admin", User.is_active.is_(True))
                )
            ) or 0
            if active_admins <= 1:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Cannot disable the last active admin",
                )
        db.add(ProjectAudit(actor_id=_admin.id, action="account.active",
                            subject=f"{target.username} → {'启用' if payload.is_active else '停用'}"))
        target.is_active = payload.is_active
        if not payload.is_active:
            # a disabled account must not stay locked-out forever by stale counters
            target.failed_login_count = 0
            target.locked_until = None

    # v0.25.0 monthly token quota (explicit null in the payload clears it).
    if "monthly_token_quota" in payload.model_fields_set:
        target.monthly_token_quota = payload.monthly_token_quota

    db.add(target)
    await db.commit()
    await db.refresh(target)
    return UserPublic.model_validate(target)


@router.post("/users/{user_id}/reset-password", response_model=UserPublic)
async def reset_user_password(
    user_id: UUID,
    payload: AdminResetPasswordRequest,
    _admin: User = Depends(_require_admin),
    db: AsyncSession = Depends(get_db),
) -> UserPublic:
    """Force-reset another account's password and clear lockout state."""
    target = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

    target.password_hash = hash_password(payload.new_password)
    target.failed_login_count = 0
    target.locked_until = None
    db.add(target)
    await db.commit()
    await db.refresh(target)
    return UserPublic.model_validate(target)


@router.get("/login-history", response_model=LoginAuditListResponse)
async def all_login_history(
    limit: int = Query(default=50, ge=1, le=500),
    username: str | None = Query(default=None, max_length=64),
    only_failed: bool = Query(default=False),
    _admin: User = Depends(_require_admin),
    db: AsyncSession = Depends(get_db),
) -> LoginAuditListResponse:
    """Platform-wide login audit trail with optional filters."""
    conditions = []
    if username:
        conditions.append(LoginAudit.username.contains(username))
    if only_failed:
        conditions.append(LoginAudit.ok.is_(False))

    base = select(LoginAudit)
    count_q = select(func.count(LoginAudit.id))
    for cond in conditions:
        base = base.where(cond)
        count_q = count_q.where(cond)

    total = (await db.scalar(count_q)) or 0
    rows = (
        await db.execute(base.order_by(LoginAudit.created_at.desc()).limit(limit))
    ).scalars().all()
    return LoginAuditListResponse(items=[LoginAuditItem.model_validate(r) for r in rows], total=total)


@router.get("/login-history/export")
async def export_login_history(
    limit: int = Query(default=5000, ge=1, le=20000),
    _admin: User = Depends(_require_admin),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Export the login audit trail as a UTF-8 BOM CSV file (Excel friendly)."""
    rows = (
        await db.execute(
            select(LoginAudit).order_by(LoginAudit.created_at.desc()).limit(limit)
        )
    ).scalars().all()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["time", "username", "ip", "user_agent", "ok", "reason"])
    for row in rows:
        writer.writerow(
            [
                row.created_at.isoformat(sep=" ") if row.created_at else "",
                row.username,
                row.ip,
                (row.user_agent or "")[:200],
                "yes" if row.ok else "no",
                row.reason,
            ]
        )
    content = buf.getvalue()
    return Response(
        content=f"\ufeff{content}",
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="argus-login-audit.csv"'},
    )
