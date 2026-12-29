"""Repair-harness tests for SSH terminal lag, UTF-8 chunk splitting, keepalive & heartbeat."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from unittest.mock import patch

from fastapi import WebSocketDisconnect
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.routes import terminals as terminals_route
from app.core.security import create_access_token
from app.models.terminal import TerminalHost
from app.models.user import User
from app.services import ssh_service


class _FakeWriter:
    def __init__(self) -> None:
        self.writes: list[bytes | str] = []
        self.timestamps: list[float] = []
        self.closed = False

    def write(self, data: bytes | str) -> None:
        self.writes.append(data)
        self.timestamps.append(time.perf_counter())

    def close(self) -> None:
        self.closed = True

    def get_channel(self) -> None:
        return None


class _FakeReader:
    def __init__(self, chunks: list[bytes | str]) -> None:
        self._chunks = list(chunks)
        self._done = asyncio.Event()

    async def read(self, _n: int = 4096) -> bytes | str:
        if self._chunks:
            chunk = self._chunks.pop(0)
            await asyncio.sleep(0.005)
            return chunk
        await self._done.wait()
        return b""

    def finish(self) -> None:
        self._done.set()


class _FakeConn:
    def close(self) -> None:
        pass


class _FakeWebSocket:
    """In-process WebSocket double for deterministic async testing of terminal_ws."""

    def __init__(self, incoming: list[dict[str, object]]) -> None:
        self.accepted = False
        self.closed = False
        self.close_code: int | None = None
        self.sent: list[dict[str, object]] = []
        self._recv_q: asyncio.Queue[str | None] = asyncio.Queue()
        for msg in incoming:
            self._recv_q.put_nowait(json.dumps(msg))

    def enqueue(self, msg: dict[str, object] | None) -> None:
        self._recv_q.put_nowait(None if msg is None else json.dumps(msg))

    async def accept(self) -> None:
        self.accepted = True

    async def send_text(self, text: str) -> None:
        self.sent.append(json.loads(text))

    async def receive_text(self) -> str:
        item = await self._recv_q.get()
        if item is None:
            raise WebSocketDisconnect(code=1000)
        return item

    async def close(self, code: int = 1000) -> None:
        self.closed = True
        self.close_code = code


async def _seed_user_and_host(session_maker: async_sessionmaker[AsyncSession]) -> tuple[str, uuid.UUID]:
    async with session_maker() as db:
        user = User(
            id=uuid.uuid4(),
            username=f"wsuser_{uuid.uuid4().hex[:6]}",
            email=f"ws_{uuid.uuid4().hex[:6]}@test.dev",
            display_name="WS Tester",
            password_hash="not-used",
            role="admin",
            is_active=True,
        )
        db.add(user)
        await db.flush()
        host = TerminalHost(
            id=uuid.uuid4(),
            owner_id=user.id,
            name="perf-host",
            host="127.0.0.1",
            port=22,
            username="root",
            auth_type="password",
            secret_cipher="",
            label="dev",
        )
        db.add(host)
        await db.commit()
        token = create_access_token(str(user.id), user.role)
        return token, host.id


def test_client_options_enables_ssh_keepalive() -> None:
    host = TerminalHost(
        id=uuid.uuid4(),
        owner_id=uuid.uuid4(),
        name="prod",
        host="10.0.0.1",
        port=22,
        username="root",
        auth_type="password",
        secret_cipher="",
        label="prod",
    )
    opts = ssh_service._client_options(host)
    assert isinstance(opts.get("keepalive_interval"), (int, float))
    assert 5 <= opts["keepalive_interval"] <= 60
    assert isinstance(opts.get("keepalive_count_max"), int)
    assert opts["keepalive_count_max"] >= 2


async def test_ws_input_not_blocked_by_slow_audit_db(test_engine) -> None:
    """Enter / multi-line paste must write to PTY immediately without blocking on DB audit commit."""
    session_maker = async_sessionmaker(bind=test_engine, class_=AsyncSession, expire_on_commit=False)
    token, host_id = await _seed_user_and_host(session_maker)

    writer = _FakeWriter()
    reader = _FakeReader([])
    fake_pty = ssh_service.PtySession(
        session_id=uuid.uuid4(),
        conn=_FakeConn(),  # type: ignore[arg-type]
        writer=writer,  # type: ignore[arg-type]
        reader=reader,  # type: ignore[arg-type]
    )

    async def _slow_record_command(**_kwargs):
        await asyncio.sleep(0.30)

    async def _fake_open_pty(_host, cols: int = 120, rows: int = 32):
        return fake_pty

    ws = _FakeWebSocket(
        [
            {"type": "input", "data": "echo one\r"},
            {"type": "input", "data": "echo two\r"},
            {"type": "input", "data": "echo three\r"},
            {"type": "ping"},
        ]
    )
    ws.enqueue(None)  # disconnect after processing all queued frames

    t0 = time.perf_counter()
    with (
        patch.object(terminals_route, "async_session_factory", session_maker),
        patch.object(ssh_service, "open_pty", side_effect=_fake_open_pty),
        patch.object(terminals_route, "_record_command", side_effect=_slow_record_command),
    ):
        await terminals_route.terminal_ws(ws, token=token, host_id=host_id, cols=120, rows=32)  # type: ignore[arg-type]
    reader.finish()

    assert len(writer.writes) == 3
    assert any(m.get("type") == "pong" for m in ws.sent), f"Expected pong frame, got {ws.sent!r}"
    # Measure actual interactive input delivery latency (all 3 commands written to PTY before teardown drain)
    input_elapsed = writer.timestamps[-1] - t0
    assert input_elapsed < 0.25, f"WS input loop blocked by slow DB audit: took {input_elapsed:.3f}s"


async def test_ws_output_preserves_split_multibyte_utf8(test_engine) -> None:
    """Multi-byte UTF-8 characters split across PTY read chunks must decode cleanly without U+FFFD."""
    session_maker = async_sessionmaker(bind=test_engine, class_=AsyncSession, expire_on_commit=False)
    token, host_id = await _seed_user_and_host(session_maker)

    raw = "你好Argus终端".encode("utf-8")
    # Split right inside the 3-byte CJK character '你' (\xe4\xb8\xad -> \xe4\xb8 + \xad...)
    chunks = [raw[:2], raw[2:5], raw[5:]]
    writer = _FakeWriter()
    reader = _FakeReader(chunks)
    fake_pty = ssh_service.PtySession(
        session_id=uuid.uuid4(),
        conn=_FakeConn(),  # type: ignore[arg-type]
        writer=writer,  # type: ignore[arg-type]
        reader=reader,  # type: ignore[arg-type]
    )

    async def _fake_open_pty(_host, cols: int = 120, rows: int = 32):
        return fake_pty

    ws = _FakeWebSocket([])

    async def _close_later() -> None:
        await asyncio.sleep(0.15)
        reader.finish()
        ws.enqueue(None)

    with (
        patch.object(terminals_route, "async_session_factory", session_maker),
        patch.object(ssh_service, "open_pty", side_effect=_fake_open_pty),
    ):
        closer = asyncio.create_task(_close_later())
        await terminals_route.terminal_ws(ws, token=token, host_id=host_id, cols=120, rows=32)  # type: ignore[arg-type]
        await closer

    joined = "".join(str(m.get("data", "")) for m in ws.sent if m.get("type") == "output")
    assert "\ufffd" not in joined, f"Corrupted UTF-8 output: {joined!r}"
    assert joined == "你好Argus终端"


async def test_sftp_endpoints_and_root_delete_guard(client) -> None:
    """Verify SFTP list/upload/download/mkdir/delete routes + root / guard + ownership isolation."""
    reg = await client.post(
        "/api/auth/register",
        json={"username": "sftp_owner", "email": "sftp_owner@test.dev", "password": "Password123!"},
    )
    token = reg.json()["access_token"]
    h = {"Authorization": f"Bearer {token}"}
    host = (
        await client.post(
            "/api/terminals/hosts",
            json={"name": "sftp-srv", "host": "127.0.0.1", "username": "root", "password": "x"},
            headers=h,
        )
    ).json()

    async def _fake_list(_host, remote_path="."):
        return {
            "cwd": "/home/root",
            "parent": "/home",
            "items": [{"name": "app.log", "path": "/home/root/app.log", "is_dir": False, "size": 12, "mtime": 1700000000, "permissions": "-rw-r--r--"}],
        }

    async def _fake_upload(_host, remote_dir, filename, content):
        return {"ok": True, "path": f"{remote_dir.rstrip('/')}/{filename}", "size": len(content)}

    async def _fake_download(_host, _remote_path):
        return "app.log", b"hello sftp\n"

    async def _fake_mkdir(_host, remote_dir, folder_name):
        return {"ok": True, "path": f"{remote_dir.rstrip('/')}/{folder_name}"}

    with (
        patch.object(ssh_service, "sftp_list", side_effect=_fake_list),
        patch.object(ssh_service, "sftp_upload", side_effect=_fake_upload),
        patch.object(ssh_service, "sftp_download", side_effect=_fake_download),
        patch.object(ssh_service, "sftp_mkdir", side_effect=_fake_mkdir),
    ):
        listed = await client.get(f"/api/terminals/hosts/{host['id']}/sftp/list?path=.", headers=h)
        assert listed.status_code == 200
        assert listed.json()["cwd"] == "/home/root"
        assert listed.json()["items"][0]["name"] == "app.log"

        up = await client.post(
            f"/api/terminals/hosts/{host['id']}/sftp/upload",
            data={"path": "/home/root"},
            files={"file": ("hello.txt", b"payload", "text/plain")},
            headers=h,
        )
        assert up.status_code == 200
        assert up.json()["size"] == 7

        dl = await client.get(
            f"/api/terminals/hosts/{host['id']}/sftp/download?path=/home/root/app.log", headers=h
        )
        assert dl.status_code == 200
        assert dl.content == b"hello sftp\n"

        mk = await client.post(
            f"/api/terminals/hosts/{host['id']}/sftp/mkdir",
            json={"path": "/home/root", "name": "releases"},
            headers=h,
        )
        assert mk.status_code == 200

    # Root '/' deletion must be rejected BEFORE any remote deletion
    root_del = await client.delete(
        f"/api/terminals/hosts/{host['id']}/sftp/entry?path=/", headers=h
    )
    assert root_del.status_code == 400
    assert "根目录" in root_del.json()["detail"]


async def test_sftp_read_write_text_and_host_metrics(client) -> None:
    """Verify SFTP online text editor read/write + root write guard + real-time host metrics endpoint."""
    reg = await client.post(
        "/api/auth/register",
        json={"username": "sftp_ed", "email": "sftp_ed@test.dev", "password": "Password123!"},
    )
    h = {"Authorization": f"Bearer {reg.json()['access_token']}"}
    host = (
        await client.post(
            "/api/terminals/hosts",
            json={"name": "edit-srv", "host": "127.0.0.1", "username": "root", "password": "x"},
            headers=h,
        )
    ).json()

    async def _fake_read_text(_host, remote_path):
        return {"path": remote_path, "filename": "nginx.conf", "content": "worker_processes 2;\n", "size": 20}

    async def _fake_write_text(_host, remote_path, content):
        return {"ok": True, "path": remote_path, "size": len(content.encode("utf-8"))}

    async def _fake_metrics(_host):
        return {
            "ok": True,
            "detail": "",
            "cpu_pct": 14.5,
            "mem_used_mb": 1024,
            "mem_total_mb": 4096,
            "mem_pct": 25.0,
            "disk_pct": 42,
            "load_avg": "0.18 0.22 0.19",
            "uptime": "up 3 days",
        }

    with (
        patch.object(ssh_service, "sftp_read_text", side_effect=_fake_read_text),
        patch.object(ssh_service, "sftp_write_text", side_effect=_fake_write_text),
        patch.object(ssh_service, "fetch_host_metrics", side_effect=_fake_metrics),
    ):
        r = await client.get(
            f"/api/terminals/hosts/{host['id']}/sftp/read?path=/etc/nginx/nginx.conf", headers=h
        )
        assert r.status_code == 200
        assert r.json()["content"] == "worker_processes 2;\n"

        w = await client.put(
            f"/api/terminals/hosts/{host['id']}/sftp/write",
            json={"path": "/etc/nginx/nginx.conf", "content": "worker_processes 4;\n"},
            headers=h,
        )
        assert w.status_code == 200
        assert w.json()["ok"] is True

        m = await client.get(f"/api/terminals/hosts/{host['id']}/metrics", headers=h)
        assert m.status_code == 200
        body = m.json()
        assert body["ok"] is True
        assert body["cpu_pct"] == 14.5
        assert body["mem_pct"] == 25.0
        assert body["disk_pct"] == 42

    # Writing directly to '/' must be rejected before SSH write
    bad_w = await client.put(
        f"/api/terminals/hosts/{host['id']}/sftp/write",
        json={"path": "/", "content": "nope"},
        headers=h,
    )
    assert bad_w.status_code == 400


async def test_ollama_discover_loopback_only_and_parses_models(client) -> None:
    """Verify Ollama auto-discovery rejects non-loopback SSRF URLs and parses /api/tags cleanly."""
    import httpx

    reg = await client.post(
        "/api/auth/register",
        json={"username": "ollama_u", "email": "ollama_u@test.dev", "password": "Password123!"},
    )
    h = {"Authorization": f"Bearer {reg.json()['access_token']}"}

    # SSRF guard: non-loopback URL must be rejected with 400 BEFORE any outbound call
    ssrf = await client.get(
        "/api/llm-providers/ollama/discover?base_url=http://169.254.169.254:11434", headers=h
    )
    assert ssrf.status_code == 400
    assert "仅允许探测本机 Ollama" in ssrf.json()["detail"]

    class _FakeResp:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "models": [
                    {
                        "name": "qwen2.5-coder:7b",
                        "size": 4_700_000_000,
                        "details": {"family": "qwen2", "parameter_size": "7.6B"},
                    }
                ]
            }

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, _url):
            return _FakeResp()

    with patch.object(httpx, "AsyncClient", _FakeAsyncClient):
        ok = await client.get(
            "/api/llm-providers/ollama/discover?base_url=http://127.0.0.1:11434", headers=h
        )
        assert ok.status_code == 200
        data = ok.json()
        assert data["reachable"] is True
        assert data["openai_base_url"] == "http://127.0.0.1:11434/v1"
        assert len(data["models"]) == 1
        assert data["models"][0]["name"] == "qwen2.5-coder:7b"
        assert data["models"][0]["family"] == "qwen2"


