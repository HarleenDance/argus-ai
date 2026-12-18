"""Alert center endpoints: list, mark-read, mark-all-read."""

from __future__ import annotations

import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete as sa_delete, func, select, true, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_db, resolve_view_scope
from app.models.notification import Notification
from app.schemas.notification import (
    NotificationClearReadResponse,
    NotificationDeleteResponse,
    NotificationItem,
    NotificationListResponse,
    NotificationReadAllResponse,
    NotificationReadResponse,
)
from app.services import reminder_service

router = APIRouter(prefix="/notifications", tags=["notifications"])

logger = logging.getLogger(__name__)

_MAX_PAGE = 100


@router.get("", response_model=NotificationListResponse)
async def list_notifications(
    scope=Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
    unread_only: bool = Query(default=False),
    limit: int = Query(default=30, ge=1, le=_MAX_PAGE),
    offset: int = Query(default=0, ge=0),
) -> NotificationListResponse:
    """List notifications (newest first) with the unread badge count."""
    # v0.26.0 WorkBuddy parity: the bell poll doubles as the periodic trigger
    # for idempotent due / milestone reminder scans (never breaks the list).
    try:
        await reminder_service.scan_due_reminders(db, user_id=scope.user.id)
    except Exception:  # pragma: no cover - defensive
        logger.warning("Reminder scan failed for user %s", scope.user.id, exc_info=True)
        await db.rollback()

    owner = true() if scope.is_admin_view else Notification.owner_id == scope.user.id
    where = owner if not unread_only else (owner & Notification.is_read.is_(False))

    rows = await db.execute(
        select(Notification)
        .where(where)
        .order_by(Notification.created_at.desc())
        .limit(limit)
        .offset(offset)
    )
    items = [NotificationItem.model_validate(n) for n in rows.scalars()]

    total = int(
        (await db.execute(select(func.count()).select_from(Notification).where(owner))).scalar_one()
    )
    unread = int(
        (
            await db.execute(
                select(func.count())
                .select_from(Notification)
                .where(owner, Notification.is_read.is_(False))
            )
        ).scalar_one()
    )
    return NotificationListResponse(items=items, total=total, unread=unread)


@router.patch("/{notification_id}/read", response_model=NotificationReadResponse)
async def mark_notification_read(
    notification_id: uuid.UUID,
    scope=Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> NotificationReadResponse:
    """Mark one notification as read (owner or admin view only)."""
    notification = (
        await db.execute(select(Notification).where(Notification.id == notification_id))
    ).scalar_one_or_none()
    if notification is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification not found")
    if not scope.is_admin_view and notification.owner_id != scope.user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your notification")

    if not notification.is_read:
        notification.is_read = True
        await db.commit()
    return NotificationReadResponse(id=notification.id, is_read=notification.is_read)


@router.post("/read-all", response_model=NotificationReadAllResponse)
async def mark_all_notifications_read(
    scope=Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> NotificationReadAllResponse:
    """Mark every visible notification as read."""
    owner = true() if scope.is_admin_view else Notification.owner_id == scope.user.id
    result = await db.execute(
        update(Notification)
        .where(owner, Notification.is_read.is_(False))
        .values(is_read=True)
    )
    await db.commit()
    return NotificationReadAllResponse(updated=int(result.rowcount or 0))


@router.delete("/{notification_id}", response_model=NotificationDeleteResponse)
async def delete_notification(
    notification_id: uuid.UUID,
    scope=Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> NotificationDeleteResponse:
    """Delete one notification (owner or admin view only)."""
    notification = (
        await db.execute(select(Notification).where(Notification.id == notification_id))
    ).scalar_one_or_none()
    if notification is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification not found")
    if not scope.is_admin_view and notification.owner_id != scope.user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your notification")

    await db.delete(notification)
    await db.commit()
    return NotificationDeleteResponse(id=notification_id, deleted=True)


@router.post("/clear-read", response_model=NotificationClearReadResponse)
async def clear_read_notifications(
    scope=Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> NotificationClearReadResponse:
    """Delete every already-read notification to keep the alert center clean."""
    owner = true() if scope.is_admin_view else Notification.owner_id == scope.user.id
    result = await db.execute(
        sa_delete(Notification).where(owner, Notification.is_read.is_(True))
    )
    await db.commit()
    return NotificationClearReadResponse(deleted=int(result.rowcount or 0))
