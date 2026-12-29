"""Built-in same-origin Local Agent endpoints for embedded Terminal & Git panel.

Active ONLY in local development / test / desktop single-machine environments
(fail-closed in production) and strictly authenticated via JWT.
Eliminates the need for users to manually run ``python tools/local_agent.py``
when Argus AI runs locally or inside the standalone desktop installer.
"""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from app.api.deps import ViewScope, resolve_view_scope
from app.core.config import settings

router = APIRouter(prefix="/local-agent", tags=["local-agent"])

COMMAND_TIMEOUT_SECONDS = 120
MAX_OUTPUT_CHARS = 100_000
_LOCAL_ENVIRONMENTS = {"development", "test", "desktop"}
_SENSITIVE_SEGMENTS = {".ssh", ".gnupg", ".aws", ".kube"}

_HARD_DANGEROUS_PATTERNS = [
    re.compile(r"\brm\s+-[a-z]*r[a-z]*f\s+/(?:\s|$)", re.IGNORECASE),
    re.compile(r"\brm\s+-[a-z]*f[a-z]*r\s+/(?:\s|$)", re.IGNORECASE),
    re.compile(r"\bformat\s+[a-z]:", re.IGNORECASE),
    re.compile(r"\bmkfs\.", re.IGNORECASE),
    re.compile(r"\bdd\s+if=", re.IGNORECASE),
    re.compile(r"\b(shutdown|reboot|poweroff|halt)\b", re.IGNORECASE),
    re.compile(r":\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:"),
    re.compile(r"\bcurl\b[^|]*\|\s*(sh|bash|powershell|pwsh)\b", re.IGNORECASE),
    re.compile(r"\biwr\b[^|]*\|\s*iex\b", re.IGNORECASE),
]

_SIMPLE_GIT_ACTIONS: dict[str, list[str]] = {
    "status": ["git", "status", "--porcelain=v1", "-b"],
    "diff": ["git", "diff", "HEAD"],
    "diff_unstaged": ["git", "diff"],
    "log": ["git", "log", "--oneline", "-n", "15"],
    "stage": ["git", "add", "-A"],
    "branch": ["git", "branch", "--format=%(refname:short)"],
    "pull": ["git", "pull", "--ff-only"],
    "pull_merge": ["git", "pull", "--no-rebase"],
    "merge_abort": ["git", "merge", "--abort"],
    "merge_continue": ["git", "commit", "--no-edit"],
    "push": ["git", "push"],
}

GitActionLiteral = Literal[
    "status",
    "diff",
    "diff_unstaged",
    "diff_file",
    "show_head",
    "log",
    "stage",
    "stage_file",
    "unstage_file",
    "discard_file",
    "commit",
    "branch",
    "checkout",
    "merge",
    "merge_abort",
    "merge_continue",
    "pull",
    "pull_merge",
    "push",
]


class LocalExecRequest(BaseModel):
    command: str = Field(..., min_length=1, max_length=8000)
    cwd: str = Field(..., min_length=1, max_length=1024)


class LocalGitRequest(BaseModel):
    action: GitActionLiteral
    cwd: str = Field(..., min_length=1, max_length=1024)
    message: str | None = Field(default=None, max_length=2000)
    branch: str | None = Field(default=None, max_length=255)
    filePath: str | None = Field(default=None, max_length=1024)


class LocalExecResponse(BaseModel):
    ok: bool
    stdout: str
    stderr: str
    returncode: int


class LocalAgentPingResponse(BaseModel):
    ok: bool
    mode: str
    version: str
    python: str
    platform: str


def _is_local_enabled() -> bool:
    return settings.ENVIRONMENT.strip().lower() in _LOCAL_ENVIRONMENTS


def _require_local_enabled() -> None:
    if not _is_local_enabled():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="内置本地终端仅在本地开发或桌面单机模式启用（生产环境已强制关闭）",
        )


def _is_sensitive_dir(target: Path) -> bool:
    norm = str(target).lower()
    if os.name == "nt":
        win_dir = str(Path(os.environ.get("WINDIR", r"C:\Windows")).resolve()).lower()
        if norm == win_dir or norm.startswith(win_dir + "\\"):
            return True
        if re.fullmatch(r"[a-z]:\\?", norm):
            return True
    else:
        if norm in {"/", "/etc", "/usr", "/system"} or any(
            norm.startswith(prefix) for prefix in ("/etc/", "/usr/", "/system/")
        ):
            return True
    parts_lower = {p.lower() for p in target.parts}
    return bool(parts_lower & _SENSITIVE_SEGMENTS)


def _validate_cwd(raw_cwd: str) -> Path:
    if "\0" in raw_cwd:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="无效的工作目录路径")
    candidate = Path(raw_cwd.strip())
    if not candidate.is_absolute():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="工作目录必须是本机绝对路径")
    try:
        resolved = candidate.resolve()
    except OSError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"无法解析目录：{exc}") from exc
    if not resolved.exists() or not resolved.is_dir():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"目录不存在：{raw_cwd}")
    if _is_sensitive_dir(resolved):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="禁止在系统敏感目录执行终端/Git 命令")
    return resolved


def _validate_rel_filepath(raw_path: str | None) -> str:
    if not raw_path or not raw_path.strip() or "\0" in raw_path:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="缺少有效文件路径")
    cleaned = raw_path.strip().replace("\\", "/")
    if cleaned.startswith("/") or re.match(r"^[a-zA-Z]:", cleaned):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="文件路径必须为项目相对路径")
    parts = [p for p in cleaned.split("/") if p]
    if not parts or any(p in {".", ".."} for p in parts):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="文件路径包含非法目录穿越")
    return "/".join(parts)


