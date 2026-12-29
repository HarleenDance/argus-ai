"""Bounded local development or disposable, networkless Docker execution."""

import asyncio
import os
import re
import sys
import tempfile
from dataclasses import dataclass
from uuid import uuid4
from weakref import WeakKeyDictionary

from app.core.config import settings

_POOL = WeakKeyDictionary()
_OUTPUT_LIMIT = 65536


@dataclass(frozen=True)
class Execution:
    code: int
    text: str
    timed_out: bool = False
    blocked: bool = False


def mode():
    if settings.SANDBOX_MODE == "local" and settings.ENVIRONMENT.lower() not in {"development", "test", "desktop"}:
        return "disabled"
    return settings.SANDBOX_MODE


def docker_args(name):
    image = settings.SANDBOX_IMAGE
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.:/@-]{0,255}", image):
        raise ValueError("Invalid runner image")
    return [
        "docker", "run", "--rm", "--pull=never", "--name", name, "-i", "--network=none",
        "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=65534:65534",
        "--pids-limit=32", "--cpus=0.5", "--memory=128m", "--memory-swap=128m",
        "--ulimit", "nofile=64:64", "--ulimit", "cpu=10:10", "--log-driver=none",
        "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777", "--workdir=/tmp",
        "--entrypoint=python", image, "-I", "-B", "-",
    ]


async def _remove(name):
    try:
        proc = await asyncio.create_subprocess_exec(
            "docker", "rm", "-f", name, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            await asyncio.wait_for(proc.wait(), 4)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
    except OSError:
        pass


async def _exchange(proc, source):
    async def feed():
        try:
            proc.stdin.write(source.encode("utf-8"))
            await proc.stdin.drain()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            proc.stdin.close()

    async def read():
        data = bytearray()
        while chunk := await proc.stdout.read(4096):
            data.extend(chunk)
            if len(data) > _OUTPUT_LIMIT:
                raise OverflowError
        return data.decode("utf-8", errors="replace").strip()

    _, text = await asyncio.gather(feed(), read())
    return await proc.wait(), text


async def execute(source, timeout):
    selected = mode()
    if selected == "disabled":
        return Execution(-1, "管理员未启用代码运行环境", blocked=True)
    if selected == "worker":
        from app.db.session import async_session_factory
        from app.services.sandbox_queue import enqueue

        return await enqueue(async_session_factory, source, timeout)
    loop = asyncio.get_running_loop()
    pool = _POOL.setdefault(loop, asyncio.Semaphore(settings.SANDBOX_PARALLEL))
    if pool.locked():
        return Execution(-1, "运行队列已满，请稍后重试", blocked=True)
    async with pool:
        name = "argus-job-" + uuid4().hex
        docker = selected == "docker"
        with tempfile.TemporaryDirectory(prefix="argus-run-") as work:
            proc = None
            try:
                args = docker_args(name) if docker else [sys.executable, "-I", "-B", "-X", "utf8", "-"]
                # Never propagate application settings into the local development interpreter.
                env = None if docker else {k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR", "LANG")
                                           if k in os.environ}
                proc = await asyncio.create_subprocess_exec(
                    *args, cwd=work, env=env, stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                )
                code, text = await asyncio.wait_for(_exchange(proc, source), timeout)
                if docker and code in (125, 126, 127):
                    return Execution(-1, "隔离运行器不可用，请检查引擎和本地镜像", blocked=True)
                return Execution(code, text)
            except asyncio.TimeoutError:
                return Execution(-1, "执行超时，运行已中止", timed_out=True, blocked=True)
            except OverflowError:
                return Execution(-1, "输出超过 64 KiB，运行已中止", blocked=True)
            except (ValueError, OSError):
                return Execution(-1, "运行器启动失败，请检查配置", blocked=True)
            finally:
                if proc and proc.returncode is None:
                    try:
                        proc.kill()
                    except ProcessLookupError:
                        pass
                    if docker:
                        await _remove(name)
                    # Drain after termination to avoid a full pipe blocking wait().
                    await proc.stdout.read()
                    await proc.wait()
