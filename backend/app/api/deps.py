"""Authentication and dual-view RBAC dependencies."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Query, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import decode_access_token
from app.db.session import get_db
from app.models.user import User

bearer_scheme = HTTPBearer(auto_error=False)

_AUTH_HEADERS = {"WWW-Authenticate": "Bearer"}


@dataclass(frozen=True)
class ViewScope:
    """Resolved request authorization and dual-view data scope."""

    view: Literal["user", "admin"]
    user: User

    @property
    def is_admin_view(self) -> bool:
        return self.view == "admin"

    @property
    def owner_filter_id(self) -> UUID | None:
        return None if self.view == "admin" else self.user.id


def _unauthorized(detail: str = "Invalid or missing authentication credentials") -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers=_AUTH_HEADERS,
    )


async def _load_user_from_token(token: str, db: AsyncSession) -> User:
    try:
        payload = decode_access_token(token)
        user_id = UUID(str(payload["sub"]))
    except (jwt.PyJWTError, KeyError, ValueError, TypeError) as exc:
        raise _unauthorized("Invalid or expired authentication token") from exc

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()
    if user is None:
        raise _unauthorized("Authenticated user no longer exists")
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account has been disabled by an administrator",
        )
    return user


async def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
) -> User:
    """Authenticate request via Authorization: Bearer <token>."""
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials.strip():
        raise _unauthorized("Authentication required")
    return await _load_user_from_token(credentials.credentials.strip(), db)


async def resolve_stream_scope_with_db(
    *,
    credentials: HTTPAuthorizationCredentials | None,
    token: str | None,
    view: Literal["user", "admin"],
    db: AsyncSession,
) -> ViewScope:
    """Authenticate and enforce ?view=user|admin RBAC isolation using an explicit session."""
    raw_token: str | None = None
    if credentials is not None and credentials.scheme.lower() == "bearer" and credentials.credentials.strip():
        raw_token = credentials.credentials.strip()
    elif token is not None and token.strip():
        raw_token = token.strip()

    if not raw_token:
        raise _unauthorized("Authentication required")
    current_user = await _load_user_from_token(raw_token, db)
    if view == "admin" and current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin role required for admin view",
        )
    return ViewScope(view=view, user=current_user)


async def get_current_user_stream(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    token: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> User:
    """Authenticate SSE stream requests via Bearer header or ?token= query parameter."""
    raw_token: str | None = None
    if credentials is not None and credentials.scheme.lower() == "bearer" and credentials.credentials.strip():
        raw_token = credentials.credentials.strip()
    elif token is not None and token.strip():
        raw_token = token.strip()

    if not raw_token:
        raise _unauthorized("Authentication required")
    return await _load_user_from_token(raw_token, db)


async def resolve_view_scope(
    view: Literal["user", "admin"] = Query(default="user"),
    current_user: User = Depends(get_current_user),
) -> ViewScope:
    """Enforce ?view=user|admin RBAC isolation."""
    if view == "admin" and current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin role required for admin view",
        )
    return ViewScope(view=view, user=current_user)


async def resolve_stream_view_scope(
    view: Literal["user", "admin"] = Query(default="user"),
    current_user: User = Depends(get_current_user_stream),
) -> ViewScope:
    """Enforce ?view=user|admin RBAC isolation for SSE stream routes."""
    if view == "admin" and current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin role required for admin view",
        )
    return ViewScope(view=view, user=current_user)
