"""Fernet credential encryption for SSH host secrets.

The key is deterministically derived from JWT_SECRET so no extra secret
management is required; rotation of JWT_SECRET invalidates stored SSH secrets.
"""

from __future__ import annotations

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import settings

_fernet: Fernet | None = None


def _get_fernet() -> Fernet:
    global _fernet
    if _fernet is None:
        digest = hashlib.sha256(settings.JWT_SECRET.encode("utf-8")).digest()
        key = base64.urlsafe_b64encode(digest)
        _fernet = Fernet(key)
    return _fernet


def encrypt_secret(plain: str) -> str:
    """Encrypt a secret string, returns url-safe token text ('' stays '')."""
    if not plain:
        return ""
    return _get_fernet().encrypt(plain.encode("utf-8")).decode("ascii")


def decrypt_secret(cipher: str) -> str:
    """Decrypt a stored secret; corrupted values return ''. Never raises."""
    if not cipher:
        return ""
    try:
        return _get_fernet().decrypt(cipher.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError, UnicodeDecodeError):
        return ""
