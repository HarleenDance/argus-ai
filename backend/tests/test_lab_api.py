"""Integration checks use a fixture runner and a local HTTP transport, without third party services."""

import base64
import uuid
import httpx
import pytest
from sqlalchemy import select
from app.db.base import utcnow
from app.models.eval import EvalCase
from app.models.review import Review
from app.models.workspace import WorkspaceFile
from app.services import lab, repo_import, batch_fix
from .conftest import register_user, auth_headers


async def account(client):
    reg = await register_user(client, "labtester", "labtest@example.com", "Password123!")
    data = reg.json()
    return uuid.UUID(data["user"]["id"]), auth_headers(data["access_token"])


@pytest.mark.asyncio
async def test_report_evidence_gate_and_incident(client, db_session, monkeypatch):
    owner, headers = await account(client)
    source = "def avg(xs): return sum(xs)/len(xs)"
    row = Review(
        owner_id=owner,
        title="Test",
        repo_name="demo",
        status="completed",
        verdict="approve",
        raw_diff="--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x\n+" + source,
        commit_sha="a" * 40,
        completed_at=utcnow(),
    )
    db_session.add(row)
    await db_session.commit()
    ctx = dict(repo="demo", review_id=str(row.id))

    async def post(endpoint, **payload):
        return await client.post("/api/lab/" + endpoint, headers=headers, json=payload)

    async def stub(owner, code, tests):
        return dict(status="failed" if code == source else "passed", output="fixture", ms=1, coverage=100)

    monkeypatch.setattr(lab, "suite", stub)
    gate = "/api/lab/gate/" + str(row.id) + "?sha=" + "a" * 40
    assert (await post("rules", repo="demo", enforce=True)).status_code == 200
    assert (await client.get(gate, headers=headers)).status_code == 409
    data = dict(**ctx, source=source, function="avg", cases=[dict(args=[[]], expected=0)])
    assert (await post("probe", **data, path="wrong.py")).status_code == 409
    failed = await post("probe", **data, path="a.py")
    assert failed.status_code == 200, failed.text
    key = failed.json()["id"]
    assert (await client.get(gate, headers=headers)).status_code == 409
    incident = dict(
        **ctx,
        probe_id=key,
        reference="BUG-12",
        cause="empty list",
        remedy="guard statement",
        fixed=source + " if xs else 0",
        line=1,
        missed=True,
    )
    response = await post("incident", **incident)
    assert response.status_code == 200, response.text
    assert (await post("incident", **incident)).status_code == 409
    cases = (await db_session.scalars(select(EvalCase))).all()
    assert len(cases) == 2 and not any(c.confirmed for c in cases)
    await db_session.refresh(row)
    assert row.missed_issue_at


@pytest.mark.asyncio
async def test_batch_atomic_commit_and_stale_rejection(client, db_session, monkeypatch):
    owner, headers = await account(client)
    files = {"a.py": "def a(): return 1", "test_a.py": "from a import a\ndef test_a(): assert a()==1"}
    for k, v in files.items():
        db_session.add(WorkspaceFile(owner_id=owner, path="orders", filename=k, content=v))
    await db_session.commit()

    async def stub(*args):
        return True, [{"stage": "fixture"}]

    monkeypatch.setattr(batch_fix, "check", stub)

    async def batch(action, **kwargs):
        return await client.post(
            "/api/lab/batch",
            headers=headers,
            json=dict(repo="demo", folder="orders", action=action, **kwargs),
        )

    stamp = (await batch("load")).json()["snapshot"]
    edits = [dict(path=k, content=v + "\n") for k, v in files.items()]
    first, second = [(await batch("verify", snapshot=stamp, files=edits)).json()["id"] for _ in range(2)]

    async def apply(key):
        return await client.post("/api/lab/batch/" + key + "/apply", headers=headers)

    assert (await apply(first)).status_code == 200
    assert (await apply(first)).status_code == 409
    assert (await apply(second)).status_code == 409
    saved = (await db_session.scalars(select(WorkspaceFile))).all()
    assert len(saved) == 2 and all(f.content == files[f.filename] + "\n" for f in saved)


