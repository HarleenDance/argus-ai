"""Chat assistant session management and context-grounded message endpoints."""

from __future__ import annotations

import base64
import binascii
import json
import logging
import time
from typing import Annotated
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import AfterValidator
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ViewScope, resolve_view_scope
from app.core.config import settings
from app.core.crypto import decrypt_secret
from app.db.base import utcnow
from app.db.session import get_db
from app.llm.agent_tools import (
    AGENT_TOOLS,
    AGENT_TOOL_LOOP_LIMIT,
    TOOL_SANDBOX_RUN,
    build_agent_tool_prompt,
    parse_tool_call,
)
from app.llm.client import llm, resolve_provider_by_id
from app.llm.fallback import fallback_chat_reply
from app.models.chat import ChatMessage, ChatSession
from app.models.llm_provider import LLMProvider
from app.models.review import Review, ReviewIssue
from app.models.workspace import WorkspaceFile
from app.prompts.chat_reply import build_chat_messages
from app.schemas.chat import (
    ChatAttachment,
    ChatCommitMessageRequest,
    ChatCommitMessageResponse,
    ChatContextType,
    ChatDeleteResponse,
    ChatMessageItem,
    ChatSendRequest,
    ChatSendResponse,
    ChatSessionCreateRequest,
    ChatSessionDetail,
    ChatSessionItem,
    ChatSessionListResponse,
    ChatSessionRenameRequest,
    ChatSessionSummary,
    ChatToolCall,
    ChatToolResultRequest,
    ChatToolResultResponse,
    ChatTranscribeRequest,
    ChatTranscribeResponse,
)
from app.schemas.validators import reject_null_bytes
from app.services import agent_service, project_rules as project_rules_service, rag_service, sandbox_service, skill_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/chat", tags=["chat"])

_HISTORY_LIMIT = 12
# Server-side sandbox executions allowed per user message (agent platform).
_SANDBOX_MAX_ROUNDS = 2


def _sanitize_tools(tools: list[str]) -> list[str]:
    """Keep only known tool names (dedup, order preserved)."""
    seen: list[str] = []
    for name in tools:
        if name in AGENT_TOOLS and name not in seen:
            seen.append(name)
    return seen[:4]


async def _load_session_context(
    db: AsyncSession,
    scope: ViewScope,
    chat_session: ChatSession,
) -> tuple[str | None, dict | None, dict | None]:
    """Rebuild the review/issue context summary bound to the session."""
    if chat_session.context_review_id is not None:
        review = (
            await db.execute(select(Review).where(Review.id == chat_session.context_review_id))
        ).scalar_one_or_none()
        if review is not None:
            issue_rows = list(
                (
                    await db.execute(
                        select(ReviewIssue)
                        .where(ReviewIssue.review_id == review.id)
                        .order_by(ReviewIssue.created_at.asc())
                    )
                ).scalars().all()
            )
            summary, review_dict = _build_review_context(review, issue_rows)
            return summary, review_dict, None
    elif chat_session.context_issue_id is not None:
        issue = (
            await db.execute(
                select(ReviewIssue).where(ReviewIssue.id == chat_session.context_issue_id)
            )
        ).scalar_one_or_none()
        if issue is not None:
            review = (
                await db.execute(select(Review).where(Review.id == issue.review_id))
            ).scalar_one_or_none()
            summary, issue_dict = _build_issue_context(issue, review)
            return summary, None, issue_dict
    return None, None, None


async def _get_session_or_404(
    db: AsyncSession,
    session_id: UUID,
    scope: ViewScope,
) -> ChatSession:
    res = await db.execute(select(ChatSession).where(ChatSession.id == session_id))
    chat_session = res.scalar_one_or_none()
    if chat_session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat session not found")
    if not scope.is_admin_view and chat_session.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to access this chat session",
        )
    return chat_session


async def _validate_context_ref(
    db: AsyncSession,
    scope: ViewScope,
    *,
    context_type: ChatContextType,
    review_id: UUID | None,
    issue_id: UUID | None,
) -> tuple[UUID | None, UUID | None]:
    """Validate the review/issue context reference and enforce ownership in user view."""
    if context_type == "review":
        if review_id is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="review_id is required when context_type is review",
            )
        review = (
            await db.execute(select(Review).where(Review.id == review_id))
        ).scalar_one_or_none()
        if review is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Review not found")
        if not scope.is_admin_view and review.owner_id != scope.user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to bind this review as chat context",
            )
        return review_id, None

    if context_type == "issue":
        if issue_id is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="issue_id is required when context_type is issue",
            )
        issue = (
            await db.execute(select(ReviewIssue).where(ReviewIssue.id == issue_id))
        ).scalar_one_or_none()
        if issue is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Issue not found")
        if not scope.is_admin_view and issue.owner_id != scope.user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to bind this issue as chat context",
            )
        return None, issue_id

    return None, None


