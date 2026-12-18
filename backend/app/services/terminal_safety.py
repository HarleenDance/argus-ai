"""Command safety classification for the smart terminal.

Every command executed through the AI agent / REST channel is classified into
three risk levels before execution:

- safe      -> execute immediately
- confirm   -> require an explicit user confirmation step
- dangerous -> refuse unless the caller passes acknowledge_danger=true

Manual keystrokes typed inside the interactive PTY are NOT blocked (they go
straight to the remote shell) but are still classified and recorded in the
audit log.
"""

from __future__ import annotations

import re

RiskLevel = str  # "safe" | "confirm" | "dangerous"

# Patterns that can destroy a machine or data. These are refused by default.
_DANGEROUS_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\b.*\s+/\s*$"), "递归删除根目录"),
    (re.compile(r"\brm\s+-[a-zA-Z]*r[a-zA-Z]*f.*\s+/\s+"), "递归删除根目录下的路径"),
    (re.compile(r"\bmkfs(\.\w+)?\b"), "格式化磁盘"),
    (re.compile(r"\bdd\b.*\bof=/dev/(sd|nvme|hd|vd)"), "向物理磁盘裸写数据"),
    (re.compile(r">\s*/dev/(sd|nvme|hd|vd)"), "覆写物理磁盘"),
    (re.compile(r"\b(shutdown|reboot|halt|poweroff|init\s+0)\b"), "关机/重启服务器"),
    (re.compile(r":\(\)\s*\{.*\};\s*:"), "fork 炸弹"),
    (re.compile(r"\bmv\s+/\s+/dev/null"), "把根目录移入黑洞设备"),
    (re.compile(r"\bchmod\s+-R\s+777\s+/\s*$"), "对根目录全量放开权限"),
    (re.compile(r"\btruncate\s+table\b", re.I), "清空数据库表"),
    (re.compile(r"\bdrop\s+(database|schema|table)\b", re.I), "删除数据库对象"),
    (re.compile(r"\b(shred|wipefs)\b.*\s/dev/"), "销毁磁盘数据"),
]

# Patterns that are impactful but legitimate: require confirmation.
_CONFIRM_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\brm\s+(-[a-zA-Z]*r|-[a-zA-Z]*r[a-zA-Z]*f)\b"), "递归删除文件"),
    (re.compile(r"\b(systemctl|service)\s+(restart|stop|disable)\b"), "重启/停止系统服务"),
    (re.compile(r"\b(kill|killall|pkill)\b"), "终止进程"),
    (re.compile(r"\bdocker\s+(rm|rmi|system\s+prune|stop)\b"), "删除容器/镜像或清理 Docker"),
    (re.compile(r"\bgit\s+(reset\s+--hard|clean\s+-fd|push\s+--force)\b"), "丢弃 Git 历史或工作区"),
    (re.compile(r"\b(curl|wget)\b.*\|\s*(ba)?sh\b"), "下载脚本直接执行"),
    (re.compile(r"\bapt(-get)?\s+(remove|purge)\b|\byum\s+remove\b|\bdnf\s+remove\b"), "卸载软件包"),
    (re.compile(r"\bcrons?tab\s+-r\b"), "删除 crontab"),
    (re.compile(r"\buserdel\b|\bgroupdel\b"), "删除用户/用户组"),
    (re.compile(r"\biptables\s+-F\b|\bfirewall-cmd\s+--.*--permanent\b"), "清空/永久修改防火墙规则"),
    (re.compile(r"\bsed\s+.*-i\b.*\s/etc/"), "直接改写系统配置文件"),
    (re.compile(r"\bcp\s+.*\s/etc/\b|\bmv\s+.*\s/etc/\b"), "覆盖系统配置目录文件"),
    (re.compile(r">\s*/etc/"), "覆写系统配置文件"),
]


def classify_command(command: str) -> dict[str, object]:
    """Classify a shell command line; returns risk level + matched reason."""
    text = (command or "").strip()
    if not text:
        return {"risk_level": "safe", "reason": ""}

    for pattern, reason in _DANGEROUS_PATTERNS:
        if pattern.search(text):
            return {"risk_level": "dangerous", "reason": reason}

    for pattern, reason in _CONFIRM_PATTERNS:
        if pattern.search(text):
            return {"risk_level": "confirm", "reason": reason}

    return {"risk_level": "safe", "reason": ""}
