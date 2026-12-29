"""Repair-harness tests for built-in same-origin local agent (/api/local-agent/*)."""

from __future__ import annotations

from pathlib import Path
import subprocess
import sys

import httpx
import pytest

from app.core.config import settings
from tests.conftest import auth_headers, register_user


async def _login_headers(client: httpx.AsyncClient, username: str) -> dict[str, str]:
    reg = await register_user(client, username, f"{username}@t.io", "secret123")
    assert reg.status_code == 201
    login = await client.post(
        "/api/auth/login",
        json={"username_or_email": username, "password": "secret123"},
    )
    assert login.status_code == 200
    return auth_headers(login.json()["access_token"])


@pytest.mark.asyncio
async def test_local_agent_ping_exec_git_and_security_gates(
    client: httpx.AsyncClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Unauthenticated caller must be rejected (401) before any host probe/exec.
    anon = await client.get("/api/local-agent/ping")
    assert anon.status_code == 401

    headers = await _login_headers(client, "local_ag_user")

    # 2. Local / desktop mode exposes ping, exec, and full Git panel actions.
    monkeypatch.setattr(settings, "ENVIRONMENT", "desktop")
    ping = await client.get("/api/local-agent/ping", headers=headers)
    assert ping.status_code == 200
    body = ping.json()
    assert body["ok"] is True
    assert body["mode"] == "backend-local"

    # 3. Safe command execution inside a real directory works.
    exec_res = await client.post(
        "/api/local-agent/exec",
        headers=headers,
        json={"command": f'"{sys.executable}" -c "print(12345)"', "cwd": str(tmp_path)},
    )
    assert exec_res.status_code == 200
    exec_body = exec_res.json()
    assert exec_body["ok"] is True
    assert "12345" in exec_body["stdout"]

    # 4. Catastrophic command is hard-blocked (403).
    blocked = await client.post(
        "/api/local-agent/exec",
        headers=headers,
        json={"command": "rm -rf /", "cwd": str(tmp_path)},
    )
    assert blocked.status_code == 403

    # 5. Git panel actions work end-to-end inside a temporary git repo.
    subprocess.run(["git", "init"], cwd=str(tmp_path), check=True, capture_output=True)
    (tmp_path / "hello.txt").write_text("hi\n", encoding="utf-8")
    git_status = await client.post(
        "/api/local-agent/git",
        headers=headers,
        json={"action": "status", "cwd": str(tmp_path)},
    )
    assert git_status.status_code == 200
    assert git_status.json()["ok"] is True
    assert "hello.txt" in git_status.json()["stdout"]

    stage_one = await client.post(
        "/api/local-agent/git",
        headers=headers,
        json={"action": "stage_file", "cwd": str(tmp_path), "filePath": "hello.txt"},
    )
    assert stage_one.status_code == 200
    assert stage_one.json()["ok"] is True

    # Path traversal in filePath is rejected (400).
    traversal = await client.post(
        "/api/local-agent/git",
        headers=headers,
        json={"action": "diff_file", "cwd": str(tmp_path), "filePath": "../secret.txt"},
    )
    assert traversal.status_code == 400

    # 6. Production mode fail-closed: ping reports disabled and exec returns 403.
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    prod_ping = await client.get("/api/local-agent/ping", headers=headers)
    assert prod_ping.status_code == 200
    assert prod_ping.json()["ok"] is False

    prod_exec = await client.post(
        "/api/local-agent/exec",
        headers=headers,
        json={"command": "echo hi", "cwd": str(tmp_path)},
    )
    assert prod_exec.status_code == 403


@pytest.mark.asyncio
async def test_local_agent_git_merge_conflict_lifecycle(client, tmp_path):
    """Verify merge conflict detection, abort, resolution staging, merge_continue, and option-injection rejection."""
    import subprocess

    headers = await _login_headers(client, "git_merge_user")

    def run_git(*args: str) -> None:
        subprocess.run(["git", *args], cwd=str(tmp_path), check=True, capture_output=True, text=True)

    run_git("init", "-b", "main")
    run_git("config", "user.name", "Tester")
    run_git("config", "user.email", "tester@example.com")
    target = tmp_path / "calc.py"
    target.write_text("RATE = 1.0\n", encoding="utf-8")
    run_git("add", "calc.py")
    run_git("commit", "-m", "init")

    # Diverging feature branch
    run_git("checkout", "-b", "feat/rate")
    target.write_text("RATE = 2.0\n", encoding="utf-8")
    run_git("commit", "-am", "feat rate")

    # Conflicting change on main
    run_git("checkout", "main")
    target.write_text("RATE = 3.0\n", encoding="utf-8")
    run_git("commit", "-am", "main rate")

    # Option injection on branch name must be rejected with 400
    bad_branch = await client.post(
        "/api/local-agent/git",
        headers=headers,
        json={"action": "merge", "cwd": str(tmp_path), "branch": "--strategy=ours"},
    )
    assert bad_branch.status_code == 400

    # Trigger conflict via merge
    merge_res = await client.post(
        "/api/local-agent/git",
        headers=headers,
        json={"action": "merge", "cwd": str(tmp_path), "branch": "feat/rate"},
    )
    assert merge_res.status_code == 200
    assert merge_res.json()["ok"] is False
    assert "CONFLICT" in (merge_res.json()["stdout"] + merge_res.json()["stderr"])

    # Status reports unmerged UU calc.py
    st = await client.post("/api/local-agent/git", headers=headers, json={"action": "status", "cwd": str(tmp_path)})
    assert "UU calc.py" in st.json()["stdout"]

    # Abort restores clean state
    ab = await client.post("/api/local-agent/git", headers=headers, json={"action": "merge_abort", "cwd": str(tmp_path)})
    assert ab.status_code == 200 and ab.json()["ok"] is True
    assert target.read_text(encoding="utf-8") == "RATE = 3.0\n"

    # Re-trigger conflict, resolve manually, stage_file, then merge_continue
    merge_again = await client.post(
        "/api/local-agent/git",
        headers=headers,
        json={"action": "merge", "cwd": str(tmp_path), "branch": "feat/rate"},
    )
    assert merge_again.json()["ok"] is False
    target.write_text("RATE = 3.5\n", encoding="utf-8")

    staged = await client.post(
        "/api/local-agent/git",
        headers=headers,
        json={"action": "stage_file", "cwd": str(tmp_path), "filePath": "calc.py"},
    )
    assert staged.status_code == 200 and staged.json()["ok"] is True

    cont = await client.post(
        "/api/local-agent/git",
        headers=headers,
        json={"action": "merge_continue", "cwd": str(tmp_path)},
    )
    assert cont.status_code == 200 and cont.json()["ok"] is True

    st_final = await client.post("/api/local-agent/git", headers=headers, json={"action": "status", "cwd": str(tmp_path)})
    assert "UU" not in st_final.json()["stdout"]
