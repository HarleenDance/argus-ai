"""Authentication, user profile, and integration status schemas."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.validators import reject_null_bytes

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _validate_email(value: str) -> str:
    reject_null_bytes(value)
    cleaned = value.strip().lower()
    if not _EMAIL_RE.match(cleaned):
        raise ValueError("Invalid email address format")
    return cleaned


EmailStrType = Annotated[str, AfterValidator(_validate_email)]
RoleType = Literal["admin", "user"]
ViewType = Literal["user", "admin"]


class UserCreate(BaseModel):
    """Payload for user registration."""

    username: str = Field(..., min_length=2, max_length=64)
    email: EmailStrType
    password: str = Field(..., min_length=6, max_length=256)
    display_name: str | None = Field(default=None, max_length=100)

    @field_validator("username")
    @classmethod
    def _strip_username(cls, value: str) -> str:
        reject_null_bytes(value)
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Username must contain at least 2 non-whitespace characters")
        return cleaned

    @field_validator("display_name")
    @classmethod
    def _reject_null_bytes_display_name(cls, value: str | None) -> str | None:
        return reject_null_bytes(value)


class UserLogin(BaseModel):
    """Payload for login accepting username_or_email, username, or email."""

    username_or_email: str | None = None
    username: str | None = None
    email: str | None = None
    password: str = Field(..., min_length=1)

    @field_validator("username_or_email", "username", "email")
    @classmethod
    def _reject_null_bytes_identifier(cls, value: str | None) -> str | None:
        return reject_null_bytes(value)

    @model_validator(mode="after")
    def _require_identifier(self) -> "UserLogin":
        if not self.identifier:
            raise ValueError("One of username_or_email, username, or email is required")
        return self

    @property
    def identifier(self) -> str:
        return (self.username_or_email or self.username or self.email or "").strip()


class UserUpdate(BaseModel):
    """Payload for updating current user profile."""

    display_name: str | None = Field(default=None, min_length=1, max_length=100)
    email: EmailStrType | None = None

    @field_validator("display_name")
    @classmethod
    def _strip_display_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        reject_null_bytes(value)
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Display name cannot be blank")
        return cleaned


class IntegrationStatus(BaseModel):
    """Runtime integration availability flags exposed to authenticated users."""

    llm_configured: bool
    llm_model: str
    github_token_configured: bool
    github_webhook_configured: bool


class UserPublic(BaseModel):
    """Publicly serialized user profile."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    username: str
    email: str
    display_name: str
    role: RoleType
    is_active: bool = True
    monthly_token_quota: int | None = None
    last_login_at: datetime | None = None
    created_at: datetime


class UserMeResponse(UserPublic):
    """Current authenticated user profile with integration status."""

    integrations: IntegrationStatus
    using_default_password: bool = False


class TokenResponse(BaseModel):
    """Authentication response carrying bearer JWT and user profile."""

    access_token: str
    token_type: Literal["bearer"] = "bearer"
    user: UserPublic


class ChangePasswordRequest(BaseModel):
    """Payload for the authenticated user to rotate their own password."""

    old_password: str = Field(..., min_length=1, max_length=256)
    new_password: str = Field(..., min_length=6, max_length=256)

    @field_validator("old_password", "new_password")
    @classmethod
    def _reject_null_bytes_passwords(cls, value: str) -> str:
        return reject_null_bytes(value)


class LoginAuditItem(BaseModel):
    """One login attempt audit record."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    user_id: UUID | None = None
    username: str
    ip: str
    user_agent: str
    ok: bool
    reason: str
    created_at: datetime


class LoginAuditListResponse(BaseModel):
    items: list[LoginAuditItem]
    total: int


class UserAdminUpdateRequest(BaseModel):
    """Admin payload to update another account's role or activation state."""

    is_active: bool | None = None
    role: RoleType | None = None
    # v0.25.0 monthly token quota: explicit null clears (back to unlimited).
    monthly_token_quota: int | None = Field(default=None, ge=0)


class AdminResetPasswordRequest(BaseModel):
    """Admin payload to force-reset another account's password."""

    new_password: str = Field(..., min_length=6, max_length=256)

    @field_validator("new_password")
    @classmethod
    def _reject_null_bytes_new_password(cls, value: str) -> str:
        return reject_null_bytes(value)
