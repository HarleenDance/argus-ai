"""Argus Local Agent - optional local companion process.

Enables the in-workspace embedded terminal and Git panel for "Open local
project" mode. The browser sandbox cannot execute shell commands, so this
tiny zero-dependency HTTP server (pure Python standard library) runs on YOUR
machine and executes commands against your real project directory.

Usage:
    python tools/local_agent.py            # default port 8765
    python tools/local_agent.py 9000       # custom port

Security model:
    * Binds 127.0.0.1 ONLY - not reachable from other machines.
    * CORS restricted to the Argus web app origins (localhost:8080 by
      default; extend ALLOWED_ORIGINS if you serve the UI elsewhere).
    * Any command you run through it executes with YOUR user privileges -
      only run this while you are using the workspace, close it otherwise.

Endpoints:
    GET  /ping                -> {"ok": true, "version": "1.0"}
    POST /exec  {"command"}   -> {"stdout", "stderr", "returncode"}
    POST /git   {"action": "status"|"diff"|"stage"|"commit"|"log"|"branch"|"checkout", "args"?}
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

VERSION = "1.0"
ALLOWED_ORIGINS = {
    "http://localhost:8080",
    "http://127.0.0.1:8080",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
}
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


GIT_ACTIONS = {
    "status": ["git", "status", "--porcelain=v1", "-b"],
    "diff": ["git", "diff", "HEAD"],
    "diff_unstaged": ["git", "diff"],
    "log": ["git", "log", "--oneline", "-n", "10"],
    "stage": ["git", "add", "-A"],
    "branch": ["git", "branch", "--format", "%(refname:short)"],
}


class AgentHandler(BaseHTTPRequestHandler):
    server_version = f"ArgusLocalAgent/{VERSION}"

    # ------------------------------------------------------------------
    # CORS plumbing
    # ------------------------------------------------------------------
    def _cors_headers(self) -> dict[str, str] | None:
        origin = self.headers.get("Origin", "")
        if origin and origin not in ALLOWED_ORIGINS:
            return None
        if not origin:
            # Same-origin / curl: allow.
            return {}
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

    def do_OPTIONS(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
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

    # ------------------------------------------------------------------
    # Routes
    # ------------------------------------------------------------------
    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        cors = self._cors_headers()
        if cors is None:
            self._send_json(403, {"ok": False, "error": "origin not allowed"}, {})
            return
        if urlparse(self.path).path == "/ping":
            self._send_json(200, {"ok": True, "version": VERSION, "python": sys.version.split()[0]}, cors)
            return
        self._send_json(404, {"ok": False, "error": "not found"}, cors)

    def do_POST(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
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
            # Run through the shell because terminal users expect pipes/globs.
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
                    or not re.fullmatch(r"[A-Za-z0-9._\-/]+", branch.strip())
                ):
                    self._send_json(400, {"ok": False, "error": "valid branch name required"}, cors)
                    return
                result = run_command(["git", "checkout", branch.strip()], cwd)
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

    def log_message(self, fmt: str, *args) -> None:  # keep console quiet-ish
        sys.stderr.write("[local-agent] " + (fmt % args) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description="Argus AI local companion agent")
    parser.add_argument("port", nargs="?", type=int, default=8765)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), AgentHandler)
    print(
        f"Argus Local Agent v{VERSION} listening on http://{args.host}:{args.port}\n"
        "Allowed web origins: " + ", ".join(sorted(ALLOWED_ORIGINS)) + "\n"
        "Press Ctrl+C to stop. Keep this window open while using the embedded\n"
        "terminal / Git panel; close it when you are done.\n"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")
        server.server_close()


if __name__ == "__main__":
    main()
