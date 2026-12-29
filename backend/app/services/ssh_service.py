"""SSH connection service (asyncssh) for the smart terminal module."""

from __future__ import annotations

import asyncio
import posixpath
import stat as stat_mod
import uuid
from dataclasses import dataclass, field
from typing import Any

import asyncssh

from app.core.crypto import decrypt_secret
from app.models.terminal import TerminalHost

_CONNECT_TIMEOUT = 12.0
_RUN_TIMEOUT = 60.0


def _client_options(host: TerminalHost) -> dict[str, Any]:
    """Build asyncssh connect kwargs from a host row (password or private key)."""
    secret = decrypt_secret(host.secret_cipher) if host.secret_cipher else ""
    kwargs: dict[str, Any] = {
        "host": host.host,
        "port": host.port,
        "username": host.username,
        "known_hosts": None,  # trust-on-first-use for the demo deployment
        "connect_timeout": _CONNECT_TIMEOUT,
        "keepalive_interval": 20,
        "keepalive_count_max": 3,
    }
    if host.auth_type == "key" and secret:
        kwargs["client_keys"] = [asyncssh.import_private_key(secret)]
    elif host.auth_type == "password" and secret:
        kwargs["password"] = secret
    return kwargs


async def test_connection(host: TerminalHost) -> dict[str, Any]:
    """Try connecting and collect light diagnostics; never raises."""
    try:
        async with asyncssh.connect(**_client_options(host)) as conn:
            output = await asyncio.wait_for(
                conn.run("uname -srm || ver", check=False, timeout=10), timeout=12
            )
            kernel = (output.stdout or "").strip().splitlines()[-1] if output.stdout else ""
            return {
                "ok": True,
                "detail": "连接成功",
                "kernel": kernel[:120],
                "server_version": str(getattr(conn, "server_version", ""))[:60],
            }
    except (OSError, ValueError, asyncssh.Error, asyncio.TimeoutError) as exc:
        return {"ok": False, "detail": f"连接失败：{exc}", "kernel": "", "server_version": ""}


async def run_command(
    host: TerminalHost, command: str, timeout: float = _RUN_TIMEOUT
) -> dict[str, Any]:
    """Run a single command and return stdout/stderr/exit_code; never raises."""
    try:
        async with asyncssh.connect(**_client_options(host)) as conn:
            result = await asyncio.wait_for(
                conn.run(command, check=False, timeout=timeout), timeout=timeout + 5
            )
            return {
                "ok": True,
                "exit_code": result.exit_status,
                "stdout": (result.stdout or "")[:20000],
                "stderr": (result.stderr or "")[:8000],
            }
    except (OSError, ValueError, asyncssh.Error, asyncio.TimeoutError) as exc:
        return {"ok": False, "exit_code": None, "stdout": "", "stderr": str(exc)[:8000]}


async def run_commands(host: TerminalHost, commands: list[str], timeout: float = _RUN_TIMEOUT) -> dict[str, Any]:
    """Run multiple commands over ONE connection; returns per-command results.

    Shape: {"ok": bool, "error": str, "results": [{"exit_code", "stdout", "stderr"}]}
    """
    results: list[dict[str, Any]] = []
    try:
        async with asyncssh.connect(**_client_options(host)) as conn:
            for command in commands:
                if not command:
                    continue
                try:
                    result = await asyncio.wait_for(
                        conn.run(command, check=False, timeout=timeout), timeout=timeout + 5
                    )
                    results.append(
                        {
                            "exit_code": result.exit_status,
                            "stdout": (result.stdout or "")[:20000],
                            "stderr": (result.stderr or "")[:8000],
                        }
                    )
                except (OSError, ValueError, asyncssh.Error, asyncio.TimeoutError) as exc:
                    results.append(
                        {"exit_code": None, "stdout": "", "stderr": str(exc)[:8000]}
                    )
            return {"ok": True, "error": "", "results": results}
    except (OSError, ValueError, asyncssh.Error, asyncio.TimeoutError) as exc:
        return {"ok": False, "error": str(exc)[:8000], "results": results}


