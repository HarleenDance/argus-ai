"""Composer multi-file edit prompt (v0.26.0, Cursor parity).

The model is asked to propose COMPLETE contents for several files in one
shot; nothing is persisted — the user accepts / rejects each file card and
the frontend writes accepted files through the regular workspace save API.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

COMPOSER_SYSTEM_PROMPT = """\
你是一个多文件编辑 Composer（Cursor Composer 风格）。用户给出一条自然语言编辑指令，
你要一次性给出完成该指令所需的全部文件修改提案。

要求：
1. files 数组包含所有需要新建或修改的文件，每个文件给出完整新内容（禁止片段/diff）。
2. path 是项目内相对目录（根目录用空字符串），filename 是文件名（含扩展名）。
3. language 从 python / typescript / javascript / go / java / markdown / json / text 中选。
4. action: 已存在的文件用 "update"，新文件用 "create"。
5. 只输出真正需要变更的文件；无关文件一律不动。
6. 内容必须遵循项目规则（若提供）与文件原有风格。
7. 每个文件附一句话说明 reason（为什么改）。
"""

MAX_FILES_PER_PROPOSAL = 8


class ComposeFileSpec(BaseModel):
    """One proposed file edit (complete new content)."""

    path: str = Field(default="", max_length=512)
    filename: str = Field(..., min_length=1, max_length=255)
    language: str = Field(default="python", max_length=32)
    action: str = Field(default="create", max_length=16)
    content: str = Field(default="", max_length=200_000)
    reason: str = Field(default="", max_length=500)


class LLMComposeOutput(BaseModel):
    files: list[ComposeFileSpec] = Field(default_factory=list)


def build_compose_messages(
    *,
    instruction: str,
    project_tree: str = "",
    files_context: str = "",
    project_rules: str = "",
) -> list[dict[str, str]]:
    """System + user messages for the composer proposal call."""
    system_prompt = COMPOSER_SYSTEM_PROMPT
    if project_rules.strip():
        system_prompt += (
            "\n项目规则（AGENTS.md，所有产出文件必须遵守）:\n"
            + project_rules.strip()[:4000]
        )

    parts: list[str] = []
    parts.append(f"编辑指令：\n{instruction.strip()}")
    if project_tree.strip():
        parts.append(
            "当前工作区文件清单（path/filename — language）：\n"
            + project_tree.strip()[:6000]
        )
    if files_context.strip():
        parts.append(
            "指定上下文文件的当前内容：\n" + files_context.strip()[:12000]
        )
    parts.append(
        "请输出 JSON：{\"files\": [{\"path\", \"filename\", \"language\", "
        "\"action\", \"content\", \"reason\"}]}。"
    )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": "\n\n".join(parts)},
    ]
