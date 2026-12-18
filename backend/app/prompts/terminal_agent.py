"""Prompt builders for the smart terminal AI agent."""

from __future__ import annotations

import json

_PLAN_SYSTEM_PROMPT = """\
你是一名资深 Linux 运维工程师（SRE），负责把用户的自然语言目标转换为
可在服务器上执行的 shell 命令计划。

规则：
1. 只输出 JSON 对象，格式：{"steps": [{"command": "...", "explanation": "..."}]}
2. 每步一条命令，先做只读探测（如 df -h、free -m、systemctl status），再做变更操作
3. 危险操作（删除、重启服务、停进程）单独成步并给出充分理由
4. 命令必须是安全的 POSIX shell，禁止交互式命令（top/vim/less）
5. explanation 用简体中文，一句话说明这步做什么
6. 最多 8 步，宁少勿多
"""


def build_plan_messages(
    goal: str, host_context: str, skill_context: str | None = None
) -> list[dict[str, str]]:
    """Messages asking the LLM to draft a command plan for a goal."""
    user_content = (
        f"服务器环境：{host_context}\n用户目标：{goal}\n"
        "请输出命令计划 JSON。"
    )
    messages: list[dict[str, str]] = [
        {"role": "system", "content": _PLAN_SYSTEM_PROMPT},
    ]
    if skill_context and skill_context.strip():
        messages.append({"role": "system", "content": skill_context.strip()})
    messages.append({"role": "user", "content": user_content})
    return messages


def build_explain_messages(command: str) -> list[dict[str, str]]:
    """Messages asking the LLM to explain a shell command."""
    return [
        {
            "role": "system",
            "content": (
                "你是命令行专家。用简体中文解释给定的 shell 命令：作用、关键参数、"
                "潜在风险。3-5 句话以内，直接输出解释文本，不要 JSON。"
            ),
        },
        {"role": "user", "content": f"命令：{command}"},
    ]


def build_suggest_messages(prefix: str, history: list[str]) -> list[dict[str, str]]:
    """Messages asking the LLM for completion suggestions."""
    history_text = "\n".join(history[-15:]) if history else "（暂无历史）"
    return [
        {
            "role": "system",
            "content": (
                "你是 shell 补全助手。根据用户当前输入的前缀和最近历史命令，"
                '输出 JSON：{"suggestions": ["完整命令1", "完整命令2", "完整命令3"]}，'
                "按可能性排序，每条都以用户前缀开头。没有合适建议时返回空数组。"
            ),
        },
        {"role": "user", "content": f"当前输入：{prefix}\n最近历史：\n{history_text}"},
    ]


def plan_json_to_steps(raw: str) -> list[dict[str, str]]:
    """Parse LLM plan JSON defensively; raises ValueError on garbage."""
    text = raw.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    data = json.loads(text)
    if not isinstance(data, dict) or not isinstance(data.get("steps"), list):
        raise ValueError("plan JSON must contain a steps array")
    steps: list[dict[str, str]] = []
    for item in data["steps"]:
        if isinstance(item, dict) and isinstance(item.get("command"), str):
            steps.append(
                {
                    "command": item["command"].strip(),
                    "explanation": str(item.get("explanation", "")).strip(),
                }
            )
    if not steps:
        raise ValueError("plan must have at least one step")
    return steps