def _build_review_context(review: Review, issues: list[ReviewIssue]) -> tuple[str, dict]:
    issue_lines = [
        f"- [{it.severity}] {it.title} ({it.file_path}"
        + (f":{it.line_number}" if it.line_number is not None else "")
        + f", status={it.status})"
        for it in issues[:30]
    ]
    summary = (
        f"Bound review report:\n"
        f"- Title: {review.title}\n"
        f"- Status: {review.status} | Verdict: {review.verdict or 'N/A'} | Score: {review.score}\n"
        f"- Summary: {(review.summary or 'N/A')[:800]}\n"
        f"- Issues ({len(issues)}):\n" + ("\n".join(issue_lines) or "- (none)")
    )
    review_dict = {
        "title": review.title,
        "verdict": review.verdict,
        "score": review.score,
        "summary": review.summary,
        "issues": [
            {
                "title": it.title,
                "severity": it.severity,
                "category": it.category,
                "file_path": it.file_path,
                "line_number": it.line_number,
                "status": it.status,
            }
            for it in issues
        ],
    }
    return summary, review_dict


def _build_issue_context(issue: ReviewIssue, review: Review | None) -> tuple[str, dict]:
    review_title = review.title if review is not None else None
    summary = (
        f"Bound review issue:\n"
        f"- Title: {issue.title}\n"
        f"- Severity: {issue.severity} | Category: {issue.category} | Status: {issue.status}\n"
        f"- File: {issue.file_path}"
        + (f":{issue.line_number}" if issue.line_number is not None else "")
        + "\n"
        f"- Review: {review_title or 'N/A'}\n"
        f"- Description: {(issue.description or '(none)')[:800]}\n"
        f"- Suggestion: {(issue.suggestion or '(none)')[:600]}"
    )
    issue_dict = {
        "title": issue.title,
        "severity": issue.severity,
        "category": issue.category,
        "file_path": issue.file_path,
        "line_number": issue.line_number,
        "status": issue.status,
        "description": issue.description,
        "suggestion": issue.suggestion,
        "review_title": review_title,
    }
    return summary, issue_dict


def _build_file_context(file) -> tuple[str, dict]:
    """Build chat context from a workspace file opened in the AI editor."""
    content = file.content or ""
    line_count = len(content.splitlines())
    symbols = [
        line.strip().split("(")[0].split(":")[0].split()[-1]
        for line in content.splitlines()
        if line.strip().startswith(("def ", "class ", "func ", "interface ", "type "))
    ][:12]
    todo_count = sum(1 for line in content.splitlines() if "TODO" in line or "FIXME" in line)
    excerpt = content[:4000]
    summary = (
        f"当前编辑器文件：{file.filename}（{file.language}，{line_count} 行）\n"
        f"主要符号：{'、'.join(symbols) if symbols else '（未识别）'}\n"
        f"```\n{excerpt}\n```"
    )
    file_dict = {
        "filename": file.filename,
        "language": file.language,
        "line_count": line_count,
        "symbols": symbols,
        "todo_count": todo_count,
        "content": excerpt,
    }
    return summary, file_dict


