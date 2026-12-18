"""Notification schemas for the alert center."""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

VALID_NOTIFICATION_TYPES = ("info", "success", "warning", "critical")


class NotificationItem(BaseModel):
    """A single alert row."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    type: str
    title: str
    body: str
    source: str
    is_read: bool
    created_at: datetime


class NotificationListResponse(BaseModel):
    """Paged notifications plus unread count for the bell badge."""

    items: list[NotificationItem]
    total: int
    unread: int


class NotificationReadResponse(BaseModel):
    """Result of marking one notification as read."""

    id: uuid.UUID
    is_read: bool


class NotificationReadAllResponse(BaseModel):
    """Result of marking every notification as read."""

    updated: int = Field(..., ge=0)


class NotificationDeleteResponse(BaseModel):
    """Result of deleting one notification."""

    id: uuid.UUID
    deleted: bool = True


class NotificationClearReadResponse(BaseModel):
    """Result of deleting every already-read notification."""

    deleted: int = Field(..., ge=0)
