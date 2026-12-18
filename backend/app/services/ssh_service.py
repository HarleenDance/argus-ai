"""SSH connection service (asyncssh) for the smart terminal module."""

from __future__ import annotations

import asyncio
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
    term_width: int = 120
    term_height: int = 32
    closed: bool = False
    extra: dict[str, Any] = field(default_factory=dict)


async def open_pty(host: TerminalHost, cols: int = 120, rows: int = 32) -> PtySession:
    """Open an interactive PTY channel on the host."""
    conn = await asyncssh.connect(**_client_options(host))
    try:
        writer, reader, _ = await conn.open_session(
            term_type="xterm-256color",
            term_size=(cols, rows),
        )
    except Exception:
        conn.close()
        raise
    session_id = uuid.uuid4()
    return PtySession(session_id=session_id, conn=conn, writer=writer, reader=reader,
                      term_width=cols, term_height=rows)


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