@dataclass
class PtySession:
    """A live PTY bridge: SSH connection + interactive channel."""

    session_id: uuid.UUID
    conn: asyncssh.SSHClientConnection
    writer: asyncssh.SSHWriter[Any]
    reader: asyncssh.SSHReader[Any]
    stderr: asyncssh.SSHReader[Any] | None = None
    binary: bool = False
    term_width: int = 120
    term_height: int = 32
    closed: bool = False
    extra: dict[str, Any] = field(default_factory=dict)


async def open_pty(host: TerminalHost, cols: int = 120, rows: int = 32) -> PtySession:
    """Open an interactive PTY channel on the host using raw bytes + keepalive."""
    conn = await asyncssh.connect(**_client_options(host))
    try:
        writer, reader, stderr = await conn.open_session(
            term_type="xterm-256color",
            term_size=(cols, rows),
            encoding=None,
        )
    except Exception:
        conn.close()
        raise
    session_id = uuid.uuid4()
    return PtySession(
        session_id=session_id,
        conn=conn,
        writer=writer,
        reader=reader,
        stderr=stderr,
        binary=True,
        term_width=cols,
        term_height=rows,
    )


def write_pty(session: PtySession, data: str) -> None:
    """Write UTF-8 text to the PTY channel (encodes to bytes in binary mode)."""
    if session.closed or not data:
        return
    payload: bytes | str = data.encode("utf-8") if session.binary else data
    session.writer.write(payload)


def resize_pty(session: PtySession, cols: int, rows: int) -> None:
    """Notify the remote PTY about a terminal resize."""
    session.term_width, session.term_height = cols, rows
    try:
        chan = getattr(session.writer, "get_channel", lambda: None)()
        if chan is not None:
            chan.resize(cols, rows)
    except Exception:
        # resize is best-effort
        pass


def close_pty(session: PtySession) -> None:
    """Close the PTY session and its underlying connection."""
    if session.closed:
        return
    session.closed = True
    try:
        session.writer.close()
    except Exception:
        pass
    try:
        session.conn.close()
    except Exception:
        pass


# ----------------------------------------------------------------------- SFTP

_SFTP_MAX_BYTES = 50 * 1024 * 1024  # 50 MB single-file transfer guard


def _format_perms(mode: int | None) -> str:
    if mode is None:
        return ""
    try:
        return stat_mod.filemode(mode)
    except Exception:
        return ""


async def sftp_list(host: TerminalHost, remote_path: str = ".") -> dict[str, Any]:
    """List remote directory contents via SFTP (Xshell / FinalShell file browser)."""
    target = (remote_path or ".").strip() or "."
    async with asyncssh.connect(**_client_options(host)) as conn:
        async with conn.start_sftp_client() as sftp:
            resolved = await sftp.realpath(target)
            entries: list[dict[str, Any]] = []
            async for item in sftp.scandir(resolved):
                name = str(item.filename or "")
                if name in (".", "..") or not name:
                    continue
                attrs = item.attrs
                perms = getattr(attrs, "permissions", None)
                is_dir = bool(perms is not None and stat_mod.S_ISDIR(perms))
                size = int(getattr(attrs, "size", 0) or 0)
                mtime = getattr(attrs, "mtime", None)
                full_path = posixpath.join(resolved, name)
                entries.append(
                    {
                        "name": name,
                        "path": full_path,
                        "is_dir": is_dir,
                        "size": size,
                        "mtime": int(mtime) if isinstance(mtime, (int, float)) else None,
                        "permissions": _format_perms(perms),
                    }
                )
            entries.sort(key=lambda e: (not e["is_dir"], e["name"].lower()))
            parent = posixpath.dirname(resolved.rstrip("/")) or "/"
            return {
                "cwd": resolved,
                "parent": parent if resolved != "/" else None,
                "items": entries,
            }


