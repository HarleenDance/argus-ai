"""Prompt-based tool-call protocol for the agent chat loop.

The workspace chat can run in "agent mode": the model is allowed to request a
tool invocation by emitting a single JSON object in its reply. The backend only
parses/validates the request and persists it; execution happens client-side
(browser has direct access to the local file system and the local agent), and
the result is fed back through ``POST /chat/sessions/{id}/tools/result`` until
the model answers without a tool call.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass

TOOL_READ_FILE = "read_file"
TOOL_WRITE_FILE = "write_file"
TOOL_RUN_COMMAND = "run_command"
TOOL_SANDBOX_RUN = "sandbox_run"

AGENT_TOOLS: dict[str, str] = {
    TOOL_READ_FILE: (
        '读取项目文件。args: {"path": "<项目内相对路径，如 src/app.py>"}。'
        "用于在回答前主动查看你还没看到的文件内容。"
    ),
    TOOL_WRITE_FILE: (
        '提出整文件修改建议。args: {"path": "<相对路径>", "content": "<完整新文件内容>"}。'
        "修改会先以 Diff 展示给用户，确认后才写入；路径必须已存在于项目结构或明确必要。"
    ),
    TOOL_RUN_COMMAND: (
        '执行一条 shell 命令并返回输出。args: {"command": "<命令，如 pytest -q>"}。'
        "本地项目模式在项目根目录执行；云端工作区模式通过用户配置的 SSH 主机远程执行"
        "（运维/构建/测试类命令，注意远程文件系统与工作区文件不共享）。"
        "适合运行测试、构建、部署检查并依据输出继续处理。"
    ),
    TOOL_SANDBOX_RUN: (
        "在服务端受限沙盒中运行一段 Python 代码并返回真实输出（stdin 关闭、"
        '5 秒超时、输出截断）。args: {"code": "<完整 Python 代码，禁交互输入>"}。'
        "适合现场验证算法/计算/数据处理，先用它跑出结果再下结论。"
    ),
}

# Hard server-side cap on tool round-trips after the last user message.
AGENT_TOOL_LOOP_LIMIT = 10

_FENCED_JSON_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)
_BARE_PREFIX = '{"tool"'


@dataclass
class ParsedToolCall:
    tool: str
    args: dict
    cleaned_text: str


def _validate_args(tool: str, args: dict) -> bool:
    path = args.get("path")
    if tool in (TOOL_READ_FILE, TOOL_WRITE_FILE):
        if not isinstance(path, str) or not path.strip() or len(path) > 512:
            return False
    if tool == TOOL_WRITE_FILE:
        content = args.get("content")
        if not isinstance(content, str):
            return False
    if tool == TOOL_RUN_COMMAND:
        command = args.get("command")
        if not isinstance(command, str) or not command.strip() or len(command) > 2000:
            return False
    if tool == TOOL_SANDBOX_RUN:
        code = args.get("code")
        if not isinstance(code, str) or not code.strip() or len(code) > 5000:
            return False
    return True


def _try_decode(text: str, start: int) -> dict | None:
    """Decode a JSON object starting at ``start`` (string/brace aware)."""
    try:
        obj, _ = json.JSONDecoder().raw_decode(text, start)
    except (json.JSONDecodeError, ValueError):
        return None
    return obj if isinstance(obj, dict) else None


def parse_tool_call(text: str) -> ParsedToolCall | None:
    """Extract the first valid tool-call JSON object from a model reply.

    Accepts fenced ```json blocks or bare ``{"tool": ...}`` objects. Returns
    None when the reply is a plain answer (no tool requested).
    """
    if not text:
        return None

    candidates: list[tuple[int, int, dict]] = []  # (start, end, obj)

    for match in _FENCED_JSON_RE.finditer(text):
        obj = _try_decode(match.group(1), 0)
        if obj is not None and "tool" in obj:
            candidates.append((match.start(), match.end(), obj))

    search_from = 0
    while True:
        idx = text.find(_BARE_PREFIX, search_from)
        if idx < 0:
            break
        obj = _try_decode(text, idx)
        if obj is not None and "tool" in obj:
            candidates.append((idx, idx + 1, obj))  # end patched below
        search_from = idx + 1

    for start, _, obj in candidates:
        tool = obj.get("tool")
        if tool not in AGENT_TOOLS:
            continue
        args = obj.get("args")
        if not isinstance(args, dict) or not _validate_args(tool, args):
            continue
        cleaned = text
        if start in (m.start() for m in _FENCED_JSON_RE.finditer(text)):
            # Remove the whole fenced block.
            for m in _FENCED_JSON_RE.finditer(text):
                if m.start() == start:
                    cleaned = text[: m.start()] + text[m.end() :]
                    break
        else:
            # Remove the bare object: re-locate its exact span.
            decoder = json.JSONDecoder()
            _, end = decoder.raw_decode(cleaned, start)
            cleaned = text[:start] + text[end:]
        cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
        return ParsedToolCall(tool=tool, args=args, cleaned_text=cleaned)

    return None


def build_agent_tool_prompt(tools: list[str]) -> str:
    """System-prompt fragment declaring the available tools and the protocol."""
    lines = [
        "Agent tool protocol (workspace agent mode):",
        "You may request a tool by replying with EXACTLY ONE JSON object and nothing else in that block:",
        '{"tool": "<name>", "args": {...}}',
        "Available tools:",
    ]
    for name in tools:
        desc = AGENT_TOOLS.get(name)
        if desc:
            lines.append(f"- {name}: {desc}")
    lines.extend(
        [
            "Rules:",
            "- Emit the tool JSON only when you actually need the tool result; otherwise answer normally in plain text WITHOUT any tool JSON.",
            "- Paths are relative to the project root. Never invent paths that are not in the project structure or conversation.",
            "- write_file content must be the COMPLETE new file content (not a fragment).",
            "- After receiving a tool result you may request another tool or give the final answer.",
            "- Reply in the user's language (default Simplified Chinese).",
        ]
    )
    return "\n".join(lines)
