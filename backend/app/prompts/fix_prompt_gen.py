"""Structured AI fix-prompt generation templates."""

from __future__ import annotations

from pydantic import BaseModel, Field


class LLMFixPromptOutput(BaseModel):
    """Structured output returned by fix-prompt LLM generation or deterministic fallback."""

    prompt_markdown: str = Field(..., min_length=1)
    verification_steps: list[str] = Field(default_factory=list)


FIX_PROMPT_SYSTEM_PROMPT = """You are Argus AI's remediation architect.
Given a detected code review issue, generate a self-contained, copy-pasteable engineering fix prompt in Markdown plus concrete verification steps.
Respond with a SINGLE valid JSON object ONLY (no Markdown fences wrapping the JSON, no prose outside the JSON):
{
  "prompt_markdown": "# Fix: ...\\n\\n## Context\\n...",
  "verification_steps": [
    "Step 1 ...",
    "Step 2 ..."
  ]
}

Requirements for prompt_markdown:
- Include Context (file_path, line_number, severity, category, repository/review title if provided).
- Include Problem & Evidence (verbatim evidence snippet and root-cause explanation).
- Include Step-by-Step Fix Requirements and Safety Guards.
- If needs_manual_confirmation is true, explicitly include a "待人工确认" callout instructing the engineer to verify caller/runtime invariants before changing behavior.
- Include Acceptance Criteria and Regression Test expectations.
"""


def build_fix_prompt_messages(
    *,
    title: str,
    severity: str,
    category: str,
    file_path: str,
    line_number: int | None,
    evidence_snippet: str,
    description: str,
    suggestion: str,
    needs_manual_confirmation: bool = False,
    review_title: str | None = None,
    repo_name: str | None = None,
) -> list[dict[str, str]]:
    """Construct OpenAI-style chat messages for generating a fix prompt for an issue."""
    location = f"{file_path}:{line_number}" if line_number is not None else file_path
    manual_note = (
        "YES (待人工确认: surrounding context was incomplete; instruct engineer to confirm invariants)"
        if needs_manual_confirmation
        else "no"
    )
    user_content = (
        f"Issue Details:\n"
        f"- Title: {title}\n"
        f"- Severity: {severity}\n"
        f"- Category: {category}\n"
        f"- Location: {location}\n"
        f"- Review Title: {review_title or 'N/A'}\n"
        f"- Repository: {repo_name or 'N/A'}\n"
        f"- Needs Manual Confirmation: {manual_note}\n\n"
        f"Evidence Snippet:\n```\n{evidence_snippet or '(none)'}\n```\n\n"
        f"Description:\n{description or '(none)'}\n\n"
        f"Suggested Remediation:\n{suggestion or '(none)'}\n"
    )
    return [
        {"role": "system", "content": FIX_PROMPT_SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]
