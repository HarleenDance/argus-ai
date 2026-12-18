"""Smart terminal API: SSH host management, WebSocket PTY, AI agent, and audit."""

from __future__ import annotations

import json
import logging
import time
from typing import Annotated
from uuid import UUID

import asyncssh

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from fastapi.responses import ORJSONResponse, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.core.crypto import encrypt_secret
from app.core.security import decode_access_token
from app.db.base import utcnow
from app.db.session import async_session_factory, get_db
from app.models.terminal import (
    TerminalCommand,
    TerminalHost,
    TerminalPlan,
    TerminalSession,
    TerminalSnippet,
)
from app.models.user import User
from app.schemas.terminal import (
    TerminalCommandAuditItem,
    TerminalCommandListResponse,
    TerminalCommandRunRequest,
    TerminalCommandRunResponse,
    TerminalExplainRequest,
    TerminalExplainResponse,
    TerminalHostCreateRequest,
    TerminalHostItem,
    TerminalHostListResponse,
    TerminalHostTestResponse,
    TerminalHostUpdateRequest,
    TerminalPlanCreateRequest,
    TerminalPlanItem,
    TerminalPlanRunRequest,
    TerminalPlanRunResponse,
    TerminalPlanStep,
    TerminalSnippetCreateRequest,
    TerminalSnippetItem,
    TerminalSnippetListResponse,
    TerminalSnippetUpdateRequest,
    TerminalSuggestRequest,
    TerminalSuggestResponse,
)
from app.services import skill_service, ssh_service
from app.services import terminal_agent
from app.services.terminal_safety import classify_command

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/terminals", tags=["terminal"])


def _validate_private_key(pem: str) -> None:
    """Reject malformed private keys up front with a friendly 400."""
    try:
        asyncssh.import_private_key(pem)
    except Exception as exc:  # asyncssh raises KeyImportError (a ValueError subclass)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"无法解析私钥：{exc}。请粘贴完整的 OpenSSH/PEM 私钥文本。",
        ) from exc


async def _get_host_or_404(db: AsyncSession, host_id: UUID, scope: ViewScope) -> TerminalHost:
    res = await db.execute(select(TerminalHost).where(TerminalHost.id == host_id))
    host = res.scalar_one_or_none()
    if host is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SSH host not found")
    if not scope.is_admin_view and host.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this SSH host",
        )
    return host


async def _record_command(
    *,
    owner_id: UUID,
    host_id: UUID,
    session_id: UUID | None,
    command: str,
    source: str,
    risk_level: str,
    result_action: str,
    exit_code: int | None = None,
    output_excerpt: str = "",
    db: AsyncSession,
) -> None:
    db.add(
        TerminalCommand(
            owner_id=owner_id,
            host_id=host_id,
            session_id=session_id,
            command=command[:8000],
            source=source,
            risk_level=risk_level,
            result_action=result_action,
            exit_code=exit_code,
            output_excerpt=output_excerpt[:4000],
        )
    )
    await db.commit()


# ---------------------------------------------------------------- hosts CRUD


