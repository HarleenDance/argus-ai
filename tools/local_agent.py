"""Argus Local Agent - optional local companion process.

Enables the in-workspace embedded terminal and Git panel when Argus AI runs on
a remote server and the browser sandbox cannot execute commands on your machine.
When running Argus AI locally (desktop app or local dev backend), the built-in
local execution engine works automatically without starting this script.

Usage:
    python tools/local_agent.py            # default port 8765
    python tools/local_agent.py 8766       # custom port if 8765 is occupied
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

VERSION = "1.1"
LOOPBACK_ORIGIN_RE = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$", re.IGNORECASE)
COMMAND_TIMEOUT = 120  # seconds


def run_command(command: list[str], cwd: str | None = None) -> dict:
    try:
        proc = subprocess.run(
            command,
            cwd=cwd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=COMMAND_TIMEOUT,
            shell=False,
        )
        return {
            "stdout": proc.stdout[-100_000:],
            "stderr": proc.stderr[-100_000:],
            "returncode": proc.returncode,
        }
    except subprocess.TimeoutExpired:
        return {"stdout": "", "stderr": f"timeout after {COMMAND_TIMEOUT}s", "returncode": -1}
    except FileNotFoundError:
        return {
            "stdout": "",
            "stderr": "command not found (is git on your PATH?)",
            "returncode": 127,
        }
    except OSError as exc:
        return {"stdout": "", "stderr": str(exc), "returncode": -1}


def _safe_rel_path(value: object) -> str | None:
    if not isinstance(value, str) or not value.strip() or "\0" in value:
        return None
    cleaned = value.strip().replace("\\", "/")
    if cleaned.startswith("/") or re.match(r"^[a-zA-Z]:", cleaned):
        return None
    parts = [p for p in cleaned.split("/") if p]
    if not parts or any(p in {".", ".."} for p in parts):
        return None
    return "/".join(parts)


GIT_ACTIONS = {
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


class AgentHandler(BaseHTTPRequestHandler):
    server_version = f"ArgusLocalAgent/{VERSION}"

    def _cors_headers(self) -> dict[str, str] | None:
        origin = self.headers.get("Origin", "")
        if not origin:
            return {}
        if not LOOPBACK_ORIGIN_RE.match(origin):
            return None
        return {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
            "Access-Control-Max-Age": "600",
        }

    def _send_json(self, status: int, payload: dict, cors: dict | None) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        for key, value in (cors or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802
        cors = self._cors_headers()
        if cors is None:
            self._send_json(403, {"ok": False, "error": "origin not allowed"}, {})
            return
        self._send_json(204, {}, cors)

    def _read_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > 10_000_000:
            return {}
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return {}

    def do_GET(self) -> None:  # noqa: N802
        cors = self._cors_headers()
        if cors is None:
            self._send_json(403, {"ok": False, "error": "origin not allowed"}, {})
            return
        if urlparse(self.path).path == "/ping":
            self._send_json(
                200,
                {"ok": True, "version": VERSION, "python": sys.version.split()[0], "mode": "companion"},
                cors,
            )
            return
        self._send_json(404, {"ok": False, "error": "not found"}, cors)

    def do_POST(self) -> None:  # noqa: N802
        cors = self._cors_headers()
        if cors is None:
            self._send_json(403, {"ok": False, "error": "origin not allowed"}, {})
            return
        path = urlparse(self.path).path
        body = self._read_body()
        if not isinstance(body, dict):
            self._send_json(400, {"ok": False, "error": "invalid JSON body"}, cors)
            return

        if path == "/exec":
            command = body.get("command")
            cwd = body.get("cwd")
            if not isinstance(command, str) or not command.strip():
                self._send_json(400, {"ok": False, "error": "command required"}, cors)
                return
            try:
                proc = subprocess.run(
                    command,
                    cwd=cwd if isinstance(cwd, str) and cwd else None,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=COMMAND_TIMEOUT,
                    shell=True,
                )
                payload = {
                    "ok": proc.returncode == 0,
                    "stdout": proc.stdout[-100_000:],
                    "stderr": proc.stderr[-100_000:],
                    "returncode": proc.returncode,
                }
            except subprocess.TimeoutExpired:
                payload = {"ok": False, "stdout": "", "stderr": f"timeout after {COMMAND_TIMEOUT}s", "returncode": -1}
            except OSError as exc:
                payload = {"ok": False, "stdout": "", "stderr": str(exc), "returncode": -1}
            self._send_json(200, payload, cors)
            return

        if path == "/git":
            action = body.get("action")
            cwd = body.get("cwd") if isinstance(body.get("cwd"), str) else None
            if cwd and not Path(cwd).is_dir():
                self._send_json(400, {"ok": False, "error": f"directory not found: {cwd}"}, cors)
                return
            if action == "commit":
                message = body.get("message")
                if not isinstance(message, str) or not message.strip():
                    self._send_json(400, {"ok": False, "error": "commit message required"}, cors)
                    return
                run_command(GIT_ACTIONS["stage"], cwd)
                result = run_command(["git", "commit", "-m", message.strip()], cwd)
                result["ok"] = result["returncode"] == 0
                self._send_json(200, result, cors)
                return
            if action == "checkout":
                branch = body.get("branch")
                if (
                    not isinstance(branch, str)
                    or not branch.strip()
                    or branch.strip().startswith("-")
                    or not re.fullmatch(r"[A-Za-z0-9._\-/]+", branch.strip())
                ):
                    self._send_json(400, {"ok": False, "error": "valid branch name required"}, cors)
                    return
                result = run_command(["git", "checkout", branch.strip()], cwd)
                result["ok"] = result["returncode"] == 0
                self._send_json(200, result, cors)
                return
            if action == "merge":
                branch = body.get("branch")
                if (
                    not isinstance(branch, str)
                    or not branch.strip()
                    or branch.strip().startswith("-")
                    or not re.fullmatch(r"[A-Za-z0-9._\-/]+", branch.strip())
                ):
                    self._send_json(400, {"ok": False, "error": "valid branch name required"}, cors)
                    return
                result = run_command(["git", "merge", "--no-ff", branch.strip()], cwd)
                result["ok"] = result["returncode"] == 0
                self._send_json(200, result, cors)
                return
            if action in {"diff_file", "show_head", "stage_file", "unstage_file", "discard_file"}:
                rel = _safe_rel_path(body.get("filePath"))
                if not rel:
                    self._send_json(400, {"ok": False, "error": "valid relative filePath required"}, cors)
                    return
                cmd_map = {
                    "diff_file": ["git", "diff", "HEAD", "--", rel],
                    "show_head": ["git", "show", f"HEAD:{rel}"],
                    "stage_file": ["git", "add", "--", rel],
                    "unstage_file": ["git", "reset", "HEAD", "--", rel],
                    "discard_file": ["git", "checkout", "--", rel],
                }
                result = run_command(cmd_map[action], cwd)
                result["ok"] = result["returncode"] == 0
                self._send_json(200, result, cors)
                return
            if action in GIT_ACTIONS:
                result = run_command(GIT_ACTIONS[action], cwd)
                result["ok"] = result["returncode"] == 0
                self._send_json(200, result, cors)
                return
            self._send_json(400, {"ok": False, "error": f"unknown git action: {action!r}"}, cors)
            return

        self._send_json(404, {"ok": False, "error": "not found"}, cors)

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("[local-agent] " + (fmt % args) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description="Argus AI local companion agent")
    parser.add_argument("port", nargs="?", type=int, default=8765)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()

    try:
        server = ThreadingHTTPServer((args.host, args.port), AgentHandler)
    except OSError as exc:
        sys.stderr.write(
            f"[local-agent] 无法绑定 {args.host}:{args.port}（{exc}）。\n"
            f"请换用其他端口，例如：python tools/local_agent.py {args.port + 1}\n"
        )
        raise SystemExit(1) from exc

    print(
        f"Argus Local Agent v{VERSION} listening on http://{args.host}:{args.port}\n"
        "Allowed web origins: any http(s)://localhost:* or http(s)://127.0.0.1:*\n"
        "Press Ctrl+C to stop.\n"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")
        server.server_close()


if __name__ == "__main__":
    main()
