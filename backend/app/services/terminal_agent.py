"""Smart terminal AI agent: plan generation, command explanation, completions.

All entry points degrade to deterministic local logic when the LLM is
unavailable, mirroring the platform-wide fallback contract.
"""

from __future__ import annotations

import json
from typing import Any

from app.llm.client import LLMTextResult, llm
from app.prompts.terminal_agent import (
    build_explain_messages,
    build_plan_messages,
    build_suggest_messages,
    plan_json_to_steps,
)

_OPERATION = "terminal_agent"

# Keyword -> diagnostic command recipes used by the deterministic plan fallback.
_FALLBACK_RECIPES: list[tuple[tuple[str, ...], list[tuple[str, str]]]] = [
    (("磁盘", "disk", "空间", "storage"), [("df -h", "查看磁盘分区使用率"), ("du -sh /var/* 2>/dev/null | sort -h | tail -n 10", "找出 /var 下最大的目录")]),
    (("内存", "memory", "ram"), [("free -h", "查看内存与交换分区占用"), ("ps aux --sort=-%mem | head -n 6", "列出内存占用最高的进程")]),
    (("cpu", "负载", "load", "性能", "性能瓶颈"), [("uptime", "查看系统负载"), ("ps aux --sort=-%cpu | head -n 6", "列出 CPU 占用最高的进程")]),
    (("进程", "process", "port", "端口", "服务"), [("ss -tlnp 2>/dev/null || netstat -tlnp", "查看监听端口与对应进程"), ("ps aux | head -n 15", "查看主要进程")]),
    (("docker", "容器", "container"), [("docker ps -a", "查看全部容器状态"), ("docker stats --no-stream", "查看容器资源占用")]),
    (("网络", "network", "连接"), [("ip -brief addr 2>/dev/null || ifconfig", "查看网卡与地址"), ("ping -c 3 223.5.5.5", "测试外网连通性")]),
    (("日志", "log", "error", "报错"), [("tail -n 100 /var/log/syslog 2>/dev/null || journalctl -n 100 --no-pager", "查看最近系统日志"), ("dmesg | tail -n 30", "查看内核最近消息")]),
    (("安全", "用户", "user", "ssh", "登录"), [("who", "查看当前登录用户"), ("last -n 10", "查看最近登录记录")]),
]

_BASE_FALLBACK_PLAN: list[tuple[str, str]] = [
    ("hostname && uname -srm", "确认主机名与系统内核"),
    ("uptime", "查看运行时长与负载"),
    ("df -h", "查看磁盘使用概况"),
    ("free -h", "查看内存使用概况"),
]

# Common commands used by the deterministic completion fallback.
_COMMON_COMMANDS: list[str] = [
    "ls -la", "df -h", "free -h", "uptime", "top -bn1 | head -n 20",
    "ps aux", "ss -tlnp", "docker ps", "docker ps -a", "docker stats --no-stream",
    "systemctl status ", "systemctl list-units --failed", "journalctl -n 100 --no-pager",
    "tail -n 100 /var/log/syslog", "dmesg | tail -n 30", "who", "last -n 10",
    "ip -brief addr", "ping -c 3 223.5.5.5", "curl -I https://www.baidu.com",
    "cat /etc/os-release", "env | sort", "crontab -l", "find / -maxdepth 3 -name '*.log' 2>/dev/null",
    "git status", "du -sh ", "netstat -tlnp", "w", "vmstat 1 3", "iostat -x 1 2",
]

_EXPLAIN_DICTIONARY: list[tuple[str, str]] = [
    ("ls", "列出目录内容；-l 详细格式，-a 包含隐藏文件。只读命令，安全。"),
    ("cd", "切换当前工作目录，不产生副作用。"),
    ("df", "查看文件系统磁盘空间使用情况；-h 以人类可读单位显示。只读命令。"),
    ("free", "查看内存与交换分区使用情况；-h 以人类可读单位显示。只读命令。"),
    ("ps", "查看进程快照；aux 显示全部进程。只读命令。"),
    ("top", "动态查看进程资源占用；-bn1 以批处理模式输出一轮。只读命令。"),
    ("uptime", "查看系统运行时长与平均负载。只读命令。"),
    ("ss", "查看套接字统计；-t TCP，-l 监听，-n 数字端口，-p 进程。只读命令。"),
    ("docker ps", "列出容器；-a 包含已停止的容器。只读命令。"),
    ("systemctl status", "查看 systemd 服务运行状态。只读命令。"),
    ("systemctl restart", "重启指定服务，会造成短暂服务中断。"),
    ("kill", "向进程发送信号；默认 TERM 请求退出，-9 强制杀死（数据可能丢失）。"),
    ("rm", "删除文件；-r 递归目录，-f 跳过确认。组合使用有数据丢失风险。"),
    ("journalctl", "查看 systemd 日志；-n 指定行数，--no-pager 禁用分页。只读命令。"),
    ("tail", "查看文件末尾若干行；-n 指定行数，-f 持续跟踪（交互式）。"),
    ("grep", "按模式过滤文本行。只读命令。"),
    ("chmod", "修改文件权限；777 表示全部放开，对系统目录使用有安全风险。"),
    ("curl", "发起 HTTP 请求；-I 只取响应头。若与管道 shell 组合会直接执行远程脚本。"),
    ("find", "按条件查找文件。只读命令。"),
    ("du", "统计目录磁盘占用；-s 汇总，-h 人类可读。只读命令。"),
    ("ping", "测试网络连通性；-c 指定包数。"),
    ("git reset --hard", "丢弃工作区与暂存区修改，未提交内容不可恢复。"),
    ("shutdown", "关闭或重启机器，影响所有在线用户。"),
]


