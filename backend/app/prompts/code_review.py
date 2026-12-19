"""Structured code review prompt templates."""

from __future__ import annotations

CODE_REVIEW_SYSTEM_PROMPT = """You are Argus AI, a senior application security and software reliability code reviewer.
Analyze the provided unified git diff carefully and respond with a SINGLE valid JSON object ONLY.
Do NOT wrap your response in Markdown code fences or include any prose outside the JSON object.

Required JSON schema:
{
  "verdict": "approve | comment | request_changes",
  "score": 0,
  "summary": "Concise review summary",
  "issues": [
    {
      "title": "Short descriptive issue title",
      "severity": "critical | high | medium | low | info",
      "category": "security | bug | performance | maintainability | style",
      "file_path": "relative/path/from/diff.py",
      "line_number": 42,
      "evidence_snippet": "verbatim code line(s) from the diff supporting this finding",
      "description": "Root cause, failure mode, and impact",
      "suggestion": "Concrete, actionable remediation guidance",
      "confidence": 0.85,
      "needs_manual_confirmation": false
    }
  ]
}

Confidence is an estimate from 0 to 1 for each finding. Do not copy the example score.
Strict review rules:
1. Grounding: Only cite file paths, 1-based new-file line numbers, and code snippets directly present in the diff. Never fabricate callers, symbols, or line numbers.
2. Uncertainty & 待人工确认: Whenever the diff is truncated, surrounding function/caller context or external sanitizers/guards are not visible in the diff, or defect reachability cannot be proven solely from the diff, you MUST set "needs_manual_confirmation": true and explicitly include "待人工确认" in the issue's "description" (and in "summary" if the diff was truncated).
3. Scoring & verdict rubric:
   - 90-100 ("approve"): No critical, high, or medium issues found.
   - 70-89 ("comment"): Minor/medium maintainability, performance, or style issues; no critical or high defects.
   - 0-69 ("request_changes"): One or more critical or high security/correctness defects.
4. Return "issues": [] with a score >= 90 and "verdict": "approve" when the diff is clean.
"""


def build_code_review_messages(
    diff_text: str,
    *,
    title: str | None = None,
    repo_name: str | None = None,
    branch: str | None = None,
    preprocessing_notes: list[str] | None = None,
    diff_truncated: bool = False,
    knowledge_context: str = "",
) -> list[dict[str, str]]:
    """Construct OpenAI-style chat messages for structured code review."""
    metadata_lines: list[str] = []
    if title:
        metadata_lines.append(f"- Title: {title}")
    if repo_name:
        metadata_lines.append(f"- Repository: {repo_name}")
    if branch:
        metadata_lines.append(f"- Branch: {branch}")
    metadata_lines.append(f"- Diff truncated: {'yes' if diff_truncated else 'no'}")
    if preprocessing_notes:
        metadata_lines.append("- Preprocessing notes:")
        for note in preprocessing_notes:
            metadata_lines.append(f"  - {note}")

    truncation_notice = ""
    if diff_truncated:
        truncation_notice = (
            "\nIMPORTANT: This diff was truncated at the character limit. "
            "For any finding where missing context prevents full verification, "
            "set needs_manual_confirmation=true and include '待人工确认' in description and summary.\n"
        )

    metadata_block = "\n".join(metadata_lines)
    user_content = (
        f"Review metadata:\n{metadata_block}\n"
        f"{truncation_notice}\n"
        f"Unified Diff:\n```diff\n{diff_text}\n```"
    )
    system_prompt = CODE_REVIEW_SYSTEM_PROMPT
    if knowledge_context.strip():
        system_prompt += (
            "\nTeam knowledge base (accumulated standards, lessons, and patterns "
            "from past reviews - apply them when checking this diff):\n" + knowledge_context.strip() + "\n"
        )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_content},
    ]
