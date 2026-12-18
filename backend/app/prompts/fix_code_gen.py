"""Structured AI code-patch generation templates (v0.18.0 自动修复)."""

from __future__ import annotations

from pydantic import BaseModel, Field


class LLMFixCodeOutput(BaseModel):
    """Structured output returned by the auto-fix LLM call or deterministic fallback."""

    patch_code: str = Field(..., min_length=1)
    explanation: str = Field(..., min_length=1)
    confidence: str = Field(default="medium")


FIX_CODE_SYSTEM_PROMPT = """You are Argus AI's autonomous code repair engine.
Given one detected code review issue plus its source context, output corrected code that fully eliminates the issue.
Respond with a SINGLE valid JSON object ONLY (no Markdown fences, no prose outside the JSON):
{
  "patch_code": "<corrected code>",
  "explanation": "<why this fixes the issue>",
  "confidence": "high" | "medium" | "low"
}

Rules:
- If full_file_mode is true, patch_code MUST be the COMPLETE corrected file content (every line, ready to save as-is).
- If full_file_mode is false, patch_code MUST be the smallest self-contained corrected code block: the complete function/class containing the defect plus any imports it requires.
- Preserve the original language, style, naming, and public API signatures. Fix ONLY the reported defect.
- Never include Markdown fences or line numbers inside patch_code.
- confidence reflects certainty that the patch compiles and fully fixes the issue.
"""


def build_fix_code_messages(
    *,
    title: str,
    severity: str,
    category: str,
    file_path: str,
    line_number: int | None,
    description: str,
    suggestion: str,
    language: str,
    full_file_mode: bool,
    context_code: str,
) -> list[dict[str, str]]:
    """Construct OpenAI-style chat messages for generating a corrected code patch."""
    location = f"{file_path}:{line_number}" if line_number is not None else file_path
    mode_note = (
        "TRUE -> patch_code = complete corrected file content"
        if full_file_mode
        else "FALSE -> patch_code = smallest self-contained corrected code block (whole function/class)"
    )
    user_content = (
        f"Issue Details:\n"
        f"- Title: {title}\n"
        f"- Severity: {severity}\n"
        f"- Category: {category}\n"
        f"- Location: {location}\n"
        f"- Language: {language}\n"
        f"- full_file_mode: {mode_note}\n\n"
        f"Description:\n{description or '(none)'}\n\n"
        f"Suggested Remediation:\n{suggestion or '(none)'}\n\n"
        f"Source Context ({'full file' if full_file_mode else 'defect snippet'}):\n"
        f"```\n{context_code or '(none)'}\n```\n"
    )
    return [
        {"role": "system", "content": FIX_CODE_SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]
