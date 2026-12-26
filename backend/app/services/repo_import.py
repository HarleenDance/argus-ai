"""Read specific GitHub blobs at one commit, without retaining credentials."""

import base64
import binascii
import re
from uuid import uuid4
import httpx
from fastapi import HTTPException
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import func, select
from app.models.workspace import WorkspaceFile
from app.services.review_context import SECRET
from app.services.quality_plan import eligible


class Repo(BaseModel):
    repo: str = Field(pattern=r"^[A-Za-z0-9_-]{1,39}/[A-Za-z0-9_.-]{1,100}$")
    ref: str = Field(default="main", pattern=r"^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,100}$")
    token: SecretStr | None = None
    paths: list[str] = Field(default_factory=list, max_length=20)
    sha: str = Field(default="", pattern=r"^([0-9a-f]{40})?$")


def allowed(f):
    path = f["path"]
    return (
        f["type"] == "blob"
        and f["mode"] in ("100644", "100755")
        and 0 < f.get("size", 0) <= 60000
        and eligible(path)
        and not set(path.lower().split("/")) & {"private", "secrets", "secrets.py", "secret.py"}
        and "\\" not in path
        and ":" not in path
        and not SECRET.search(path)
        and all(v and len(v) < 240 and not v.startswith(".") for v in path.split("/"))
    )


async def load(db, owner, p):
    if p.repo.split("/")[1] in {".", ".."} or bool(p.paths) != bool(p.sha):
        raise HTTPException(422, "请先预览并选择文件")
    token = p.token.get_secret_value().strip() if p.token else ""
    if token and not re.fullmatch(r"[a-zA-Z0-9_.-]{8,255}", token):
        raise HTTPException(422, "访问凭证格式错误")
    headers = {"Authorization": "Bearer " + token} if token else {}
    async with httpx.AsyncClient(
        base_url="https://api.github.com/repos/" + p.repo + "/",
        headers=headers,
        follow_redirects=False,
        timeout=20,
    ) as client:

        async def get(path):
            try:
                async with client.stream("GET", path) as res:
                    res.raise_for_status()
                    data = bytearray()
                    async for part in res.aiter_bytes():
                        data.extend(part)
                        if len(data) > 8000000:
                            raise HTTPException(422, "Git 目录过大")
                    import json

                    return json.loads(data)
            except (ValueError, httpx.HTTPError) as exc:
                raise HTTPException(502, "GitHub 读取失败，请检查仓库、分支、权限与请求配额") from exc

        rev = await get("commits/" + (p.sha or p.ref))
        head = rev["sha"]
        if p.sha and head != p.sha:
            raise HTTPException(409, "目标快照不匹配")
        tree = await get("git/trees/" + rev["commit"]["tree"]["sha"] + "?recursive=1")
        entries = {i["path"]: i for i in tree["tree"] if allowed(i)}
        if not p.paths:
            return dict(
                sha=head,
                paths=sorted(entries)[:1500],
                truncated=tree.get("truncated", False) or len(entries) > 1500,
            )
        if (
            len(set(p.paths)) != len(p.paths)
            or any(n not in entries for n in p.paths)
            or sum(entries[n]["size"] for n in p.paths) > 500000
        ):
            raise HTTPException(422, "只能导入快照内文件，最多 20 个、总计 500 KB")
        folder = "github-" + p.repo.split("/")[1][:60] + "-" + head[:8] + "-" + uuid4().hex[:6]
        rows = []
        for path in p.paths:
            entry = entries[path]
            blob = await get("git/blobs/" + entry["sha"])
            if blob.get("sha") != entry["sha"] or blob.get("encoding") != "base64":
                raise HTTPException(409, "文件快照不匹配")
            try:
                source = base64.b64decode(blob["content"]).decode("utf-8")
            except (UnicodeError, binascii.Error) as exc:
                raise HTTPException(422, "仅支持 UTF-8 文本") from exc
            if "\x00" in source or SECRET.search(source) or len(source) > 60000:
                raise HTTPException(422, "包含疑似密钥、二进制或超长文件，未写入")
            prefix, _, name = path.rpartition("/")
            directory = folder + "/" + prefix if prefix else folder
            if len(directory) > 512:
                raise HTTPException(422, "文件路径过长")
            ext = name.rsplit(".", 1)[-1]
            rows.append(
                WorkspaceFile(
                    owner_id=owner,
                    path=directory,
                    filename=name,
                    content=source,
                    language={"py": "python", "js": "javascript", "ts": "typescript"}.get(ext, ext[:32]),
                    source_type="github",
                )
            )
    db.add_all(rows)
    await db.commit()
    return dict(folder=folder, sha=head, count=len(rows))

class SourceFile(BaseModel):
    path: str = Field(min_length=1, max_length=512)
    content: SecretStr = Field(min_length=1, max_length=60000)


class Snapshot(BaseModel):
    project: str = Field(min_length=1, max_length=64, pattern=r"^[\w-][\w.-]*$")
    files: list[SourceFile] = Field(min_length=1, max_length=20)


GRAPH = {"py": "python", "ts": "typescript", "tsx": "typescript", "js": "javascript",
         "jsx": "javascript", "go": "go", "java": "java"}


async def local(db, owner, snapshot):
    """Only accept relative source names and text. Never open client paths or embed data."""
    if SECRET.search(snapshot.project):
        raise HTTPException(422, "请修改项目名称，避免敏感信息")
    folder = f"local-{snapshot.project}-{uuid4().hex[:10]}"
    seen, rows, size = set(), [], 0
    for item in snapshot.files:
        path = item.path
        source = item.content.get_secret_value()
        length = len(source.encode("utf8"))
        size += length
        suffix = path.split(".")[-1].lower()
        directory, _, name = (folder + "/" + path).rpartition("/")
        if (
            not allowed(dict(path=path, size=length, type="blob", mode="100644"))
            or suffix not in GRAPH
            or len(directory) > 512
            or path.casefold() in seen
            or size > 500000
            or not source.strip()
            or "\0" in source
            or SECRET.search(source)
        ):
            raise HTTPException(422, "文件类型、路径、大小或敏感信息检查未通过，未写入任何文件")
        seen.add(path.casefold())
        rows.append(WorkspaceFile(owner_id=owner, path=directory, filename=name,
                                  content=source, language=GRAPH[suffix], source_type="snapshot"))
    db.add_all(rows)
    await db.commit()
    return dict(folder=folder, count=len(rows))


async def recent(db, owner):
    # Group in SQL by the first path segment, on both SQLite and PostgreSQL.
    f = WorkspaceFile
    root = (func.split_part(f.path, "/", 1) if db.get_bind().dialect.name == "postgresql"
            else func.substr(f.path, 1, func.instr(f.path + "/", "/") - 1))
    latest = func.max(f.updated_at)
    stmt = (select(root.label("folder"), func.count().label("count"), latest.label("updated"))
            .where(f.owner_id == owner, f.source_type.in_(["github", "snapshot"]), f.path != "")
            .group_by(root).order_by(latest.desc(), root).limit(8))
    return [dict(row) for row in (await db.execute(stmt)).mappings()]
