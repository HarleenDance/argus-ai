"""Authentication and user profile endpoints."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import settings
from app.core.security import create_access_token, hash_password, verify_password
from app.db.base import utcnow
from app.db.session import get_db
from app.models.login_audit import LoginAudit
from app.models.user import User
from app.schemas.auth import (
    ChangePasswordRequest,
    IntegrationStatus,
    LoginAuditItem,
    LoginAuditListResponse,
    TokenResponse,
    UserCreate,
    UserLogin,
    UserMeResponse,
    UserPublic,
    UserUpdate,
)

router = APIRouter(prefix="/auth", tags=["auth"])

_register_lock = asyncio.Lock()

_MAX_FAILED_LOGINS = 5
_LOCK_MINUTES = 10


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    return (request.client.host if request.client else "")[:64]


async def _audit_login(
    db: AsyncSession,
    *,
    user_id,
    username: str,
    request: Request,
    ok: bool,
    reason: str,
) -> None:
    db.add(
        LoginAudit(
            user_id=user_id,
            username=username[:64],
            ip=_client_ip(request),
            user_agent=request.headers.get("user-agent", "")[:500],
            ok=ok,
            reason=reason[:128],
        )
    )
    await db.commit()


def _build_integrations() -> IntegrationStatus:
    return IntegrationStatus(
        llm_configured=bool(settings.LLM_API_KEY.strip()),
        llm_model=settings.LLM_MODEL,
        github_token_configured=bool(settings.GITHUB_TOKEN.strip()),
        github_webhook_configured=bool(settings.GITHUB_WEBHOOK_SECRET.strip()),
    )


from functools import lru_cache


@lru_cache(maxsize=8)
def _matches_default_admin_password(password_hash: str) -> bool:
    if not settings.DEFAULT_ADMIN_ENABLED or not settings.DEFAULT_ADMIN_PASSWORD:
        return False
    try:
        return verify_password(settings.DEFAULT_ADMIN_PASSWORD, password_hash)
    except Exception:
        return False


def _to_user_me(user: User) -> UserMeResponse:
    using_default = (
        user.username == settings.DEFAULT_ADMIN_USERNAME
        and _matches_default_admin_password(user.password_hash)
    )
    return UserMeResponse(
        **UserPublic.model_validate(user).model_dump(),
        integrations=_build_integrations(),
        using_default_password=using_default,
    )


@router.post("/register", status_code=status.HTTP_201_CREATED, response_model=TokenResponse)
async def register(payload: UserCreate, db: AsyncSession = Depends(get_db)) -> TokenResponse:
    """Register a new user; the very first registered user atomically becomes admin."""
    username = payload.username.strip()
    email = payload.email.strip().lower()
    display_name = (payload.display_name or "").strip() or username

    async with _register_lock:
        bind = db.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": 948271001})

        existing_username = await db.scalar(select(User.id).where(User.username == username))
        if existing_username is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Username already exists",
            )

        existing_email = await db.scalar(select(User.id).where(func.lower(User.email) == email))
        if existing_email is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Email already exists",
            )

        user_count = (await db.scalar(select(func.count(User.id)))) or 0
        role = "admin" if user_count == 0 else "user"

        user = User(
            username=username,
            email=email,
            display_name=display_name,
            password_hash=hash_password(payload.password),
            role=role,
        )
        db.add(user)
        try:
            await db.commit()
        except IntegrityError as exc:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Username or email already exists",
            ) from exc
        await db.refresh(user)

    token = create_access_token(user.id, user.role)
    return TokenResponse(access_token=token, user=UserPublic.model_validate(user))


@router.post("/login", response_model=TokenResponse)
async def login(payload: UserLogin, request: Request, db: AsyncSession = Depends(get_db)) -> TokenResponse:
    """Authenticate a user by username or email; brute-force locked after 5 failures."""
    identifier = payload.identifier
    result = await db.execute(
        select(User).where(
            or_(
                User.username == identifier,
                func.lower(User.email) == identifier.lower(),
            )
        )
    )
    user = result.scalar_one_or_none()

    if user is None:
        await _audit_login(db, user_id=None, username=identifier, request=request, ok=False, reason="unknown_user")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username/email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    now = datetime.now(timezone.utc)
    if user.locked_until is not None and user.locked_until > now:
        remaining = int((user.locked_until - now).total_seconds()) + 1
        await _audit_login(
            db, user_id=user.id, username=identifier, request=request,
            ok=False, reason="account_locked",
        )
        raise HTTPException(
            status_code=status.HTTP_423_LOCKED,
            detail=f"Account temporarily locked after {_MAX_FAILED_LOGINS} failed logins; retry in {remaining}s",
        )

    if not verify_password(payload.password, user.password_hash):
        user.failed_login_count = (user.failed_login_count or 0) + 1
        reason = "bad_password"
        if user.failed_login_count >= _MAX_FAILED_LOGINS:
            user.locked_until = now + timedelta(minutes=_LOCK_MINUTES)
            reason = "bad_password_locked"
        db.add(user)
        await db.commit()
        await _audit_login(
            db, user_id=user.id, username=identifier, request=request, ok=False, reason=reason
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username/email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not user.is_active:
        await _audit_login(
            db, user_id=user.id, username=identifier, request=request, ok=False, reason="account_disabled"
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account has been disabled by an administrator",
        )

    user.failed_login_count = 0
    user.locked_until = None
    user.last_login_at = utcnow()
    db.add(user)
    await db.commit()
    await _audit_login(db, user_id=user.id, username=identifier, request=request, ok=True, reason="ok")

    token = create_access_token(user.id, user.role)
    return TokenResponse(access_token=token, user=UserPublic.model_validate(user))


@router.get("/me", response_model=UserMeResponse)
async def get_me(current_user: User = Depends(get_current_user)) -> UserMeResponse:
    """Return authenticated user profile and runtime integration availability."""
    return _to_user_me(current_user)


@router.patch("/me", response_model=UserMeResponse)
async def update_me(
    payload: UserUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UserMeResponse:
    """Update current user's display name and/or email."""
    if payload.display_name is not None:
        current_user.display_name = payload.display_name

    if payload.email is not None:
        new_email = payload.email.strip().lower()
        collision = await db.scalar(
            select(User.id).where(
                User.id != current_user.id,
                func.lower(User.email) == new_email,
            )
        )
        if collision is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Email already exists",
            )
        current_user.email = new_email

    db.add(current_user)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email already exists",
        ) from exc
    await db.refresh(current_user)
    return _to_user_me(current_user)


@router.post("/change-password")
async def change_password(
    payload: ChangePasswordRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Rotate the current user's password after verifying the old one."""
    if not verify_password(payload.old_password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Old password is incorrect",
        )
    if payload.old_password == payload.new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password must differ from the old one",
        )
    current_user.password_hash = hash_password(payload.new_password)
    db.add(current_user)
    await db.commit()
    return {"ok": True, "message": "Password updated; existing tokens remain valid until expiry"}


@router.get("/login-history", response_model=LoginAuditListResponse)
async def my_login_history(
    limit: int = Query(default=20, ge=1, le=200),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> LoginAuditListResponse:
    """Return the current user's recent login attempts (success and failure)."""
    total = (
        await db.scalar(select(func.count(LoginAudit.id)).where(LoginAudit.user_id == current_user.id))
    ) or 0
    rows = (
        await db.execute(
            select(LoginAudit)
            .where(LoginAudit.user_id == current_user.id)
            .order_by(LoginAudit.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()
    return LoginAuditListResponse(items=[LoginAuditItem.model_validate(r) for r in rows], total=total)
