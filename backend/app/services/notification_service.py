"""Notification helpers shared by background runners (alert center v0.15)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.notification import Notification

_SEVERITY_TO_TYPE = {
    "critical": "critical",
    "high": "critical",
    "medium": "warning",
    "low": "warning",
    "info": "info",
}

_VALID_TYPES = ("info", "success", "warning", "critical")


def add_notification(
    session: AsyncSession,
    *,
    owner_id: UUID | None,
    type: str,
    title: str,
    body: str = "",
    source: str = "",
) -> None:
    """Queue a notification in the current transaction (caller commits).

    owner_id None is skipped (orphan events, e.g. deleted users).
    """
    if owner_id is None:
        return
    if type not in _VALID_TYPES:
        type = "info"
    session.add(
        Notification(
            owner_id=owner_id,
            type=type,
            title=title[:255],
            body=body[:2000],
            source=source[:64],
            is_read=False,
        )
    )


def notification_type_for_issues(severities: list[str]) -> str:
    """Map the worst issue severity to an alert level."""
    worst = "info"
    for severity in severities:
        mapped = _SEVERITY_TO_TYPE.get(str(severity).lower(), "info")
        if mapped == "critical":
            return "critical"
        if mapped == "warning":
            worst = "warning"
    return worst
