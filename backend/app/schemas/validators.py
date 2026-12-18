"""Shared Pydantic and FastAPI field/parameter validators."""

from __future__ import annotations


def reject_null_bytes(value: str | None) -> str | None:
    """Reject strings containing NUL bytes (\\x00) without mutating valid values."""
    if value is not None and "\x00" in value:
        raise ValueError("String value cannot contain null bytes (\\x00)")
    return value