@router.post("/sessions", response_model=ChatSessionDetail, status_code=status.HTTP_201_CREATED)
async def create_chat_session(
    payload: ChatSessionCreateRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ChatSessionDetail:
    """Create a chat session, optionally bound to a review report or issue context."""
    context_review_id, context_issue_id = await _validate_context_ref(
        db,
        scope,
        context_type=payload.context_type,
        review_id=payload.review_id,
        issue_id=payload.issue_id,
    )

    title = (payload.title or "").strip()
    if not title:
        if context_review_id is not None:
            review = (
                await db.execute(select(Review.title).where(Review.id == context_review_id))
            ).scalar_one_or_none()
            title = f"审查讨论：{review or '审查报告'}"[:255]
        elif context_issue_id is not None:
            issue = (
                await db.execute(
                    select(ReviewIssue.title).where(ReviewIssue.id == context_issue_id)
                )
            ).scalar_one_or_none()
            title = f"问题讨论：{issue or '问题'}"[:255]
        else:
            title = "新对话"

    chat_session = ChatSession(
        owner_id=scope.user.id,
        title=title,
        context_type=payload.context_type,
        context_review_id=context_review_id,
        context_issue_id=context_issue_id,
    )
    db.add(chat_session)
    await db.commit()
    await db.refresh(chat_session)
    return ChatSessionDetail(
        **ChatSessionItem.model_validate(chat_session).model_dump(),
        messages=[],
    )


@router.get("/sessions", response_model=ChatSessionListResponse)
async def list_chat_sessions(
    q: Annotated[str | None, Query(), AfterValidator(reject_null_bytes)] = None,
    context_type: ChatContextType | None = Query(default=None, alias="context_type"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ChatSessionListResponse:
    """List chat sessions with message counts and last message previews."""
    filters = []
    if scope.owner_filter_id is not None:
        filters.append(ChatSession.owner_id == scope.owner_filter_id)
    if context_type is not None:
        filters.append(ChatSession.context_type == context_type)
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        filters.append(ChatSession.title.ilike(pattern))

    total = int(
        (
            await db.execute(select(func.count(ChatSession.id)).where(*filters))
        ).scalar_one()
        or 0
    )
    stmt = (
        select(ChatSession)
        .where(*filters)
        .order_by(ChatSession.updated_at.desc())
        .offset(offset)
        .limit(limit)
    )
    rows = list((await db.execute(stmt)).scalars().all())

    items: list[ChatSessionSummary] = []
    for row in rows:
        message_count = int(
            (
                await db.execute(
                    select(func.count(ChatMessage.id)).where(ChatMessage.session_id == row.id)
                )
            ).scalar_one()
            or 0
        )
        last_row = (
            await db.execute(
                select(ChatMessage.role, ChatMessage.content, ChatMessage.created_at)
                .where(ChatMessage.session_id == row.id)
                .order_by(ChatMessage.created_at.desc())
                .limit(1)
            )
        ).first()
        items.append(
            ChatSessionSummary(
                **ChatSessionItem.model_validate(row).model_dump(),
                message_count=message_count,
                last_message_preview=(last_row[1][:80] if last_row else None),
                last_message_at=(last_row[2] if last_row else None),
            )
        )

    return ChatSessionListResponse(items=items, total=total)


@router.get("/sessions/{session_id}", response_model=ChatSessionDetail)
async def get_chat_session(
    session_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ChatSessionDetail:
    """Return a chat session with its full ordered message history."""
    chat_session = await _get_session_or_404(db, session_id, scope)
    res = await db.execute(
        select(ChatMessage)
        .where(ChatMessage.session_id == chat_session.id)
        .order_by(ChatMessage.created_at.asc())
    )
    messages = list(res.scalars().all())
    return ChatSessionDetail(
        **ChatSessionItem.model_validate(chat_session).model_dump(),
        messages=[ChatMessageItem.model_validate(m) for m in messages],
    )


@router.patch("/sessions/{session_id}", response_model=ChatSessionDetail)
async def rename_chat_session(
    session_id: UUID,
    payload: ChatSessionRenameRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ChatSessionDetail:
    """Rename a chat session."""
    chat_session = await _get_session_or_404(db, session_id, scope)
    chat_session.title = payload.title.strip()[:255]
    await db.commit()
    await db.refresh(chat_session)
    return ChatSessionDetail(
        **ChatSessionItem.model_validate(chat_session).model_dump(),
        messages=[],
    )


@router.delete("/sessions/{session_id}", response_model=ChatDeleteResponse)
async def delete_chat_session(
    session_id: UUID,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ChatDeleteResponse:
    """Delete a chat session and all its messages."""
    chat_session = await _get_session_or_404(db, session_id, scope)
    await db.delete(chat_session)
    await db.commit()
    return ChatDeleteResponse(deleted=True, id=session_id)


@router.post("/sessions/{session_id}/messages", response_model=ChatSendResponse)
async def send_chat_message(
    session_id: UUID,
    payload: ChatSendRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ChatSendResponse:
    """Persist a user message and generate the assistant reply (never returns 500)."""
    chat_session = await _get_session_or_404(db, session_id, scope)

    context_summary: str | None = None
    review_dict: dict | None = None
    issue_dict: dict | None = None
    file_dict: dict | None = None

    # Transient per-message workspace file context (AI editor side panel).
    if payload.file_id is not None:
        file = (
            await db.execute(select(WorkspaceFile).where(WorkspaceFile.id == payload.file_id))
        ).scalar_one_or_none()
        if file is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Workspace file not found",
            )
        if not scope.is_admin_view and file.owner_id != scope.user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not authorized to use this workspace file as chat context",
            )
        context_summary, file_dict = _build_file_context(file)

    # v0.26.0 @codebase retrieval (Cursor parity): enabled explicitly via
    # use_codebase or implicitly by mentioning "@codebase" in the message.
    use_codebase = bool(payload.use_codebase) or "@codebase" in payload.content.lower()
    codebase_context: str | None = None
    if use_codebase:
        codebase_context = (
            await rag_service.build_codebase_context(
                db,
                owner_id=scope.user.id,
                query=payload.content,
                limit=6,
            )
        ) or None

    # v0.26.0 project rules (AGENTS.md, Cursor parity): root rulebook auto-
    # injected into every chat turn when present.
    rules = await project_rules_service.get_project_rules(db, owner_id=scope.user.id)
    project_rules = rules.content if rules else None

    if context_summary is None and chat_session.context_review_id is not None:
        review = (
            await db.execute(
                select(Review).where(Review.id == chat_session.context_review_id)
            )
        ).scalar_one_or_none()
        if review is not None:
            issue_rows = list(
                (
                    await db.execute(
                        select(ReviewIssue)
                        .where(ReviewIssue.review_id == review.id)
                        .order_by(ReviewIssue.created_at.asc())
                    )
                ).scalars().all()
            )
            context_summary, review_dict = _build_review_context(review, issue_rows)
    elif chat_session.context_issue_id is not None:
        issue = (
            await db.execute(
                select(ReviewIssue).where(ReviewIssue.id == chat_session.context_issue_id)
            )
        ).scalar_one_or_none()
        if issue is not None:
            review = (
                await db.execute(select(Review).where(Review.id == issue.review_id))
            ).scalar_one_or_none()
            context_summary, issue_dict = _build_issue_context(issue, review)

    history_rows = list(
        (
            await db.execute(
                select(ChatMessage)
                .where(ChatMessage.session_id == chat_session.id)
                .order_by(ChatMessage.created_at.desc())
                .limit(_HISTORY_LIMIT)
            )
        ).scalars().all()
    )
    history_rows.reverse()
    history = [
        {"role": row.role, "content": row.content[:2000]} for row in history_rows
    ]

    # v0.22.0 agent platform: resolve the selected agent (preset or profile).
    agent_def = None
    if payload.agent_key:
        agent_def = await agent_service.resolve_agent(db, scope.user.id, payload.agent_key)
        if agent_def is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Agent 不存在或已停用",
            )

    # Multimodal attachments: text files become grounded context, images go
    # to the LLM as OpenAI-compatible image_url parts.
    attachment_meta: list[dict] = [
        {"filename": a.filename, "mime_type": a.mime_type, "size": a.size}
        for a in payload.attachments
    ]
    text_blocks: list[str] = []
    image_parts: list[dict] = []
    for att in payload.attachments:
        if att.mime_type.startswith("image/") and att.data_base64:
            image_parts.append(
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{att.mime_type};base64,{att.data_base64}"},
                }
            )
        elif att.text is not None and att.text.strip():
            text_blocks.append(f"--- 附件 {att.filename} ---\n{att.text[:8000]}")

    attachment_note = (
        "\n\n[附件] " + "、".join(m["filename"] for m in attachment_meta)
        if attachment_meta
        else ""
    )

    user_message = ChatMessage(
        session_id=chat_session.id,
        owner_id=scope.user.id,
        role="user",
        content=payload.content + attachment_note,
        agent_key=payload.agent_key or "",
        attachments=json.dumps(attachment_meta) if attachment_meta else None,
    )
    db.add(user_message)
    await db.commit()
    await db.refresh(user_message)

    # Text handed to the model: user content + extracted text attachments.
    user_llm_text = payload.content + (
        "\n\n" + "\n\n".join(text_blocks) if text_blocks else ""
    )
    final_user_content: str | list[dict] = (
        [{"type": "text", "text": user_llm_text}] + image_parts if image_parts else user_llm_text
    )

    # Generate assistant reply; LLM failures always fall back deterministically.
    if context_summary is None and (chat_session.context_review_id or chat_session.context_issue_id):
        context_summary = None  # context target vanished (SET NULL FK semantics)

    skill_context = await skill_service.get_active_skill_prompt(db, scope.user.id, "chat")

    # Agent tool selection:
    # - In Workspace Agent mode (payload.agent=True + client workspace tools), allow
    #   specialist/custom agent personas to collaborate with client-side workspace tools.
    # - In standalone chat mode (payload.agent=False), platform agents keep server-side
    #   sandbox_run only.
    workspace_client_tools = _sanitize_tools(payload.tools) if payload.agent else []
    use_client_workspace_tools = bool(payload.agent and workspace_client_tools)
    if agent_def is not None:
        agent_persona = agent_service.persona_prompt(agent_def)
        if use_client_workspace_tools:
            agent_tools = workspace_client_tools
        else:
            agent_tools = [
                t for t in agent_service.effective_tools(agent_def) if t == TOOL_SANDBOX_RUN
            ]
    else:
        agent_tools = workspace_client_tools
        agent_persona = None
    agent_tool_prompt = build_agent_tool_prompt(agent_tools) if agent_tools else None

    def _fallback_content() -> str:
        base = fallback_chat_reply(
            payload.content,
            review=review_dict,
            issue=issue_dict,
            file=file_dict,
        )
        if attachment_meta:
            names = "、".join(m["filename"] for m in attachment_meta)
            base += f"\n\n已收到附件：{names}。配置模型后即可分析附件内容。"
        return base

    def _round_messages(user_turn: str | list[dict], history_turns: list[dict]) -> list[dict]:
        return build_chat_messages(
            context_summary=context_summary,
            history=history_turns,
            user_message=user_turn,
            skill_context=skill_context,
            agent_tool_prompt=agent_tool_prompt,
            agent_persona=agent_persona,
            codebase_context=codebase_context,
            project_rules=project_rules,
        )

    messages = _round_messages(final_user_content, history)
    provider_override = None
    if payload.provider_id is not None:
        provider_override = await resolve_provider_by_id(db, scope.user.id, payload.provider_id)
        if provider_override is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Selected model provider not found",
            )
    try:
        llm_kwargs: dict = {
            "messages": messages,
            "fallback_fn": _fallback_content,
            "operation": "chat",
            "db": db,
            "user_id": scope.user.id,
            "review_id": chat_session.context_review_id,
            "issue_id": chat_session.context_issue_id,
        }
        if provider_override is not None:
            llm_kwargs["provider_override"] = provider_override
        llm_res = await llm.chat_text(**llm_kwargs)
        reply_content = llm_res.content
        model_used = llm_res.model
        is_fallback = llm_res.is_fallback
        total_tokens = llm_res.total_tokens
        cost_usd = llm_res.estimated_cost_usd
        latency_ms = llm_res.latency_ms
    except Exception as exc:  # pragma: no cover - double defense-in-depth
        logger.warning("Unexpected chat LLM failure for session %s: %s", session_id, exc)
        reply_content = _fallback_content()
        model_used = "deterministic-fallback"
        is_fallback = True
        total_tokens = 0
        cost_usd = None
        latency_ms = 0

    # v0.22.0 sandbox loop: standalone platform agents execute sandbox_run server-side
    # and feed the real output back for the final answer.
    sandbox_rounds = 0
    sandbox_used = False
    if agent_def is not None and not use_client_workspace_tools and TOOL_SANDBOX_RUN in agent_tools:
        while sandbox_rounds < _SANDBOX_MAX_ROUNDS:
            parsed = parse_tool_call(reply_content)
            if parsed is None or parsed.tool != TOOL_SANDBOX_RUN:
                break
            code = str(parsed.args.get("code", ""))
            result = await sandbox_service.run_sandbox_code(code, user_id=scope.user.id)
            sandbox_rounds += 1
            sandbox_used = True

            # Persist the model's sandbox request (already executed: status ok).
            db.add(
                ChatMessage(
                    session_id=chat_session.id,
                    owner_id=scope.user.id,
                    role="assistant",
                    content=parsed.cleaned_text or "正在沙盒中运行代码…",
                    model_used=(model_used or "")[:128],
                    is_fallback=is_fallback,
                    total_tokens=total_tokens,
                    estimated_cost_usd=cost_usd if cost_usd is not None else 0,
                    latency_ms=latency_ms,
                    tool_call=json.dumps({"tool": TOOL_SANDBOX_RUN, "args": {"code": code}}),
                    tool_status="ok",
                )
            )
            status_label = "成功" if result.ok else "失败"
            db.add(
                ChatMessage(
                    session_id=chat_session.id,
                    owner_id=scope.user.id,
                    role="tool",
                    content=f"{status_label}：{result.output}",
                )
            )
            await db.commit()

            round_history = history + [
                {"role": "user", "content": user_llm_text[:2000]},
                {"role": "assistant", "content": (parsed.cleaned_text or "")[:2000]},
            ]
            try:
                llm_res = await llm.chat_text(
                    messages=_round_messages(
                        f"[TOOL_RESULT] 工具 sandbox_run 执行{status_label}：\n{result.output}",
                        round_history,
                    ),
                    fallback_fn=_fallback_content,
                    operation="chat",
                    db=db,
                    user_id=scope.user.id,
                    review_id=chat_session.context_review_id,
                    issue_id=chat_session.context_issue_id,
                )
                reply_content = llm_res.content
                model_used = llm_res.model
                is_fallback = llm_res.is_fallback
                total_tokens = llm_res.total_tokens
                cost_usd = llm_res.estimated_cost_usd
                latency_ms = llm_res.latency_ms
            except Exception as exc:  # pragma: no cover - double defense-in-depth
                logger.warning("Sandbox follow-up LLM failure: %s", exc)
                reply_content = _fallback_content()
                model_used = "deterministic-fallback"
                is_fallback = True
                total_tokens = 0
                cost_usd = None
                latency_ms = 0

        # Strip a lingering sandbox request once the round budget is spent.
        final_parsed = parse_tool_call(reply_content)
        if final_parsed is not None and final_parsed.tool == TOOL_SANDBOX_RUN:
            reply_content = (
                final_parsed.cleaned_text
                or "沙盒执行次数已达上限，请基于以上结果继续。"
            )

    # Workspace agent mode (including specialist persona + workspace tools): tool calls stay client-side.
    tool_call_model: ChatToolCall | None = None
    tool_call_json: str | None = None
    if (agent_def is None or use_client_workspace_tools) and payload.agent and agent_tools:
        parsed = parse_tool_call(reply_content)
        if parsed is not None:
            tool_call_model = ChatToolCall(tool=parsed.tool, args=parsed.args)
            tool_call_json = json.dumps({"tool": parsed.tool, "args": parsed.args})
            reply_content = parsed.cleaned_text or f"请求调用工具 {parsed.tool}"

    if sandbox_used:
        reply_content = f"{reply_content}\n\n（本次回答包含 {sandbox_rounds} 次服务端沙盒代码执行）"

    assistant_message = ChatMessage(
        session_id=chat_session.id,
        owner_id=scope.user.id,
        role="assistant",
        content=reply_content,
        model_used=(model_used or "")[:128],
        is_fallback=is_fallback,
        total_tokens=total_tokens,
        estimated_cost_usd=cost_usd if cost_usd is not None else 0,
        latency_ms=latency_ms,
        tool_call=tool_call_json,
        tool_status="pending" if tool_call_json else "",
        agent_key=payload.agent_key or "",
    )
    db.add(assistant_message)
    chat_session.updated_at = utcnow()
    await db.commit()
    await db.refresh(assistant_message)

    return ChatSendResponse(
        session_id=chat_session.id,
        user_message=ChatMessageItem.model_validate(user_message),
        assistant_message=ChatMessageItem.model_validate(assistant_message),
        session_title=chat_session.title,
        tool_call=tool_call_model,
        agent_finished=tool_call_model is None,
    )


@router.post(
    "/sessions/{session_id}/tools/result",
    response_model=ChatToolResultResponse,
)
async def submit_tool_result(
    session_id: UUID,
    payload: ChatToolResultRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ChatToolResultResponse:
    """Feed a client-side tool execution result back and generate the next reply."""
    chat_session = await _get_session_or_404(db, session_id, scope)

    # Server-side loop guard: tool round-trips since the last user message.
    recent_rows = list(
        (
            await db.execute(
                select(ChatMessage)
                .where(ChatMessage.session_id == chat_session.id)
                .order_by(ChatMessage.created_at.desc())
                .limit(60)
            )
        ).scalars().all()
    )
    tool_roundtrips = 0
    for row in recent_rows:  # newest first
        if row.role == "tool":
            tool_roundtrips += 1
        elif row.role == "user":
            break
    if tool_roundtrips >= AGENT_TOOL_LOOP_LIMIT:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Agent tool loop limit reached",
        )

    target = (
        await db.execute(select(ChatMessage).where(ChatMessage.id == payload.assistant_message_id))
    ).scalar_one_or_none()
    if (
        target is None
        or target.session_id != chat_session.id
        or target.role != "assistant"
        or not target.tool_call
    ):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Assistant message with a pending tool call not found",
        )
    if not scope.is_admin_view and target.owner_id != scope.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to submit a tool result for this message",
        )
    try:
        stored_call = json.loads(target.tool_call)
    except (json.JSONDecodeError, ValueError):
        stored_call = None
    if not isinstance(stored_call, dict) or stored_call.get("tool") != payload.tool:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Tool name does not match the pending tool call",
        )
    if target.tool_status != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Tool result already submitted for this message",
        )

    # Persist the tool execution result as a hidden "tool" role message.
    status_label = "成功" if payload.ok else "失败"
    tool_message = ChatMessage(
        session_id=chat_session.id,
        owner_id=scope.user.id,
        role="tool",
        content=f"{status_label}：{payload.output}",
    )
    target.tool_status = "ok" if payload.ok else "error"
    db.add(tool_message)
    await db.commit()
    await db.refresh(tool_message)
    await db.refresh(target)

    context_summary, review_dict, issue_dict = await _load_session_context(db, scope, chat_session)
    if context_summary is None and (chat_session.context_review_id or chat_session.context_issue_id):
        context_summary = None  # context target vanished (SET NULL FK semantics)

    history_rows = list(
        (
            await db.execute(
                select(ChatMessage)
                .where(
                    ChatMessage.session_id == chat_session.id,
                    ChatMessage.id != tool_message.id,
                )
                .order_by(ChatMessage.created_at.desc())
                .limit(_HISTORY_LIMIT)
            )
        ).scalars().all()
    )
    history_rows.reverse()
    history = [
        {"role": row.role, "content": row.content[:2000]} for row in history_rows
    ]

    skill_context = await skill_service.get_active_skill_prompt(db, scope.user.id, "chat")

    # v0.26.0 AGENTS.md 项目规则：agent 工具回调轮同样注入
    rules = await project_rules_service.get_project_rules(db, owner_id=scope.user.id)
    project_rules = rules.content if rules else None

    agent_tools = _sanitize_tools(payload.tools) or list(AGENT_TOOLS.keys())
    agent_tool_prompt = build_agent_tool_prompt(agent_tools)

    user_turn = (
        f"[TOOL_RESULT] 工具 {payload.tool} 执行{status_label}：\n{payload.output[:6000]}"
    )
    messages = build_chat_messages(
        context_summary=context_summary,
        history=history,
        user_message=user_turn,
        skill_context=skill_context,
        agent_tool_prompt=agent_tool_prompt,
        project_rules=project_rules,
    )
    try:
        llm_res = await llm.chat_text(
            messages=messages,
            fallback_fn=lambda: fallback_chat_reply(
                f"工具 {payload.tool} 的执行结果：\n{payload.output[:500]}"
            ),
            operation="chat",
            db=db,
            user_id=scope.user.id,
            review_id=chat_session.context_review_id,
            issue_id=chat_session.context_issue_id,
        )
        reply_content = llm_res.content
        model_used = llm_res.model
        is_fallback = llm_res.is_fallback
        total_tokens = llm_res.total_tokens
        cost_usd = llm_res.estimated_cost_usd
        latency_ms = llm_res.latency_ms
    except Exception as exc:  # pragma: no cover - double defense-in-depth
        logger.warning("Unexpected agent chat LLM failure for session %s: %s", session_id, exc)
        reply_content = fallback_chat_reply(
            f"工具 {payload.tool} 的执行结果：\n{payload.output[:500]}"
        )
        model_used = "deterministic-fallback"
        is_fallback = True
        total_tokens = 0
        cost_usd = None
        latency_ms = 0

    tool_call_model: ChatToolCall | None = None
    tool_call_json: str | None = None
    parsed = parse_tool_call(reply_content)
    if parsed is not None:
        tool_call_model = ChatToolCall(tool=parsed.tool, args=parsed.args)
        tool_call_json = json.dumps({"tool": parsed.tool, "args": parsed.args})
        reply_content = parsed.cleaned_text or f"请求调用工具 {parsed.tool}"

    assistant_message = ChatMessage(
        session_id=chat_session.id,
        owner_id=scope.user.id,
        role="assistant",
        content=reply_content,
        model_used=(model_used or "")[:128],
        is_fallback=is_fallback,
        total_tokens=total_tokens,
        estimated_cost_usd=cost_usd if cost_usd is not None else 0,
        latency_ms=latency_ms,
        tool_call=tool_call_json,
        tool_status="pending" if tool_call_json else "",
    )
    db.add(assistant_message)
    chat_session.updated_at = utcnow()
    await db.commit()
    await db.refresh(assistant_message)

    return ChatToolResultResponse(
        assistant_message=ChatMessageItem.model_validate(assistant_message),
        tool_call=tool_call_model,
        agent_finished=tool_call_model is None,
    )