async def sftp_download(host: TerminalHost, remote_path: str) -> tuple[str, bytes]:
    """Download a remote file over SFTP (enforces 50 MB size limit and rejects dirs)."""
    target = (remote_path or "").strip()
    if not target:
        raise ValueError("远程文件路径不能为空")
    async with asyncssh.connect(**_client_options(host)) as conn:
        async with conn.start_sftp_client() as sftp:
            resolved = await sftp.realpath(target)
            st = await sftp.stat(resolved)
            perms = getattr(st, "permissions", None)
            if perms is not None and stat_mod.S_ISDIR(perms):
                raise ValueError("不支持直接下载目录，请选择具体文件")
            size = int(getattr(st, "size", 0) or 0)
            if size > _SFTP_MAX_BYTES:
                raise ValueError(f"文件大小超过 {_SFTP_MAX_BYTES // (1024 * 1024)}MB 限制")
            async with sftp.open(resolved, "rb") as rf:
                data = await rf.read()
            filename = posixpath.basename(resolved) or "download.bin"
            return filename, bytes(data)


async def sftp_upload(
    host: TerminalHost, remote_dir: str, filename: str, content: bytes
) -> dict[str, Any]:
    """Upload bytes to remote_dir/filename over SFTP with filename boundary checks."""
    clean_name = (filename or "").strip()
    if not clean_name or "/" in clean_name or "\\" in clean_name or clean_name in (".", ".."):
        raise ValueError("非法文件名")
    if len(content) > _SFTP_MAX_BYTES:
        raise ValueError(f"上传文件超过 {_SFTP_MAX_BYTES // (1024 * 1024)}MB 限制")
    target_dir = (remote_dir or ".").strip() or "."
    async with asyncssh.connect(**_client_options(host)) as conn:
        async with conn.start_sftp_client() as sftp:
            resolved_dir = await sftp.realpath(target_dir)
            dest = posixpath.join(resolved_dir, clean_name)
            async with sftp.open(dest, "wb") as wf:
                await wf.write(content)
            return {"ok": True, "path": dest, "size": len(content)}


async def sftp_mkdir(host: TerminalHost, remote_dir: str, folder_name: str) -> dict[str, Any]:
    """Create a folder inside remote_dir over SFTP."""
    clean = (folder_name or "").strip().strip("/")
    if not clean or "/" in clean or "\\" in clean or clean in (".", ".."):
        raise ValueError("非法文件夹名称")
    target_dir = (remote_dir or ".").strip() or "."
    async with asyncssh.connect(**_client_options(host)) as conn:
        async with conn.start_sftp_client() as sftp:
            resolved_dir = await sftp.realpath(target_dir)
            dest = posixpath.join(resolved_dir, clean)
            await sftp.mkdir(dest)
            return {"ok": True, "path": dest}


async def sftp_delete(host: TerminalHost, remote_path: str) -> dict[str, Any]:
    """Delete a remote file or empty directory over SFTP (blocks root /)."""
    target = (remote_path or "").strip()
    if not target or target in ("/", ".", ".."):
        raise ValueError("不允许删除根目录或无效路径")
    async with asyncssh.connect(**_client_options(host)) as conn:
        async with conn.start_sftp_client() as sftp:
            resolved = await sftp.realpath(target)
            if resolved in ("/", ""):
                raise ValueError("不允许删除根目录")
            st = await sftp.stat(resolved)
            perms = getattr(st, "permissions", None)
            if perms is not None and stat_mod.S_ISDIR(perms):
                await sftp.rmdir(resolved)
            else:
                await sftp.remove(resolved)
            return {"ok": True, "path": resolved}


_SFTP_EDIT_MAX_BYTES = 2 * 1024 * 1024  # 2 MB online editor guard


async def sftp_read_text(host: TerminalHost, remote_path: str) -> dict[str, Any]:
    """Read a UTF-8 text/config file over SFTP for online Monaco editing."""
    target = (remote_path or "").strip()
    if not target:
        raise ValueError("远程文件路径不能为空")
    async with asyncssh.connect(**_client_options(host)) as conn:
        async with conn.start_sftp_client() as sftp:
            resolved = await sftp.realpath(target)
            st = await sftp.stat(resolved)
            perms = getattr(st, "permissions", None)
            if perms is not None and stat_mod.S_ISDIR(perms):
                raise ValueError("不能在线编辑目录，请选择文本或配置文件")
            size = int(getattr(st, "size", 0) or 0)
            if size > _SFTP_EDIT_MAX_BYTES:
                raise ValueError("文件超过 2MB，请直接下载后在本地编辑")
            async with sftp.open(resolved, "rb") as rf:
                raw = bytes(await rf.read())
            if b"\x00" in raw:
                raise ValueError("检测到二进制文件（含 NUL 字节），不支持在线文本编辑")
            return {
                "path": resolved,
                "filename": posixpath.basename(resolved) or "file.txt",
                "content": raw.decode("utf-8", errors="replace"),
                "size": len(raw),
            }


