"""Prompt self-evolution suggestion prompt (v0.25.0)."""

from __future__ import annotations

import json

PROMPT_EVOLUTION_SYSTEM_PROMPT = """You are Argus AI's prompt evolution engineer.
Given aggregated failure telemetry for the platform's LLM pipelines (code review, SDD decomposition, TDD generation, auto fix, chat, ...), produce concrete prompt-improvement suggestions.
Output plain Markdown with these sections: 失败模式诊断, Prompt 改进建议, 预期收益.
Rules:
- Ground every statement in the provided failure statistics; never invent numbers.
- For each affected pipeline, propose at least one specific, copy-pastable prompt instruction addition (e.g. an extra constraint line for the system prompt).
- Separate infrastructure failures (auth, timeout, quota) from quality failures (schema validation, empty output) and only propose prompt changes for quality failures.
- Keep it under 300 words; use bullet lists.
- Reply in Simplified Chinese.
"""


def build_prompt_evolution_messages(*, failure_digest: dict) -> list[dict[str, str]]:
    telemetry = json.dumps(failure_digest, ensure_ascii=False, default=str, indent=2)
    user_content = (
        "LLM Failure Telemetry (JSON):\n"
        f"{telemetry}\n\n"
        "Analyze the failure patterns and produce the prompt improvement report now."
    )
    return [
        {"role": "system", "content": PROMPT_EVOLUTION_SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]