_COMMIT_MESSAGE_PROMPT = """你是 Git 提交信息助手。请根据下面的 diff 生成一条提交信息。

要求：
- Conventional Commits 格式：type(scope): 简述，例如 feat(auth): 添加登录重试
- type 从 feat / fix / refactor / docs / test / chore / perf 中选择
- 只输出这一行提交信息本身，不要任何解释、代码块或多余文本
- 使用与 diff 内容匹配的语言（代码注释是英文则用英文，否则用中文）{branch_hint}

Diff:
```diff
{diff}
```"""


@router.post("/commit-message", response_model=ChatCommitMessageResponse)
async def generate_commit_message(
    payload: ChatCommitMessageRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ChatCommitMessageResponse:
    """Generate a one-line Conventional Commits message from a git diff (BYOK)."""
    diff = payload.diff.strip()
    if not diff:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="diff 不能为空",
        )
    branch_hint = (
        f"\n- 当前分支：{payload.branch.strip()}" if payload.branch.strip() else ""
    )
    messages = [
        {
            "role": "system",
            "content": "你是 Git 提交信息助手，只输出一行提交信息，无任何其他内容。",
        },
        {
            "role": "user",
            "content": _COMMIT_MESSAGE_PROMPT.format(
                branch_hint=branch_hint, diff=diff[:20000]
            ),
        },
    ]
    try:
        llm_res = await llm.chat_text(
            messages=messages,
            fallback_fn=lambda: "",
            operation="chat",
            db=db,
            user_id=scope.user.id,
        )
    except Exception as exc:  # pragma: no cover - LLM client failure path
        logger.warning("Commit message generation failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="提交信息生成失败，请稍后重试",
        ) from exc
    if llm_res.is_fallback:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="未配置可用的 LLM Provider，无法生成提交信息",
        )
    for raw_line in (llm_res.content or "").splitlines():
        text = raw_line.strip().strip("`").strip()
        if text:
            return ChatCommitMessageResponse(message=text[:200])
    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="模型未返回有效的提交信息",
    )


