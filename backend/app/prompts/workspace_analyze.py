"""Prompt builders for the workspace project-level analysis report (v0.20.0)."""

from __future__ import annotations

from dataclasses import dataclass

_PER_FILE_CHAR_LIMIT = 4000
_MAX_FILES = 60
_TOTAL_CHAR_BUDGET = 60_000


@dataclass
class AnalyzeFile:
    """One project file snapshot fed to the analysis prompt."""

    path: str
    language: str
    content: str


WORKSPACE_ANALYZE_SYSTEM_PROMPT = """\
You are a senior software architect analyzing an entire project workspace
(like WaLiCode's project-level analysis). You receive the project file list
with (possibly truncated) file contents. Produce a structured Markdown report
in Simplified Chinese with EXACTLY these sections:

## 技术栈与依赖
Detected languages/frameworks/libraries (from imports and code patterns) with evidence.

## 模块结构
Directory-level breakdown: what each module/folder is responsible for and how
files relate (entry points, utilities, data models, tests...).

## 业务逻辑概览
The domain the project implements and the main end-to-end flows, described in
prose with references to the key files involved.

## 模块依赖关系
A bullet list of dependency edges (e.g. `A -> B`, with the reason). Focus on
coupling risks and layering.

## 潜在风险与改进建议
Concrete risks (error handling, security, dead code, missing tests) and
actionable improvement suggestions.

Rules:
- Ground every claim in the provided files; never invent modules or flows.
- Use relative paths from the project root when referring to files.
- Keep the report concise and skimmable (no filler). No code blocks are needed.
"""


def build_workspace_analyze_messages(files: list[AnalyzeFile]) -> list[dict[str, str]]:
    """Assemble chat messages describing the whole project for analysis."""
    parts: list[str] = []
    total = 0
    for item in files[:_MAX_FILES]:
        trimmed = item.content[:_PER_FILE_CHAR_LIMIT]
        total += len(trimmed)
        note = "" if len(item.content) <= _PER_FILE_CHAR_LIMIT else "（内容过长已截断）"
        parts.append(f"### {item.path} [{item.language}]{note}\n```\n{trimmed}\n```")
        if total >= _TOTAL_CHAR_BUDGET:
            break
    skipped = max(len(files) - _MAX_FILES, 0)
    file_list = "\n".join(f"- {f.path} [{f.language}]" for f in files)
    tail = f"\n（另有 {skipped} 个文件未纳入分析）" if skipped > 0 else ""
    user_body = (
        f"项目文件清单（共 {len(files)} 个）：\n{file_list}\n\n"
        f"各文件内容：\n{chr(10).join(parts)}{tail}"
    )
    return [
        {"role": "system", "content": WORKSPACE_ANALYZE_SYSTEM_PROMPT},
        {"role": "user", "content": user_body},
    ]
