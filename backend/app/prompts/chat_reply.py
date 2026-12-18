"""Chat assistant system prompt and message assembly."""

from __future__ import annotations

CHAT_SYSTEM_PROMPT = """You are Argus AI's engineering assistant embedded in a code review and delivery platform.
You help developers:
- explain review verdicts, scores, and detected issues,
- discuss how to fix a specific issue (guidance, minimal diffs, safety guards),
- answer questions about the platform workflow (submit diff -> AI review -> issues -> fix prompt -> SDD requirements -> TDD task generation -> deployment pipeline),
- reason about requirements decomposition (SDD) and test-first development (TDD).

Rules:
- Reply in the same language as the user message (default Simplified Chinese).
- Be concise and concrete; use short Markdown sections or bullet lists.
- When code is involved, use fenced code blocks with a language tag.
- If conversation context (a review report or an issue) is provided, ground every answer in it and never invent issue IDs, scores, or counts.
- Never claim to execute code or deployments; you only advise (sandbox_run tool results are the exception: they are real execution output).
"""


def build_chat_messages(
    *,
    context_summary: str | None,
    history: list[dict[str, str]],
    user_message: str | list[dict],
    skill_context: str | None = None,
    agent_tool_prompt: str | None = None,
    agent_persona: str | None = None,
    codebase_context: str | None = None,
    project_rules: str | None = None,
) -> list[dict]:
    """Assemble chat messages: system prompt, persona, skills, tools, context, history, user turn.

    ``user_message`` may be a multimodal content array (OpenAI-compatible
    ``[{type: "text"}, {type: "image_url"}]`` parts) when the turn carries
    image attachments. ``codebase_context`` carries v0.26.0 @codebase
    retrieval results (most relevant workspace file chunks).
    ``project_rules`` carries the v0.26.0 root AGENTS.md rulebook that every
    answer must follow.
    """
    messages: list[dict] = [{"role": "system", "content": CHAT_SYSTEM_PROMPT}]

    if project_rules and project_rules.strip():
        messages.append(
            {
                "role": "system",
                "content": (
                    "Project rules (AGENTS.md, user-defined conventions - apply "
                    f"them to every answer):\n{project_rules.strip()}"
                ),
            }
        )

    if agent_persona and agent_persona.strip():
        messages.append({"role": "system", "content": agent_persona.strip()})

    if agent_tool_prompt and agent_tool_prompt.strip():
        messages.append({"role": "system", "content": agent_tool_prompt.strip()})

    if skill_context and skill_context.strip():
        messages.append({"role": "system", "content": skill_context.strip()})

    if context_summary and context_summary.strip():
        messages.append(
            {
                "role": "system",
                "content": f"Conversation context (ground truth, do not contradict it):\n{context_summary}",
            }
        )

    if codebase_context and codebase_context.strip():
        messages.append(
            {
                "role": "system",
                "content": (
                    "Codebase retrieval (@codebase, most relevant workspace file "
                    f"chunks):\n{codebase_context}"
                ),
            }
        )

    for turn in history:
        role = turn.get("role", "user")
        content = turn.get("content", "")
        if not content.strip():
            continue
        if role == "tool":
            # Tool execution results are surfaced to the model as user turns.
            messages.append({"role": "user", "content": f"[TOOL_RESULT]\n{content}"})
        elif role in ("user", "assistant"):
            messages.append({"role": role, "content": content})

    messages.append({"role": "user", "content": user_message})
    return messages
