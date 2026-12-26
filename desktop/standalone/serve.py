"""Serve packaged UI and API to the parent desktop window only."""

import asyncio
import json
import os
from pathlib import Path
import secrets
import socket
import sys
import threading

import uvicorn
from fastapi import Request
from fastapi.responses import FileResponse, Response

UI = Path(__file__).resolve().parent / "ui"
access = os.environ.pop("ARGUS_LOCAL_ACCESS")
os.environ.update(
    DATABASE_URL="sqlite+aiosqlite:///workspace.sqlite3",
    JWT_SECRET=secrets.token_hex(48),
    CORS_ORIGINS="",
    SANDBOX_MODE="disabled",
    ENVIRONMENT="desktop",
    LLM_API_KEY="",
    GITHUB_TOKEN="",
    BACKUP_DIR="backups",
)
from app.main import app
from app.core.config import settings

sock = socket.socket()
sock.bind(("127.0.0.1", 0))
host = f"127.0.0.1:{sock.getsockname()[1]}"


@app.middleware("http")
async def desktop_only(request: Request, call_next):
    headers = request.headers
    if (headers.get("host") != host or
            not secrets.compare_digest(headers.get("x-argus-desktop", "").encode(), access.encode()) or
            headers.get("origin", "http://" + host) != "http://" + host):
        return Response(status_code=403)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


@app.get("/{route:path}", include_in_schema=False)
async def page(route: str):
    if route.startswith("api/") or "\\" in route or ":" in route or "\0" in route:
        return Response(status_code=404)
    resource = (UI / route).resolve()
    if not resource.is_relative_to(UI):
        return Response(status_code=404)
    if resource.is_file():
        return FileResponse(resource)
    if route.startswith(("assets/", "drawio/")):
        return Response(status_code=404)
    return FileResponse(UI / "index.html")


async def run():
    server = uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="error",
                                           proxy_headers=False, ws="none", timeout_graceful_shutdown=4))

    def parent():
        try:
            sys.stdin.buffer.read(1)
        finally:
            server.should_exit = True

    threading.Thread(target=parent, daemon=True).start()
    serving = asyncio.create_task(server.serve(sockets=[sock]))
    while not server.started and not serving.done():
        await asyncio.sleep(.05)
    if server.started:
        print(json.dumps(dict(host=host, version=settings.APP_VERSION)), flush=True)
    await serving


if __name__ == "__main__":
    asyncio.run(run())