def _deterministic_plan(goal: str) -> list[dict[str, str]]:
    """Pick a diagnostic recipe by keyword, falling back to a base checkup."""
    text = goal.lower()
    chosen: list[tuple[str, str]] = []
    for keywords, recipe in _FALLBACK_RECIPES:
        if any(kw in text for kw in keywords):
            chosen.extend(recipe)
    if not chosen:
        chosen = _BASE_FALLBACK_PLAN
    return [{"command": c, "explanation": e} for c, e in chosen[:6]]


def _deterministic_explain(command: str) -> str:
    """Explain a command via the built-in dictionary / heuristics."""
    text = (command or "").strip()
    if not text:
        return "空命令。"
    for keyword, explanation in _EXPLAIN_DICTIONARY:
        if text.startswith(keyword):
            risk_note = ""
            if any(w in text for w in ("-rf", "--force", "777", "-9", "| sh", "|sh")):
                risk_note = "注意：该命令包含高风险参数，执行前请确认影响范围。"
            return f"{explanation}{risk_note}"
    first_token = text.split()[0]
    params = [t for t in text.split()[1:] if t.startswith("-")]
    parts = [f"`{first_token}` 不是内置词典命令。"]
    if params:
        parts.append(f"携带参数：{'、'.join(params[:5])}，建议先查看 man {first_token} 手册。")
    return "".join(parts)


def _deterministic_suggest(prefix: str, history: list[str]) -> list[str]:
    """Complete a prefix from common commands and the user's own history."""
    text = (prefix or "").strip()
    if not text:
        return []
    scored: list[str] = []
    # history first (recency-weighted), then common dictionary
    seen: set[str] = set()
    for item in reversed(history[-20:]):
        candidate = item.strip()
        if candidate.startswith(text) and candidate not in seen:
            seen.add(candidate)
            scored.append(candidate)
    for candidate in _COMMON_COMMANDS:
        if candidate.startswith(text) and candidate not in seen:
            seen.add(candidate)
            scored.append(candidate)
    return scored[:5]


async def generate_plan(
    goal: str,
    host_context: str,
    *,
    db: Any = None,
    user_id: Any = None,
    skill_context: str | None = None,
) -> dict[str, Any]:
    """Generate a command plan; always returns usable steps (LLM or fallback)."""
    messages = build_plan_messages(goal, host_context, skill_context)
    result: LLMTextResult = await llm.chat_text(
        messages=messages,
        fallback_fn=lambda: json.dumps(
            {"steps": _deterministic_plan(goal)}, ensure_ascii=False
        ),
        operation=_OPERATION,
        db=db,
        user_id=user_id,
        temperature=0.2,
    )
    try:
        steps = plan_json_to_steps(result.content)
    except (ValueError, json.JSONDecodeError):
        steps = _deterministic_plan(goal)
        return {"steps": steps, "model": "deterministic-fallback", "is_fallback": True}
    return {"steps": steps, "model": result.model, "is_fallback": result.is_fallback}


async def explain_command(command: str) -> dict[str, Any]:
    """Explain a command in Chinese; deterministic dictionary fallback."""
    messages = build_explain_messages(command)
    result: LLMTextResult = await llm.chat_text(
        messages=messages,
        fallback_fn=lambda: _deterministic_explain(command),
        operation=_OPERATION,
    )
    return {"explanation": result.content.strip(), "model": result.model, "is_fallback": result.is_fallback}


async def suggest_completions(prefix: str, history: list[str]) -> dict[str, Any]:
    """Suggest completions for a partially typed command line."""
    messages = build_suggest_messages(prefix, history)
    result: LLMTextResult = await llm.chat_text(
        messages=messages,
        fallback_fn=lambda: json.dumps(
            {"suggestions": _deterministic_suggest(prefix, history)}, ensure_ascii=False
        ),
        operation=_OPERATION,
        temperature=0.2,
    )
    suggestions = _deterministic_suggest(prefix, history)
    try:
        parsed = json.loads(result.content)
        if isinstance(parsed, dict) and isinstance(parsed.get("suggestions"), list):
            raw_items = [str(s) for s in parsed["suggestions"] if isinstance(s, str) and s.strip()]
            suggestions = [s for s in raw_items if s.startswith((prefix or "").strip())][:5]
            if not suggestions and raw_items:
                suggestions = raw_items[:5]
    except (json.JSONDecodeError, ValueError):
        pass
    return {"suggestions": suggestions, "model": result.model, "is_fallback": result.is_fallback}
