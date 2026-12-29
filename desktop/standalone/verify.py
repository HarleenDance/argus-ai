"""Smoke test the unpacked Windows app with independent, disposable account data."""

import argparse
import json
from pathlib import Path
import queue
import secrets
import subprocess
import tempfile
import threading
import os
from urllib.error import HTTPError
from urllib.request import Request, ProxyHandler, build_opener

here = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("resources", nargs="?", type=Path, default=here.parent / "dist/installed/win-unpacked/resources")
parser.add_argument("--ui", action="store_true", help="Run the Chromium workspace regression tests")
args = parser.parse_args()
res = args.resources.resolve()
version = json.loads((here.parent / "package.json").read_text(encoding="utf8"))["version"]
client = build_opener(ProxyHandler({}))
account = dict(username="smoke_test", password="Aa1!" + secrets.token_hex(16))


def boot(work, first, previous_token=None):
    access = secrets.token_hex(32)
    env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR", "TEMP", "TMP") if k in os.environ}
    env["ARGUS_LOCAL_ACCESS"] = access
    env["PATH"] = str(Path(env["SystemRoot"]) / "System32")
    proc = subprocess.Popen(
        [str(res / "python/python.exe"), "-B", "-u", str(res / "serve.py")],
        cwd=work, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW,
    )
    issued_token = None
    try:
        ready = queue.Queue()
        threading.Thread(target=lambda: ready.put(proc.stdout.readline()), daemon=True).start()
        info = json.loads(ready.get(timeout=90))
        assert info["version"] == version and info["host"].startswith("127.0.0.1:")
        base = "http://" + info["host"]
        headers = {"X-Argus-Desktop": access, "Content-Type": "application/json"}

        def api(route, body=None):
            data = None if body is None else json.dumps(body).encode()
            with client.open(Request(base + "/api/" + route, data, headers), timeout=15) as response:
                return json.load(response)

        try:
            client.open(base + "/api/health", timeout=10)
        except HTTPError as exc:
            assert exc.code == 403
        else:
            raise AssertionError("Unexpected access from another client")
        assert api("health") == dict(status="ok", version=version, db="connected")
        if first:
            user = api("auth/register", dict(account, email="test@example.org"))
            issued_token = user["access_token"]
            headers["Authorization"] = "Bearer " + issued_token
            api("lab/snapshots", dict(project="demo", files=[dict(path="a.py", content="def check(): return 1")]))
        else:
            # Verify cached JWT token from the previous process boot remains valid after restart!
            assert previous_token, "Expected cached token from first boot"
            headers["Authorization"] = "Bearer " + previous_token
            me = api("auth/me")
            assert me["username"] == account["username"]
            ping = api("local-agent/ping")
            assert ping["ok"] is True and ping["mode"] == "backend-local"
        project, = api("lab/snapshots")
        assert api("studio/graph", dict(folder=project["folder"]))["nodes"][0]["name"] == "check"
        item, = api("workspace/files")["items"]
        assert item["source_type"] == "snapshot" and item["filename"] == "a.py"
        if args.ui and not first:
            from verify_ui import verify_workspace

            verify_workspace(base, access, previous_token)
        return issued_token
    finally:
        proc.stdin.close()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            raise
        assert proc.returncode == 0


with tempfile.TemporaryDirectory(prefix="Argus desktop ") as folder:
    first_token = boot(folder, True)
    boot(folder, False, previous_token=first_token)
print("Desktop", version, "passed readiness, access control, import, graph, cached-login restart, local-agent and persistence checks.")
