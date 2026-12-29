"""BYOK LLM provider routes: CRUD, activation switching, and connectivity test."""

from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from urllib.parse import urlparse
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.core.config import settings
from app.core.crypto import decrypt_secret, encrypt_secret
from app.db.session import get_db
from app.models.llm_provider import LLMProvider
from app.schemas.llm_provider import (
    LLMProviderActiveResponse,
    LLMProviderCreateRequest,
    LLMProviderDeleteResponse,
    LLMProviderItem,
    LLMProviderListResponse,
    LLMProviderTestResponse,
    LLMProviderUpdateRequest,
    _mask_api_key,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/llm-providers", tags=["llm-providers"])


async def _get_provider_or_404(db: AsyncSession, provider_id: UUID, scope: ViewScope) -> LLMProvider:
    provider = (
        await db.execute(select(LLMProvider).where(LLMProvider.id == provider_id))
    ).scalar_one_or_none()
    if provider is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Provider not found")
    if provider.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this provider",
        )
    return provider


def _to_item(provider: LLMProvider) -> LLMProviderItem:
    item = LLMProviderItem.model_validate(provider)
    item.api_key_masked = _mask_api_key(decrypt_secret(provider.api_key_cipher))
    return item


async def _deactivate_others(db: AsyncSession, owner_id: UUID, keep_id: UUID) -> None:
    rows = (
        await db.execute(
            select(LLMProvider).where(LLMProvider.owner_id == owner_id, LLMProvider.is_active)
        )
    ).scalars().all()
    for row in rows:
        if row.id != keep_id:
            row.is_active = False


@router.get("/ollama/discover")
async def discover_local_ollama(
    base_url: str = Query(default="http://127.0.0.1:11434", max_length=255),
    _scope: ViewScope = Depends(resolve_view_scope),
) -> dict[str, object]:
    """Auto-discover local Ollama models (loopback-only to prevent SSRF)."""
    cleaned = base_url.strip().rstrip("/")
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or parsed.hostname not in (
        "127.0.0.1",
        "localhost",
        "::1",
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="仅允许探测本机 Ollama 地址（127.0.0.1 / localhost）",
        )
    tags_url = f"{cleaned}/api/tags"
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(tags_url)
            resp.raise_for_status()
            payload = resp.json()
    except Exception as exc:
        return {
            "reachable": False,
            "base_url": cleaned,
            "openai_base_url": f"{cleaned}/v1",
            "models": [],
            "detail": f"未检测到运行中的本地 Ollama（{exc}）",
        }

    models: list[dict[str, object]] = []
    for item in payload.get("models") or []:
        if not isinstance(item, dict) or not item.get("name"):
            continue
        size_bytes = int(item.get("size") or 0)
        details = item.get("details") if isinstance(item.get("details"), dict) else {}
        models.append(
            {
                "name": str(item["name"]),
                "size_gb": round(size_bytes / (1024**3), 2) if size_bytes > 0 else 0.0,
                "family": str(details.get("family") or ""),
                "parameter_size": str(details.get("parameter_size") or ""),
            }
        )
    return {
        "reachable": True,
        "base_url": cleaned,
        "openai_base_url": f"{cleaned}/v1",
        "models": models,
        "detail": f"检测到 {len(models)} 个本地 Ollama 模型",
    }


