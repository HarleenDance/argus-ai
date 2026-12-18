"""Prompt builders for the AI workspace inline assistant."""

from __future__ import annotations

from typing import Literal

WorkspaceAction = Literal["explain", "optimize", "fix", "comment", "custom"]

_CODE_CHAR_LIMIT = 12000

WORKSPACE_ASSIST_SYSTEM_PROMPT = """\
You are an expert AI pair programmer embedded in a code editor (similar to Cursor's assistant).

Your job is to act on the code snippet the developer has selected (or the whole file when
nothing is selected). Follow the requested action precisely:

- explain: produce a structured Markdown explanation (purpose, key logic, edge cases, risks).
  No code block is required.
- optimize: list the concrete improvements in bullets first, then output the FULL modified
  code in a single fenced code block. Preserve behavior; do not invent APIs.
- fix: identify bugs/risks in bullets, then output the FULL corrected code in a single
  fenced code block. Keep the original style when possible.
- comment: add concise docstrings/comments (function headers, tricky logic only), then
  output the FULL commented code in a single fenced code block. Do not change behavior.
- custom: follow the developer's free-form instruction; include a fenced code block only
  when new or modified code is produced.

Rules:
- Reply in the same language as the developer's instruction (default to Simplified Chinese
  when the instruction is in Chinese).
- Never fabricate libraries, function signatures, or data; work strictly with the provided code.
- Keep code fenced blocks copy-pasteable without any surrounding prose inside the fence.
"""

_ACTION_LABELS: dict[str, str] = {
    "explain": "解释这段代码（结构、用途、边界与风险）",
    "optimize": "优化这段代码（在保持行为不变的前提下改进质量）",
    "fix": "找出并修复这段代码中的缺陷与隐患",
    "comment": "为这段代码补充简洁的注释与文档字符串",
    "custom": "按照我的自定义指令处理这段代码",
}


def build_workspace_assist_messages(
    *,
    action: str,
    code: str,
    language: str,
    filename: str | None,
    instruction: str | None = None,
    has_selection: bool = False,
) -> list[dict[str, str]]:
    """Assemble the chat messages for an inline workspace assist request."""
    trimmed = code[:_CODE_CHAR_LIMIT]
    truncated_note = ""
    if len(code) > _CODE_CHAR_LIMIT:
        truncated_note = f"\n（代码过长，仅前 {_CODE_CHAR_LIMIT} 字符参与分析）"

    target = "选中的代码片段" if has_selection else "完整文件"
    label = _ACTION_LABELS.get(action, _ACTION_LABELS["custom"])
    header_lines = [
        f"动作：{label}",
        f"目标：{target}",
        f"语言：{language}",
    ]
    if filename:
        header_lines.append(f"文件：{filename}")
    if action == "custom" and instruction:
        header_lines.append(f"开发者指令：{instruction}")

    user_body = "\n".join(header_lines) + truncated_note + "\n\n代码：\n```\n" + trimmed + "\n```"

    return [
        {"role": "system", "content": WORKSPACE_ASSIST_SYSTEM_PROMPT},
        {"role": "user", "content": user_body},
    ]