def _is_destructive_command(command: str) -> bool:
    trimmed = command.strip()
    return any(pattern.search(trimmed) for pattern in _HARD_DANGEROUS_PATTERNS)


def _subprocess_env() -> dict[str, str]:
    env = os.environ.copy()
    user_path = env.pop("ARGUS_USER_PATH", "").strip()
    if user_path:
        current_path = env.get("PATH", "")
        env["PATH"] = f"{user_path}{os.pathsep}{current_path}" if current_path else user_path
    env.setdefault("PYTHONUTF8", "1")
    env.setdefault("PYTHONIOENCODING", "utf-8")
    return env


def _run_subprocess(
    cmd: str | list[str],
    cwd: Path,
    *,
    shell: bool,
) -> LocalExecResponse:
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(cwd),
            env=_subprocess_env(),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=COMMAND_TIMEOUT_SECONDS,
            shell=shell,
            creationflags=creationflags,
        )
        return LocalExecResponse(
            ok=proc.returncode == 0,
            stdout=(proc.stdout or "")[-MAX_OUTPUT_CHARS:],
            stderr=(proc.stderr or "")[-MAX_OUTPUT_CHARS:],
            returncode=proc.returncode,
        )
    except subprocess.TimeoutExpired:
        return LocalExecResponse(
            ok=False,
            stdout="",
            stderr=f"命令执行超时（超过 {COMMAND_TIMEOUT_SECONDS} 秒）",
            returncode=-1,
        )
    except FileNotFoundError:
        return LocalExecResponse(
            ok=False,
            stdout="",
            stderr="未找到可执行程序（请确认 git / python / node 已加入系统 PATH）",
            returncode=127,
        )
    except OSError as exc:
        return LocalExecResponse(ok=False, stdout="", stderr=str(exc), returncode=-1)


@router.get("/ping", response_model=LocalAgentPingResponse)
async def ping_local_agent(
    _scope: ViewScope = Depends(resolve_view_scope),
) -> LocalAgentPingResponse:
    """Detect whether the built-in same-origin local agent is enabled."""
    enabled = _is_local_enabled()
    return LocalAgentPingResponse(
        ok=enabled,
        mode="backend-local" if enabled else "disabled",
        version=settings.APP_VERSION,
        python=sys.version.split()[0],
        platform=platform.system().lower(),
    )


@router.post("/exec", response_model=LocalExecResponse)
async def exec_local_command(
    payload: LocalExecRequest,
    _scope: ViewScope = Depends(resolve_view_scope),
) -> LocalExecResponse:
    """Execute a shell command inside a validated local project directory."""
    _require_local_enabled()
    cwd = _validate_cwd(payload.cwd)
    cmd = payload.command.strip()
    if "\0" in cmd:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="命令包含非法字符")
    if _is_destructive_command(cmd):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="沙盒安全拦截：禁止执行高危系统破坏命令",
        )
    return await asyncio.to_thread(_run_subprocess, cmd, cwd, shell=True)


@router.post("/git", response_model=LocalExecResponse)
async def run_local_git(
    payload: LocalGitRequest,
    _scope: ViewScope = Depends(resolve_view_scope),
) -> LocalExecResponse:
    """Execute a structured Git action inside a validated local project directory."""
    _require_local_enabled()
    cwd = _validate_cwd(payload.cwd)
    action = payload.action

    if action == "commit":
        message = (payload.message or "").strip()
        if not message:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="提交说明不能为空")
        await asyncio.to_thread(_run_subprocess, ["git", "add", "-A"], cwd, shell=False)
        return await asyncio.to_thread(_run_subprocess, ["git", "commit", "-m", message], cwd, shell=False)

    if action == "checkout":
        branch = (payload.branch or "").strip()
        if not branch or branch.startswith("-") or not re.fullmatch(r"[A-Za-z0-9._\-/]+", branch):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="分支名称不合法")
        return await asyncio.to_thread(_run_subprocess, ["git", "checkout", branch], cwd, shell=False)

    if action == "merge":
        branch = (payload.branch or "").strip()
        if not branch or branch.startswith("-") or not re.fullmatch(r"[A-Za-z0-9._\-/]+", branch):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="待合并的分支名称不合法")
        return await asyncio.to_thread(_run_subprocess, ["git", "merge", "--no-ff", branch], cwd, shell=False)

    if action == "diff_file":
        rel = _validate_rel_filepath(payload.filePath)
        return await asyncio.to_thread(_run_subprocess, ["git", "diff", "HEAD", "--", rel], cwd, shell=False)

    if action == "show_head":
        rel = _validate_rel_filepath(payload.filePath)
        return await asyncio.to_thread(_run_subprocess, ["git", "show", f"HEAD:{rel}"], cwd, shell=False)

    if action == "stage_file":
        rel = _validate_rel_filepath(payload.filePath)
        return await asyncio.to_thread(_run_subprocess, ["git", "add", "--", rel], cwd, shell=False)

    if action == "unstage_file":
        rel = _validate_rel_filepath(payload.filePath)
        return await asyncio.to_thread(_run_subprocess, ["git", "reset", "HEAD", "--", rel], cwd, shell=False)

    if action == "discard_file":
        rel = _validate_rel_filepath(payload.filePath)
        return await asyncio.to_thread(_run_subprocess, ["git", "checkout", "--", rel], cwd, shell=False)

    argv = _SIMPLE_GIT_ACTIONS.get(action)
    if argv is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"不支持的 Git 操作：{action}")
    return await asyncio.to_thread(_run_subprocess, argv, cwd, shell=False)