@pytest.mark.asyncio
async def test_github_snapshot_filters_secrets_without_partial_import(client, db_session, monkeypatch):
    owner, headers = await account(client)
    real = httpx.AsyncClient

    def service(request):
        assert request.url.host == "api.github.com"
        leaf = request.url.path.split("/")[-1]
        if "/commits/" in request.url.path:
            data = {"sha": "a" * 40, "commit": {"tree": {"sha": "tree-id"}}}
        elif "/trees/" in request.url.path:
            data = {
                "tree": [dict(path=k + ".py", type="blob", mode="100644", size=30, sha=k) for k in ("a", "b")]
            }
        else:
            src = b"def hello(): pass" if leaf == "a" else b"api_key='fixture'"
            data = {"sha": leaf, "content": base64.b64encode(src).decode(), "encoding": "base64"}
        return httpx.Response(200, json=data)

    monkeypatch.setattr(
        repo_import.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(service), **kw)
    )

    async def request(**kw):
        return await client.post("/api/lab/github", headers=headers, json=dict(repo="demo/project", **kw))

    preview = (await request()).json()
    assert preview["paths"] == ["a.py", "b.py"]
    assert (await request(sha=preview["sha"], paths=preview["paths"])).status_code == 422
    assert await db_session.scalar(select(WorkspaceFile)) is None
    assert (await request(sha=preview["sha"], paths=["a.py"])).status_code == 200
    assert (await db_session.scalar(select(WorkspaceFile))).owner_id == owner
    await check_imported_workspace(client, headers, "github", 1)


async def check_imported_workspace(client, headers, kind, count):
    listing = await client.get("/api/workspace/files", headers=headers)
    assert listing.status_code == 200
    items = listing.json()["items"]
    assert len(items) == count and {item["source_type"] for item in items} == {kind}
    file = items[0]
    url = "/api/workspace/files/" + file["id"]
    original = await client.get(url, headers=headers)
    assert original.status_code == 200 and original.json() == file
    changed = file["content"] + "\n# edited"
    saved = await client.put(url, headers=headers, json={"content": changed})
    assert saved.status_code == 200 and saved.json()["source_type"] == kind
    assert (await client.get(url, headers=headers)).json()["content"] == changed


@pytest.mark.asyncio
async def test_local_import_is_atomic_private_and_ready_for_graph(client, db_session):
    owner, headers = await account(client)
    endpoint = "/api/lab/snapshots"
    file = dict(path="pkg/math.py", content="def add(a, b): return a + b\n")

    async def send(*items):
        return await client.post(endpoint, headers=headers, json=dict(project="订单-v1", files=[file, *items]))

    for path in ("../oops.py", r"a\b.py", "PKG/Math.py", "node_modules/a.ts", ".env.py",
                 "C:/data.js", "secrets.py", "private/k.py", "note.txt"):
        assert (await send(dict(file, path=path))).status_code == 422
    for text in ("api_key = 'example'", "\x00", "中" * 20001):
        assert (await send(dict(path="bad.py", content=text))).status_code == 422
    assert (await send(*[dict(path=f"{i}.js", content="a" * 59000) for i in range(9)])).status_code == 422
    assert not (await db_session.scalars(select(WorkspaceFile).where(WorkspaceFile.owner_id == owner))).all()
    a = (await send(dict(path="main.py", content="from pkg.math import add"))).json()
    b = (await send()).json()
    assert a["folder"] != b["folder"]
    items = (await client.get(endpoint, headers=headers)).json()
    assert {r["folder"]: r["count"] for r in items} == {a["folder"]: 2, b["folder"]: 1}
    graph = await client.post("/api/studio/graph", headers=headers, json={"folder": a["folder"]})
    assert graph.json()["nodes"][0]["name"] == "add"
    await check_imported_workspace(client, headers, "snapshot", 3)
    reg = await register_user(client, "otheruser", "other@example.org", "Password123!")
    other = auth_headers(reg.json()["access_token"])
    assert (await client.get(endpoint, headers=other)).json() == []
    assert (await client.get("/api/workspace/files", headers=other)).json()["items"] == []
    assert (await client.post("/api/studio/graph", headers=other, json={"folder": a["folder"]})).status_code == 422