_ASR_MAX_AUDIO_BYTES = 12 * 1024 * 1024
_ASR_CHAT_ONLY_HOSTS = ("api.deepseek.com", "api.moonshot.cn", "api.anthropic.com")


def _asr_models_for_base_url(base_url: str) -> tuple[list[str], bool]:
    """Return (candidate_asr_models, is_known_asr_vendor) for an OpenAI-compatible base_url."""
    lower = (base_url or "").lower()
    if "bigmodel.cn" in lower:
        return (["glm-asr-2512", "glm-asr"], True)
    if "siliconflow." in lower:
        return (["FunAudioLLM/SenseVoiceSmall"], True)
    if "groq.com" in lower:
        return (["whisper-large-v3-turbo", "whisper-large-v3"], True)
    if "openai.com" in lower:
        return (["gpt-4o-mini-transcribe", "whisper-1"], True)
    if "dashscope.aliyuncs.com" in lower:
        return (["paraformer-v2", "whisper-1"], True)
    if any(host in lower for host in _ASR_CHAT_ONLY_HOSTS):
        return ([], False)
    return (["whisper-1"], False)


@router.post("/transcribe", response_model=ChatTranscribeResponse)
async def transcribe_audio(
    payload: ChatTranscribeRequest,
    scope: ViewScope = Depends(resolve_view_scope),
    db: AsyncSession = Depends(get_db),
) -> ChatTranscribeResponse:
    """High-accuracy neural speech-to-text via the user's configured BYOK ASR provider.

    Automatically maps Zhipu BigModel (glm-asr-2512), SiliconFlow (SenseVoiceSmall),
    Groq (whisper-large-v3-turbo), OpenAI (gpt-4o-mini-transcribe / whisper-1), and
    compatible local/cloud Whisper gateways using the user's existing API key.
    """
    try:
        audio_bytes = base64.b64decode(payload.audio_base64.strip(), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="音频编码无效，请重试录音",
        ) from exc
    if len(audio_bytes) < 100 or len(audio_bytes) > _ASR_MAX_AUDIO_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="录音时长过短或音频体积超过 12MB 上限",
        )

    rows = list(
        (
            await db.execute(
                select(LLMProvider)
                .where(LLMProvider.owner_id == scope.user.id)
                .order_by(LLMProvider.is_active.desc(), LLMProvider.updated_at.desc())
            )
        )
        .scalars()
        .all()
    )

    candidates: list[tuple[str, str, str, list[str], bool]] = []
    # Prioritize requested provider_id, then active/known-ASR providers
    ordered_rows: list[LLMProvider] = []
    if payload.provider_id is not None:
        matched = next((r for r in rows if r.id == payload.provider_id), None)
        if matched is not None:
            ordered_rows.append(matched)
    for row in rows:
        if row not in ordered_rows:
            ordered_rows.append(row)

    for row in ordered_rows:
        api_key = (decrypt_secret(row.api_key_cipher or "") or "").strip()
        models, known = _asr_models_for_base_url(row.base_url)
        if not models:
            continue
        candidates.append((row.name, row.base_url.rstrip("/"), api_key, models, known))

    # Prefer known ASR-capable vendors (e.g. Zhipu / SiliconFlow / OpenAI / Groq) ahead of generic URLs
    candidates.sort(key=lambda item: (0 if item[4] else 1))

    if not candidates and (settings.LLM_API_KEY or "").strip():
        env_models, env_known = _asr_models_for_base_url(settings.LLM_BASE_URL)
        if env_models:
            candidates.append(
                ("默认环境模型", settings.LLM_BASE_URL.rstrip("/"), settings.LLM_API_KEY.strip(), env_models, env_known)
            )

    if not candidates:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="当前未配置支持语音转写的模型服务（推荐在「模型配置」中接入智谱 GLM、硅基流动、Groq 或 OpenAI）",
        )

    safe_filename = payload.filename.strip().replace("\\", "/").split("/")[-1] or "speech.wav"
    safe_mime = payload.mime_type.strip() or "audio/wav"
    last_error = "语音转写服务暂不可用"
    t0 = time.perf_counter()

    async with httpx.AsyncClient(timeout=httpx.Timeout(35.0)) as http_client:
        for provider_name, base_url, api_key, model_list, _known in candidates:
            endpoint = f"{base_url}/audio/transcriptions"
            headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
            is_bigmodel = "bigmodel.cn" in base_url.lower()
            for asr_model in model_list:
                form_data: dict[str, str] = {"model": asr_model}
                if is_bigmodel:
                    form_data["stream"] = "false"
                elif payload.language.strip():
                    form_data["language"] = payload.language.strip()
                try:
                    resp = await http_client.post(
                        endpoint,
                        headers=headers,
                        data=form_data,
                        files={"file": (safe_filename, audio_bytes, safe_mime)},
                    )
                except httpx.HTTPError as exc:
                    last_error = f"{provider_name} 网络请求失败：{exc}"
                    logger.info("ASR network error (%s / %s): %s", provider_name, asr_model, exc)
                    break

                if resp.status_code == 200:
                    text = ""
                    try:
                        body = resp.json()
                        if isinstance(body, dict):
                            text = str(body.get("text") or body.get("result") or "").strip()
                        elif isinstance(body, str):
                            text = body.strip()
                    except ValueError:
                        text = (resp.text or "").strip()
                    latency_ms = max(0, int((time.perf_counter() - t0) * 1000))
                    return ChatTranscribeResponse(
                        text=text,
                        model=asr_model,
                        provider_name=provider_name,
                        latency_ms=latency_ms,
                    )

                detail_snip = (resp.text or "")[:180].strip()
                last_error = f"{provider_name} ({asr_model}) 返回 HTTP {resp.status_code}：{detail_snip}"
                logger.info("ASR HTTP %s (%s / %s): %s", resp.status_code, provider_name, asr_model, detail_snip)
                # Auth failure -> skip trying second model on same provider
                if resp.status_code in (401, 403):
                    break

    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail=f"高精度语音转写失败（{last_error}）",
    )
    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="生成结果为空，请重试",
    )