@router.get("/hosts", response_model=TerminalHostListResponse)
async def list_hosts(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalHostListResponse:
    stmt = select(TerminalHost).where(TerminalHost.owner_id == scope.user.id).order_by(
        TerminalHost.created_at.desc()
    )
    rows = (await db.execute(stmt)).scalars().all()
    items = [TerminalHostItem.model_validate(h) for h in rows]
    return TerminalHostListResponse(items=items, total=len(items))


@router.post(
    "/hosts", response_model=TerminalHostItem, status_code=status.HTTP_201_CREATED
)
async def create_host(
    payload: TerminalHostCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalHostItem:
    auth_type = payload.auth_type or "password"
    secret = payload.private_key if auth_type == "key" else payload.password
    if auth_type == "key":
        _validate_private_key(secret or "")
    host = TerminalHost(
        owner_id=scope.user.id,
        name=payload.name.strip()[:255],
        host=payload.host.strip()[:255],
        port=payload.port,
        username=payload.username.strip()[:128],
        auth_type=auth_type,
        secret_cipher=encrypt_secret(secret or ""),
        label=(payload.label or "dev").strip()[:64],
    )
    db.add(host)
    await db.commit()
    await db.refresh(host)
    return TerminalHostItem.model_validate(host)


@router.patch("/hosts/{host_id}", response_model=TerminalHostItem)
async def update_host(
    host_id: UUID,
    payload: TerminalHostUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalHostItem:
    host = await _get_host_or_404(db, host_id, scope)
    if payload.name is not None:
        host.name = payload.name.strip()[:255]
    if payload.port is not None:
        host.port = payload.port
    if payload.username is not None:
        host.username = payload.username.strip()[:128]
    if payload.label is not None:
        host.label = payload.label.strip()[:64]

    secret_rotated = False
    if payload.auth_type is not None and payload.auth_type != host.auth_type:
        host.auth_type = payload.auth_type
        secret_rotated = True

    if payload.password is not None and host.auth_type == "password":
        host.secret_cipher = encrypt_secret(payload.password)
        secret_rotated = True
    if payload.private_key is not None and host.auth_type == "key":
        _validate_private_key(payload.private_key)
        host.secret_cipher = encrypt_secret(payload.private_key)
        secret_rotated = True

    if secret_rotated:
        host.status = "unknown"
        host.status_detail = "凭证已更新，待重新检测"
    await db.commit()
    await db.refresh(host)
    return TerminalHostItem.model_validate(host)


@router.delete("/hosts/{host_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_host(
    host_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> None:
    host = await _get_host_or_404(db, host_id, scope)
    await db.delete(host)
    await db.commit()


@router.post("/hosts/{host_id}/test", response_model=TerminalHostTestResponse)
async def test_host(
    host_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalHostTestResponse:
    host = await _get_host_or_404(db, host_id, scope)
    t0 = time.perf_counter()
    result = await ssh_service.test_connection(host)
    latency_ms = max(0, int((time.perf_counter() - t0) * 1000))
    host.status = "online" if result["ok"] else "offline"
    host.status_detail = str(result["detail"])[:255]
    host.last_checked_at = utcnow()
    await db.commit()
    return TerminalHostTestResponse(
        ok=bool(result["ok"]),
        detail=str(result["detail"]),
        kernel=str(result.get("kernel", "")),
        server_version=str(result.get("server_version", "")),
        latency_ms=latency_ms,
    )


# ------------------------------------------------------------ command channel


@router.post("/hosts/{host_id}/commands", response_model=TerminalCommandRunResponse)
async def run_host_command(
    host_id: UUID,
    payload: TerminalCommandRunRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalCommandRunResponse:
    """Run one command through the safety-checked channel with full audit."""
    host = await _get_host_or_404(db, host_id, scope)
    classification = classify_command(payload.command)
    risk = str(classification["risk_level"])
    reason = str(classification["reason"])

    if risk == "dangerous" and not payload.acknowledge_danger:
        await _record_command(
            owner_id=scope.user.id, host_id=host.id, session_id=payload.session_id,
            command=payload.command, source="agent", risk_level=risk,
            result_action="blocked",
            db=db,
        )
        return TerminalCommandRunResponse(
            executed=False, risk_level=risk, risk_reason=reason,
            stderr=f"已拦截高危命令（{reason}）。如确认风险请显式勾选危险确认后重试。",
        )

    if risk == "confirm" and not payload.confirm:
        return TerminalCommandRunResponse(
            executed=False, risk_level=risk, risk_reason=reason,
            stderr=f"该命令影响较大（{reason}），需要确认后才会执行。",
        )

    result = await ssh_service.run_command(host, payload.command)
    if not result["ok"]:
        await _record_command(
            owner_id=scope.user.id, host_id=host.id, session_id=payload.session_id,
            command=payload.command, source="agent", risk_level=risk,
            result_action="failed", output_excerpt=str(result["stderr"]),
            db=db,
        )
        return TerminalCommandRunResponse(
            executed=False, risk_level=risk, risk_reason=reason,
            stderr=str(result["stderr"]),
        )

    await _record_command(
        owner_id=scope.user.id, host_id=host.id, session_id=payload.session_id,
        command=payload.command, source="agent", risk_level=risk,
        result_action="executed", exit_code=result["exit_code"],
        output_excerpt=str(result["stdout"])[:4000],
        db=db,
    )
    return TerminalCommandRunResponse(
        executed=True, risk_level=risk, risk_reason=reason,
        exit_code=result["exit_code"], stdout=str(result["stdout"])[:20000],
        stderr=str(result["stderr"])[:8000],
    )


@router.get("/commands", response_model=TerminalCommandListResponse)
async def list_commands(
    host_id: UUID | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalCommandListResponse:
    stmt = select(TerminalCommand).where(TerminalCommand.owner_id == scope.user.id)
    if host_id is not None:
        stmt = stmt.where(TerminalCommand.host_id == host_id)
    stmt = stmt.order_by(TerminalCommand.created_at.desc()).limit(limit)
    rows = (await db.execute(stmt)).scalars().all()
    items = [TerminalCommandAuditItem.model_validate(c) for c in rows]
    total = (
        await db.execute(
            select(func.count()).select_from(TerminalCommand).where(
                TerminalCommand.owner_id == scope.user.id
            )
        )
    ).scalar_one()
    return TerminalCommandListResponse(items=items, total=int(total))


@router.get("/commands/export")
async def export_commands(
    host_id: UUID | None = Query(default=None),
    limit: int = Query(default=5000, ge=1, le=20000),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Export the caller's terminal command audit trail as UTF-8 BOM CSV."""
    import csv
    import io

    stmt = select(TerminalCommand).where(TerminalCommand.owner_id == scope.user.id)
    if host_id is not None:
        stmt = stmt.where(TerminalCommand.host_id == host_id)
    rows = (
        await db.execute(stmt.order_by(TerminalCommand.created_at.desc()).limit(limit))
    ).scalars().all()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["time", "host_id", "session_id", "command", "source", "risk_level", "result_action", "exit_code"])
    for row in rows:
        writer.writerow(
            [
                row.created_at.isoformat(sep=" ") if row.created_at else "",
                str(row.host_id),
                str(row.session_id) if row.session_id else "",
                row.command,
                row.source,
                row.risk_level,
                row.result_action,
                "" if row.exit_code is None else row.exit_code,
            ]
        )
    return Response(
        content=f"\ufeff{buf.getvalue()}",
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="argus-terminal-audit.csv"'},
    )


# ---------------------------------------------------------------- snippets


@router.get("/snippets", response_model=TerminalSnippetListResponse)
async def list_snippets(
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalSnippetListResponse:
    stmt = (
        select(TerminalSnippet)
        .where(TerminalSnippet.owner_id == scope.user.id)
        .order_by(TerminalSnippet.created_at.desc())
    )
    rows = (await db.execute(stmt)).scalars().all()
    total = (
        await db.execute(
            select(func.count())
            .select_from(TerminalSnippet)
            .where(TerminalSnippet.owner_id == scope.user.id)
        )
    ).scalar_one()
    return TerminalSnippetListResponse(
        items=[TerminalSnippetItem.model_validate(r) for r in rows], total=int(total)
    )


@router.post("/snippets", response_model=TerminalSnippetItem, status_code=status.HTTP_201_CREATED)
async def create_snippet(
    payload: TerminalSnippetCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalSnippetItem:
    snippet = TerminalSnippet(
        owner_id=scope.user.id,
        title=payload.title.strip()[:128],
        command=payload.command.strip()[:8000],
        description=(payload.description or "").strip()[:2000],
    )
    db.add(snippet)
    await db.commit()
    await db.refresh(snippet)
    return TerminalSnippetItem.model_validate(snippet)


@router.patch("/snippets/{snippet_id}", response_model=TerminalSnippetItem)
async def update_snippet(
    snippet_id: UUID,
    payload: TerminalSnippetUpdateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalSnippetItem:
    res = await db.execute(
        select(TerminalSnippet).where(
            TerminalSnippet.id == snippet_id, TerminalSnippet.owner_id == scope.user.id
        )
    )
    snippet = res.scalar_one_or_none()
    if snippet is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Snippet not found")
    if payload.title is not None:
        snippet.title = payload.title.strip()[:128]
    if payload.command is not None:
        snippet.command = payload.command.strip()[:8000]
    if payload.description is not None:
        snippet.description = payload.description.strip()[:2000]
    db.add(snippet)
    await db.commit()
    await db.refresh(snippet)
    return TerminalSnippetItem.model_validate(snippet)


@router.delete("/snippets/{snippet_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_snippet(
    snippet_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> None:
    res = await db.execute(
        select(TerminalSnippet).where(
            TerminalSnippet.id == snippet_id, TerminalSnippet.owner_id == scope.user.id
        )
    )
    snippet = res.scalar_one_or_none()
    if snippet is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Snippet not found")
    await db.delete(snippet)
    await db.commit()


# ---------------------------------------------------------------- AI agent


@router.post("/agent/plan", response_model=TerminalPlanItem, status_code=status.HTTP_201_CREATED)
async def create_agent_plan(
    payload: TerminalPlanCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalPlanItem:
    host = await _get_host_or_404(db, payload.host_id, scope)
    host_context = f"{host.name} ({host.username}@{host.host}:{host.port}, label={host.label})"
    skill_context = await skill_service.get_active_skill_prompt(db, scope.user.id, "terminal")
    result = await terminal_agent.generate_plan(
        payload.goal, host_context, db=db, user_id=scope.user.id, skill_context=skill_context
    )
    plan = TerminalPlan(
        owner_id=scope.user.id,
        host_id=host.id,
        goal=payload.goal[:2000],
        steps=[{"command": s["command"], "explanation": s["explanation"]} for s in result["steps"]],
        status="draft",
        executed_index=-1,
        model=str(result["model"])[:64],
        is_fallback=bool(result["is_fallback"]),
    )
    db.add(plan)
    await db.commit()
    await db.refresh(plan)
    return TerminalPlanItem.model_validate(plan)


@router.get("/plans/{plan_id}", response_model=TerminalPlanItem)
async def get_plan(
    plan_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalPlanItem:
    res = await db.execute(select(TerminalPlan).where(TerminalPlan.id == plan_id))
    plan = res.scalar_one_or_none()
    if plan is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plan not found")
    if not scope.is_admin_view and plan.owner_id != scope.user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized")
    return TerminalPlanItem.model_validate(plan)


@router.post("/plans/{plan_id}/run", response_model=TerminalPlanRunResponse)
async def run_agent_plan(
    plan_id: UUID,
    payload: TerminalPlanRunRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalPlanRunResponse:
    """Execute plan steps one by one; stops on failure or before dangerous steps."""
    res = await db.execute(select(TerminalPlan).where(TerminalPlan.id == plan_id))
    plan = res.scalar_one_or_none()
    if plan is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plan not found")
    if not scope.is_admin_view and plan.owner_id != scope.user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized")
    if plan.status in ("completed", "cancelled"):
        return TerminalPlanRunResponse(
            status=plan.status, executed_index=plan.executed_index,
            last_output="计划已结束，无需重复执行。",
        )

    host = await _get_host_or_404(db, plan.host_id, scope)
    steps = [s for s in (plan.steps or []) if isinstance(s, dict) and s.get("command")]
    results: list[TerminalCommandRunResponse] = []
    plan.status = "running"
    plan.executed_index = plan.executed_index if plan.executed_index >= 0 else -1
    await db.commit()

    index = plan.executed_index
    stopped_reason = ""
    stopped_at: str | None = None
    last_output = ""

    for offset, step in enumerate(steps[index + 1 :], start=index + 1):
        command = str(step["command"])
        classification = classify_command(command)
        risk = str(classification["risk_level"])

        if risk == "dangerous":
            stopped_at = command
            stopped_reason = f"第 {offset + 1} 步为高危命令（{classification['reason']}），已停止执行。"
            await _record_command(
                owner_id=scope.user.id, host_id=host.id, session_id=None,
                command=command, source="plan", risk_level=risk, result_action="blocked",
                db=db,
            )
            break
        if risk == "confirm" and not payload.confirm:
            stopped_at = command
            stopped_reason = f"第 {offset + 1} 步影响较大（{classification['reason']}），确认后继续。"
            break

        run_result = await ssh_service.run_command(host, command)
        executed = bool(run_result["ok"])
        await _record_command(
            owner_id=scope.user.id, host_id=host.id, session_id=None,
            command=command, source="plan", risk_level=risk,
            result_action="executed" if executed else "failed",
            exit_code=run_result["exit_code"] if executed else None,
            output_excerpt=str(run_result["stdout"])[:4000],
            db=db,
        )
        results.append(
            TerminalCommandRunResponse(
                executed=executed, risk_level=risk, risk_reason=str(classification["reason"]),
                exit_code=run_result["exit_code"], stdout=str(run_result["stdout"])[:20000],
                stderr=str(run_result["stderr"])[:8000],
            )
        )
        last_output = str(run_result["stdout"]) or str(run_result["stderr"])
        index = offset
        plan.executed_index = offset
        await db.commit()

        if not executed or (run_result["exit_code"] or 0) != 0:
            stopped_at = command
            stopped_reason = f"第 {offset + 1} 步执行失败（exit={run_result['exit_code']}），已停止后续步骤。"
            break

    if stopped_at is None and index >= len(steps) - 1:
        plan.status = "completed"
    elif stopped_reason.startswith("第") and "高危" in stopped_reason:
        plan.status = "failed"
    elif index >= len(steps) - 1:
        plan.status = "completed"
    else:
        plan.status = "draft" if "确认后继续" in stopped_reason else "failed"
    await db.commit()

    return TerminalPlanRunResponse(
        status=plan.status, executed_index=plan.executed_index,
        stopped_at_command=stopped_at, stopped_reason=stopped_reason,
        last_output=last_output[:8000], commands=results,
    )


@router.post("/agent/explain", response_model=TerminalExplainResponse)
async def explain_command(
    payload: TerminalExplainRequest,
    scope: ViewScope = Depends(resolve_view_scope),
) -> TerminalExplainResponse:
    classification = classify_command(payload.command)
    result = await terminal_agent.explain_command(payload.command)
    return TerminalExplainResponse(
        explanation=result["explanation"],
        risk_level=str(classification["risk_level"]),
        risk_reason=str(classification["reason"]),
        model=str(result["model"]),
        is_fallback=bool(result["is_fallback"]),
    )


@router.post("/agent/suggest", response_model=TerminalSuggestResponse)
async def suggest_completions(
    payload: TerminalSuggestRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> TerminalSuggestResponse:
    history_rows = (
        await db.execute(
            select(TerminalCommand.command)
            .where(TerminalCommand.owner_id == scope.user.id)
            .order_by(TerminalCommand.created_at.desc())
            .limit(20)
        )
    ).scalars().all()
    history = list(history_rows)
    result = await terminal_agent.suggest_completions(payload.prefix, history)
    return TerminalSuggestResponse(
        suggestions=list(result["suggestions"]),
        model=str(result["model"]),
        is_fallback=bool(result["is_fallback"]),
    )


# ------------------------------------------------------------------ sessions


@router.get("/sessions")
async def list_sessions(
    limit: int = Query(default=20, ge=1, le=100),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    stmt = (
        select(TerminalSession)
        .where(TerminalSession.owner_id == scope.user.id)
        .order_by(TerminalSession.created_at.desc())
        .limit(limit)
    )
    rows = (await db.execute(stmt)).scalars().all()
    return {
        "items": [
            {
                "id": str(s.id),
                "host_id": str(s.host_id),
                "status": s.status,
                "created_at": s.created_at.isoformat(),
            }
            for s in rows
        ],
        "total": len(rows),
    }


# ----------------------------------------------------------------- websocket


async def _authenticate_ws_user(token: str) -> User:
    try:
        payload = decode_access_token(token)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token") from exc
    async with async_session_factory() as db:
        user = (
            await db.execute(select(User).where(User.id == UUID(str(payload["sub"]))))
        ).scalar_one_or_none()
        if user is None or not user.is_active:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found or disabled")
        return user


async def _resolve_ws_host(host_id: UUID, user: User) -> TerminalHost:
    async with async_session_factory() as db:
        host = (
            await db.execute(select(TerminalHost).where(TerminalHost.id == host_id))
        ).scalar_one_or_none()
        if host is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Host not found")
        if host.owner_id != user.id and user.role != "admin":
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized")
        return host


@router.websocket("/ws")
async def terminal_ws(
    websocket: WebSocket,
    token: Annotated[str, Query()],
    host_id: Annotated[UUID, Query()],
    cols: int = Query(default=120, ge=20, le=500),
    rows: int = Query(default=32, ge=6, le=200),
) -> None:
    """Bidirectional PTY bridge: browser xterm.js <-> asyncssh channel.

    Client -> server messages: {"type": "input", "data": "..."} or {"type": "resize", ...}
    Server -> client messages: {"type": "output", "data": "..."} / {"type": "closed"} /
    {"type": "blocked", "command": "...", "reason": "..."} for agent-sent commands.
    """
    try:
        user = await _authenticate_ws_user(token)
        host = await _resolve_ws_host(host_id, user)
    except HTTPException:
        await websocket.close(code=4401)
        return

    try:
        pty = await ssh_service.open_pty(host, cols=cols, rows=rows)
    except Exception as exc:
        await websocket.accept()
        await websocket.send_text(
            json.dumps({"type": "error", "message": f"SSH 连接失败：{exc}"}, ensure_ascii=False)
        )
        await websocket.close(code=1011)
        return

    await websocket.accept()
    async with async_session_factory() as db:
        session_row = TerminalSession(host_id=host.id, owner_id=user.id, status="active")
        db.add(session_row)
        await db.commit()
        session_id = session_row.id

    await websocket.send_text(
        json.dumps(
            {"type": "session", "session_id": str(session_id), "host": f"{host.username}@{host.host}"},
            ensure_ascii=False,
        )
    )

    # PTY input line sniffer for audit (manual keystrokes are recorded, never blocked)
    pending_line: list[str] = []

    async def _pump_output() -> None:
        try:
            while not pty.closed:
                data = await pty.reader.read(4096)
                if not data:
                    break
                if isinstance(data, str):
                    chunk = data
                else:
                    chunk = data.decode("utf-8", errors="replace")
                await websocket.send_text(
                    json.dumps({"type": "output", "data": chunk}, ensure_ascii=False)
                )
        except Exception:
            pass
        try:
            await websocket.send_text(json.dumps({"type": "closed"}, ensure_ascii=False))
        except Exception:
            pass

    import asyncio

    pump_task = asyncio.create_task(_pump_output())

    async def _audit_manual_line(line: str) -> None:
        text = line.strip()
        if not text:
            return
        classification = classify_command(text)
        async with async_session_factory() as db:
            await _record_command(
                db=db,
                owner_id=user.id, host_id=host.id, session_id=session_id,
                command=text, source="manual", risk_level=str(classification["risk_level"]),
                result_action="executed",
            )

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                message = json.loads(raw)
            except (json.JSONDecodeError, TypeError):
                continue
            msg_type = message.get("type")

            if msg_type == "input":
                data = str(message.get("data", ""))
                if data:
                    pty.writer.write(data)
                    # accumulate the current line for auditing
                    for ch in data:
                        if ch in ("\r", "\n"):
                            line = "".join(pending_line)
                            pending_line.clear()
                            if line.strip():
                                await _audit_manual_line(line)
                        elif ch == "\x7f":  # backspace
                            if pending_line:
                                pending_line.pop()
                        else:
                            pending_line.append(ch)
            elif msg_type == "resize":
                ssh_service.resize_pty(
                    pty, int(message.get("cols", 120)), int(message.get("rows", 32))
                )
            elif msg_type == "agent-command":
                # execute an AI-generated command over the same host + audit it
                command = str(message.get("command", "")).strip()
                if command:
                    classification = classify_command(command)
                    if classification["risk_level"] == "dangerous":
                        await websocket.send_text(
                            json.dumps(
                                {
                                    "type": "blocked",
                                    "command": command,
                                    "reason": f"高危命令已拦截：{classification['reason']}",
                                },
                                ensure_ascii=False,
                            )
                        )
                        async with async_session_factory() as db:
                            await _record_command(
                                db=db,
                                owner_id=user.id, host_id=host.id, session_id=session_id,
                                command=command, source="agent",
                                risk_level="dangerous", result_action="blocked",
                            )
                        continue
                    pty.writer.write(command + "\n")
                    pending_line.clear()
                    async with async_session_factory() as db:
                        await _record_command(
                            db=db,
                            owner_id=user.id, host_id=host.id, session_id=session_id,
                            command=command, source="agent",
                            risk_level=str(classification["risk_level"]),
                            result_action="executed",
                        )
    except WebSocketDisconnect:
        pass
    except Exception as exc:  # pragma: no cover - defensive bridge guard
        logger.warning("terminal ws bridge error: %s", exc)
    finally:
        pump_task.cancel()
        ssh_service.close_pty(pty)
        try:
            async with async_session_factory() as db:
                res = await db.execute(
                    select(TerminalSession).where(TerminalSession.id == session_id)
                )
                row = res.scalar_one_or_none()
                if row is not None:
                    row.status = "closed"
                    row.closed_at = utcnow()
                    await db.commit()
        except Exception:
            pass
        try:
            await websocket.close()
        except Exception:
            pass


# Re-export ORJSONResponse to keep linters happy about the unused import path.
_ = ORJSONResponse