async def sftp_write_text(host: TerminalHost, remote_path: str, content: str) -> dict[str, Any]:
    """Save edited UTF-8 text straight back to the remote server over SFTP."""
    target = (remote_path or "").strip()
    if not target or target in ("/", ".", ".."):
        raise ValueError("非法远程文件路径")
    encoded = content.encode("utf-8")
    if len(encoded) > _SFTP_EDIT_MAX_BYTES:
        raise ValueError("写入内容超过 2MB 限制")
    async with asyncssh.connect(**_client_options(host)) as conn:
        async with conn.start_sftp_client() as sftp:
            resolved = await sftp.realpath(target)
            if resolved in ("/", ""):
                raise ValueError("禁止写入根目录")
            async with sftp.open(resolved, "wb") as wf:
                await wf.write(encoded)
            return {"ok": True, "path": resolved, "size": len(encoded)}


async def fetch_host_metrics(host: TerminalHost) -> dict[str, Any]:
    """Collect lightweight Linux CPU/Memory/Disk/Load telemetry over SSH (FinalShell style)."""
    probe_cmd = (
        "sh -c '"
        "LOAD=$(cut -d\" \" -f1-3 /proc/loadavg 2>/dev/null || uptime | awk -F\"load average:\" \"{print \\$2}\"); "
        "MEM=$(free -m 2>/dev/null | awk \"NR==2{print \\$3,\\$2}\"); "
        "DISK=$(df -P / 2>/dev/null | awk \"NR==2{gsub(/%/,\\\"\\\",\\$5); print \\$5,\\$3,\\$2}\"); "
        "CPU=$(top -bn1 2>/dev/null | awk -F\",\" \"/Cpu\\(s\\)/{for(i=1;i<=NF;i++) if(\\$i ~ /id/){gsub(/[^0-9.]/,\\\"\\\",\\$i); printf \\\"%.1f\\\", 100-\\$i; exit}}\"); "
        "UP=$(uptime -p 2>/dev/null || uptime | cut -d\",\" -f1); "
        "echo \"LOAD=$LOAD\"; echo \"MEM=$MEM\"; echo \"DISK=$DISK\"; echo \"CPU=$CPU\"; echo \"UP=$UP\""
        "'"
    )
    res = await run_command(host, probe_cmd, timeout=8.0)
    if not res.get("ok"):
        return {
            "ok": False,
            "detail": str(res.get("stderr") or "采集失败")[:200],
            "cpu_pct": None,
            "mem_used_mb": None,
            "mem_total_mb": None,
            "mem_pct": None,
            "disk_pct": None,
            "load_avg": "",
            "uptime": "",
        }
    kv: dict[str, str] = {}
    for line in str(res.get("stdout") or "").splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            kv[k.strip()] = v.strip()

    def _float(val: str | None) -> float | None:
        try:
            return round(float(val), 1) if val else None
        except Exception:
            return None

    mem_parts = kv.get("MEM", "").split()
    mem_used = int(mem_parts[0]) if len(mem_parts) >= 2 and mem_parts[0].isdigit() else None
    mem_total = int(mem_parts[1]) if len(mem_parts) >= 2 and mem_parts[1].isdigit() else None
    mem_pct = round(mem_used * 100.0 / mem_total, 1) if mem_used is not None and mem_total else None

    disk_parts = kv.get("DISK", "").split()
    disk_pct = _float(disk_parts[0]) if disk_parts else None

    return {
        "ok": True,
        "detail": "",
        "cpu_pct": _float(kv.get("CPU")),
        "mem_used_mb": mem_used,
        "mem_total_mb": mem_total,
        "mem_pct": mem_pct,
        "disk_pct": disk_pct,
        "load_avg": kv.get("LOAD", "")[:60],
        "uptime": kv.get("UP", "")[:80],
    }