@router.get("", response_model=LLMProviderListResponse)
async def list_providers(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> LLMProviderListResponse:
    """List the caller's BYOK model providers."""
    rows = list(
        (
            await db.execute(
                select(LLMProvider)
                .where(LLMProvider.owner_id == scope.user.id)
                .order_by(LLMProvider.created_at.asc())
            )
        )
        .scalars()
        .all()
    )
    return LLMProviderListResponse(items=[_to_item(r) for r in rows], total=len(rows))


@router.post("", response_model=LLMProviderItem, status_code=status.HTTP_201_CREATED)
async def create_provider(
    payload: LLMProviderCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> LLMProviderItem:
    """Create a BYOK provider; name must be unique per user."""
    name = payload.name.strip()
    duplicate = (
        await db.execute(
            select(func.count(LLMProvider.id)).where(
                LLMProvider.owner_id == scope.user.id, LLMProvider.name == name
            )
        )
    ).scalar_one()
    if duplicate:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="同名模型配置已存在")
    provider = LLMProvider(
        owner_id=scope.user.id,
        name=name,
        base_url=payload.base_url.strip().rstrip("/"),
        api_key_cipher=encrypt_secret(payload.api_key.strip()),
        model=payload.model.strip(),
        input_cost_per_1m=payload.input_cost_per_1m,
        output_cost_per_1m=payload.output_cost_per_1m,
        is_active=False,
    )
    if payload.is_active:
        await _deactivate_others(db, scope.user.id, keep_id=provider.id)
        provider.is_active = True
    db.add(provider)
    await db.commit()
    await db.refresh(provider)
    return _to_item(provider)


@router.patch("/{provider_id}", response_model=LLMProviderItem)
async def update_provider(
    provider_id: UUID,
    payload: LLMProviderUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> LLMProviderItem:
    """Update provider fields; api_key=None keeps the stored key unchanged."""
    provider = await _get_provider_or_404(db, provider_id, scope)
    if payload.name is not None and payload.name.strip() != provider.name:
        duplicate = (
            await db.execute(
                select(func.count(LLMProvider.id)).where(
                    LLMProvider.owner_id == scope.user.id,
                    LLMProvider.name == payload.name.strip(),
                )
            )
        ).scalar_one()
        if duplicate:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="同名模型配置已存在")
        provider.name = payload.name.strip()
    if payload.base_url is not None:
        provider.base_url = payload.base_url.strip().rstrip("/")
    if payload.api_key is not None:
        provider.api_key_cipher = encrypt_secret(payload.api_key.strip())
    if payload.model is not None:
        provider.model = payload.model.strip()
    if payload.input_cost_per_1m is not None:
        provider.input_cost_per_1m = payload.input_cost_per_1m
    if payload.output_cost_per_1m is not None:
        provider.output_cost_per_1m = payload.output_cost_per_1m
    if payload.is_active is not None:
        if payload.is_active:
            await _deactivate_others(db, scope.user.id, keep_id=provider.id)
            provider.is_active = True
        else:
            provider.is_active = False
    await db.commit()
    await db.refresh(provider)
    return _to_item(provider)


@router.delete("/{provider_id}", response_model=LLMProviderDeleteResponse)
async def delete_provider(
    provider_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> LLMProviderDeleteResponse:
    provider = await _get_provider_or_404(db, provider_id, scope)
    await db.delete(provider)
    await db.commit()
    return LLMProviderDeleteResponse(deleted=True, id=provider_id)


@router.post("/{provider_id}/activate", response_model=LLMProviderItem)
async def activate_provider(
    provider_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> LLMProviderItem:
    """Mark this provider as the single active one for the caller."""
    provider = await _get_provider_or_404(db, provider_id, scope)
    await _deactivate_others(db, scope.user.id, keep_id=provider.id)
    provider.is_active = True
    await db.commit()
    await db.refresh(provider)
    return _to_item(provider)


@router.post("/{provider_id}/test", response_model=LLMProviderTestResponse)
async def test_provider(
    provider_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> LLMProviderTestResponse:
    """Send a minimal chat completion to verify the provider's connectivity."""
    provider = await _get_provider_or_404(db, provider_id, scope)
    api_key = decrypt_secret(provider.api_key_cipher)
    endpoint = f"{provider.base_url.rstrip('/')}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    t0 = time.perf_counter()
    ok = False
    detail = ""
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0)) as client:
            resp = await client.post(
                endpoint,
                headers=headers,
                json={
                    "model": provider.model,
                    "messages": [{"role": "user", "content": "ping"}],
                    "max_tokens": 8,
                },
            )
        latency_ms = max(0, int((time.perf_counter() - t0) * 1000))
        if resp.status_code == 200:
            body = resp.json()
            reply = ""
            choices = body.get("choices") if isinstance(body, dict) else None
            if isinstance(choices, list) and choices and isinstance(choices[0], dict):
                message = choices[0].get("message")
                if isinstance(message, dict):
                    reply = str(message.get("content") or "")[:80]
            ok = True
            detail = f"HTTP 200 · {reply}".strip()
        else:
            detail = f"HTTP {resp.status_code}: {resp.text[:200]}"
    except Exception as exc:  # noqa: BLE001 - surfaced to the user as test detail
        latency_ms = max(0, int((time.perf_counter() - t0) * 1000))
        detail = f"{type(exc).__name__}: {str(exc)[:200]}"

    provider.last_tested_at = datetime.now(timezone.utc)
    provider.last_test_status = "ok" if ok else "failed"
    provider.last_test_detail = detail[:255]
    await db.commit()

    return LLMProviderTestResponse(ok=ok, latency_ms=latency_ms, detail=detail)


@router.get("/active", response_model=LLMProviderActiveResponse)
async def get_active_provider(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> LLMProviderActiveResponse:
    """Report the model currently in effect (user BYOK provider or global default)."""
    provider = (
        await db.execute(
            select(LLMProvider).where(LLMProvider.owner_id == scope.user.id, LLMProvider.is_active)
        )
    ).scalar_one_or_none()
    if provider is not None:
        return LLMProviderActiveResponse(
            source="user",
            name=provider.name,
            model=provider.model,
            base_url=provider.base_url,
            configured=True,
        )
    return LLMProviderActiveResponse(
        source="global",
        name="默认配置（环境变量）",
        model=settings.LLM_MODEL,
        base_url=settings.LLM_BASE_URL,
        # No user provider + empty global key -> every AI call degrades to the
        # deterministic fallback engines (placeholder scaffolds / rule review).
        configured=bool(settings.LLM_API_KEY),
    )
