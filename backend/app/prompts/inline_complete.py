"""v0.26.0 Cursor-style Tab inline completion prompt."""

from __future__ import annotations

# 光标前最多送 6000 字符、光标后 2000 字符，控制延迟与 Token 成本
_PREFIX_LIMIT = 6000
_SUFFIX_LIMIT = 2000

INLINE_COMPLETE_SYSTEM_PROMPT = """你是一个代码行内补全引擎（类似 Cursor / Copilot 的 Tab 补全）。

规则：
1. 只输出应当插入到「光标位置」的补全文本，不要重复光标前已有的代码。
2. 禁止任何解释、注释性说明或 Markdown 代码围栏（```）。
3. 补全保持与现有代码相同的缩进与风格，通常 1~10 行，能在语句中途自然续写。
4. 若无法给出有意义的补全，输出空字符串。"""


def build_inline_complete_messages(
    *,
    language: str,
    filename: str,
    path: str,
    prefix: str,
    suffix: str,
    project_rules: str = "",
) -> list[dict]:
    """Build the chat messages for ghost-text completion at the cursor."""
    clipped_prefix = prefix[-_PREFIX_LIMIT:]
    clipped_suffix = suffix[:_SUFFIX_LIMIT]
    location = path or filename or "(未命名文件)"
    system_prompt = INLINE_COMPLETE_SYSTEM_PROMPT
    if project_rules.strip():
        # v0.26.0 AGENTS.md 项目规则：约束补全风格（命名/语言/框架等约定）
        system_prompt += (
            "\n项目规则（AGENTS.md，补全必须遵守）:\n" + project_rules.strip()[:600] + "\n"
        )
    user_prompt = (
        f"语言: {language}\n"
        f"文件: {location}\n\n"
        "<光标前的代码>\n"
        f"{clipped_prefix}\n"
        "</光标前的代码>\n"
        "<光标位置/>\n"
        "<光标后的代码>\n"
        f"{clipped_suffix}\n"
        "</光标后的代码>\n\n"
        "请直接输出插入光标处的补全文本。"
    )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]
