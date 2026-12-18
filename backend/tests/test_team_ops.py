"""Team workflow acceptance tests using a temporary database and local fixtures."""

import asyncio
import hashlib
import hmac
import json
from uuid import UUID

import httpx
import pytest

from app.core.config import settings
from app.models import RequirementTask
from app.services import project_jobs, python_runner, team_channels
from app.services.sandbox_service import run_sandbox_code, run_tdd_suite
from tests.test_projects import team  # noqa: F401


async def test_department_archive_and_audit(client, team):
    p, base = team, team["path"]
    assignment = dict(username="tester", path="研发中心/质量部/支付测试")
    assert (await client.put("/api/organization", headers=p["lead"], json=assignment)).status_code == 403
    assert (await client.put("/api/organization", headers=p["admin"], json=assignment)).status_code == 200
    info = (await client.get("/api/organization", headers=p["admin"])).json()
    assert info["members"] == [assignment] and info["audit"]["items"][0]["actor"] == "admin"
    rows = (await client.get(base, headers=p["lead"])).json()["members"]
    assert next(r["department"] for r in rows if r["username"] == "tester") == assignment["path"]
    assert (await client.get(base + "/audit", headers=p["tester"])).status_code == 403
    for enabled in ("true", "false"):
        url = base + "/archive?enabled=" + enabled
        assert (await client.put(url, headers=p["product"])).status_code == 403
        assert (await client.put(url, headers=p["lead"])).status_code == 200
        archived = enabled == "true"
        assert bool((await client.get(base, headers=p["tester"])).json()["archived"]) == archived
        result = await client.post(p["share"], headers=p["product"])
        assert result.status_code == (409 if archived else 201)
    log = (await client.get(base + "/audit", headers=p["lead"])).json()["items"]
    assert [x["action"] for x in log[:3]] == ["requirement.share", "project.restore", "project.archive"]


async def test_signed_build_and_handoff(client, team, db_session, monkeypatch):
    p, base = team, team["path"]
    monkeypatch.setattr(settings, "GITHUB_WEBHOOK_SECRET", "ci-test")
    monkeypatch.setattr(settings, "PROJECT_CONNECTIONS", {
        base.split("/")[-1]: dict(repo="test/repo", branch="main", workflow_id=22),
    })
    await client.post(p["share"], headers=p["product"])
    task = RequirementTask(requirement_id=UUID(p["rid"]), title="分页", owner_id=UUID(p["product_id"]),
                           assignee_id=UUID(p["tester_id"]), acceptance_criteria=["默认值"])
    db_session.add(task)
    await db_session.commit()
    watch = base + "/watch/" + p["rid"] + "?enabled=true"
    assert (await client.put(watch, headers=p["lead"])).status_code == 403
    assert (await client.put(watch, headers=p["product"])).status_code == 200
    path = "/api/handoffs/" + str(task.id)

    async def handoff(who, action):
        now = (await client.get(path, headers=p[who])).json()
        return await client.post(path + "/events", headers=p[who], json=dict(
            version=now["version"], sequence=now["sequence"], action=action,
            note="核对结果", checked=[0] if action == "submit" else []))

    async def event(number, sha, conclusion="success", attempt=1, branch="main", valid=True):
        repo = dict(full_name="test/repo")
        run = dict(id=100 + number, run_number=number, run_attempt=attempt, head_sha=sha * 40, status="completed",
                   workflow_id=22, head_branch=branch, head_repository=repo, event="push", conclusion=conclusion)
        body = json.dumps(dict(repository=repo, action="completed", workflow_run=run)).encode()
        digest = hmac.new(b"ci-test", body, hashlib.sha256).hexdigest()
        return await client.post("/api/webhooks/github", content=body, headers={
            "X-GitHub-Event": "workflow_run", "X-Hub-Signature-256": "sha256=" + (digest if valid else "bad")})

    assert (await handoff("tester", "submit")).status_code == 409
    assert (await event(2, "a", valid=False)).status_code == 403
    assert (await event(2, "a", branch="other")).json()["status"] == "ignored"
    assert (await event(2, "a")).json()["status"] == "accepted"
    assert (await event(2, "a")).json()["status"] == "ignored"
    assert (await event(1, "b")).json()["status"] == "ignored"
    assert "a" * 40 in (await handoff("tester", "submit")).json()["events"][0]["reference"]
    assert (await handoff("product", "accept")).status_code == 201
    await event(3, "b", "failure")
    assert (await client.get(path, headers=p["tester"])).json()["status"] == "stale"
    assert (await handoff("tester", "submit")).status_code == 409
    gate = (await client.get("/api/requirements/" + p["rid"] + "/pipeline/gate", headers=p["product"])).json()
    assert "github_actions" in [v["name"] for v in gate["blockers"]]
    await event(3, "b", attempt=2)
    assert (await handoff("tester", "submit")).status_code == 201
    await client.delete(p["share"], headers=p["product"])
    now = (await client.get(path, headers=p["tester"])).json()
    assert now["ci"] is None and now["status"] == "stale"


async def test_knowledge_versions_and_scope(client, team, monkeypatch):
    p, base = team, team["path"]
    monkeypatch.setattr(settings, "LLM_API_KEY", "")
    note = dict(kind="decision", title="分页限制", body="每页 10 条")
    await client.post(base + "/notes", headers=p["product"], json=note)
    nid = (await client.get(base, headers=p["product"])).json()["notes"][0]["id"]
    url = base + "/notes/" + nid
    note.update(version=1, body="每页 20 条")
    assert (await client.put(url, headers=p["product"], json=note)).status_code == 200
    assert (await client.put(url, headers=p["product"], json=note)).status_code == 409
    history = await client.get(url + "/history", headers=p["tester"])
    assert history.json()[0]["body"] == "每页 10 条"
    query = dict(query="分页限制是多少")
    result = (await client.post(base + "/knowledge", json=query, headers=p["tester"])).json()
    assert result["sources"][0]["body"] == note["body"]
    past = (await client.post(base + "/knowledge", json=dict(query="10", include_history=True),
                              headers=p["tester"])).json()
    assert past["sources"][0]["superseded_version"] == 1
    assert (await client.post(base + "/knowledge", json=query, headers=p["admin"])).status_code == 404
    query.update(use_ai=True)
    assert (await client.post(base + "/knowledge", json=query, headers=p["tester"])).status_code == 403
    assert (await client.post(base + "/knowledge", json=query, headers=p["lead"])).json()["fallback"]


async def test_parallel_checkpoints(client, team, monkeypatch):
    p, base = team, team["path"]
    monkeypatch.setattr(settings, "LLM_API_KEY", "")
    await client.post(p["share"], headers=p["product"])
    rid2 = (await client.post("/api/requirements", headers=p["product"], json={"title": "第二条"})).json()["id"]
    await client.post(base + "/requirements/" + rid2, headers=p["product"])
    url = base + "/jobs"
    body = {"requirements": [p["rid"], rid2]}
    assert (await client.post(url, headers=p["lead"], json=body)).status_code == 403
    generate = project_jobs.generate
    wait, ready = asyncio.Event(), asyncio.Event()
    arrived = set()

    async def hold(db, uid, data, step, previous):
        if step == 1:
            arrived.add(data["title"])
            if len(arrived) == 2:
                ready.set()
            await wait.wait()
        return await generate(db, uid, data, step, previous)

    monkeypatch.setattr(project_jobs, "generate", hold)
    response = await client.post(url, headers=p["product"], json=body)
    assert response.status_code == 202
    jid = response.json()["ids"][0]
    try:
        await asyncio.wait_for(ready.wait(), timeout=15)
        assert (await client.post(f"{url}/{jid}/pause", headers=p["product"])).status_code == 200
    finally:
        wait.set()
        await project_jobs.drain()
    items = (await client.get(url, headers=p["product"])).json()
    assert sorted(x["checkpoint"] for x in items) == [1, 3]
    assert not (await client.get(url, headers=p["lead"])).json()
    assert (await client.post(f"{url}/{jid}/resume", headers=p["product"])).status_code == 200
    await project_jobs.drain()
    for row in (await client.get(url, headers=p["product"])).json():
        assert row["status"] == "completed" and len(row["outputs"]) == 3
        assert row["outputs"][-1]["step"] == "回归计划" and row["outputs"][-1]["fallback"]


async def test_robot_previews_no_network(client, team, monkeypatch):
    p, base = team, team["path"]
    cfg = dict(feishu="https://open.feishu.cn/open-apis/bot/v2/hook/test",
               dingtalk="https://oapi.dingtalk.com/robot/send?access_token=test",
               wecom="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test")
    monkeypatch.setattr(settings, "PROJECT_CONNECTIONS", {base.split("/")[-1]: cfg})
    called = []

    async def fake(self, url, **kwargs):
        data = kwargs["json"]
        called.append(data)
        assert "项目业务说明" not in str(data)
        return httpx.Response(200, json={"code": 0, "errcode": 0})

    post = client.post
    monkeypatch.setattr(httpx.AsyncClient, "post", fake)
    url = base + "/broadcast"
    await post(p["share"], headers=p["product"])
    for key in cfg:
        payload = {"channel": key}
        assert (await post(url, headers=p["product"], json=payload)).status_code == 403
        preview = (await post(url, headers=p["lead"], json=payload)).json()
        assert "https://" not in str(preview)
        payload["confirm"] = "x" * 64
        assert (await post(url, headers=p["lead"], json=payload)).status_code == 409
        payload["confirm"] = preview["digest"]
        assert (await post(url, headers=p["lead"], json=payload)).status_code == 200
    assert len(called) == 3 and "msg_type" in called[0] and "msgtype" in called[-1]


async def test_runner_limits_and_disabled(monkeypatch):
    monkeypatch.setattr(settings, "SANDBOX_MODE", "disabled")
    assert (await run_tdd_suite("test", "impl", user_id=None)).mode == "blocked"
    monkeypatch.setattr(settings, "SANDBOX_MODE", "local")
    monkeypatch.setattr(settings, "ENVIRONMENT", "test")
    res = await run_sandbox_code("print('x'*80000)", user_id=None)
    assert not res.ok and "64 KiB" in res.output
    monkeypatch.setattr(settings, "SANDBOX_MODE", "docker")
    commands = []

    async def missing(*cmd, **kwargs):
        commands.append(cmd)
        raise FileNotFoundError

    monkeypatch.setattr(asyncio, "create_subprocess_exec", missing)
    result = await python_runner.execute("print(1)", 5)
    assert result.blocked and len(commands) == 1
    assert {"--network=none", "--read-only", "--memory=128m", "--pids-limit=32", "--cpus=0.5"} <= set(commands[0])


async def test_worker_relay_uses_claim_and_cleanup(test_engine, monkeypatch):
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import async_sessionmaker
    from app.models import SandboxRequest
    from app.services import sandbox_queue

    factory = async_sessionmaker(test_engine, expire_on_commit=False)
    monkeypatch.setattr(settings, "SANDBOX_MODE", "local")
    with pytest.raises(RuntimeError):
        await sandbox_queue.run_one(factory)
    monkeypatch.setattr(settings, "SANDBOX_MODE", "docker")
    seen = []

    async def fake(source, timeout):
        seen.append((source, timeout))
        return python_runner.Execution(0, "validated")

    monkeypatch.setattr(python_runner, "execute", fake)
    task = asyncio.create_task(sandbox_queue.enqueue(factory, "print(7)", 5))
    for _ in range(25):
        await asyncio.sleep(0.05)
        if await sandbox_queue.run_one(factory):
            break
    assert not await sandbox_queue.run_one(factory)
    result = await task
    assert result.text == "validated" and seen == [("print(7)", 5)]
    async with factory() as db:
        assert await db.scalar(select(SandboxRequest)) is None


async def test_job_lease_recovery(client, team, db_session, test_engine):
    from datetime import timedelta
    from sqlalchemy.ext.asyncio import async_sessionmaker
    from app.db.base import utcnow
    from app.models import ProjectJob

    await client.post(team["share"], headers=team["product"])
    factory = async_sessionmaker(test_engine, expire_on_commit=False)
    finished = [{"step": "验收用例", "items": []}]
    jobs = [ProjectJob(project_id=UUID(team["path"].split("/")[-1]), requirement_id=UUID(team["rid"]),
                       author_id=UUID(team["product_id"]), status=status, fingerprint="input",
                       checkpoint=1, outputs=finished, lease=status, updated_at=utcnow() - timedelta(seconds=120))
            for status in ("queued", "running")]
    db_session.add_all(jobs)
    await db_session.commit()
    await project_jobs.heartbeat(factory, ["queued"])
    for job in jobs:
        await db_session.refresh(job)
    assert jobs[0].status == "queued" and jobs[1].status == "paused"
    assert jobs[1].checkpoint == 1 and jobs[1].outputs == finished and jobs[1].lease is None
    await project_jobs.heartbeat(factory, ["queued"], stopping=True)
    await db_session.refresh(jobs[0])
    assert jobs[0].status == "paused" and jobs[0].lease is None


async def test_ci_live_verification(monkeypatch):
    from types import SimpleNamespace
    from app.services.team_ci import verify_live

    cfg = dict(repo="org/repo", branch="release/1", workflow_id=42)
    build = SimpleNamespace(sha="a" * 40, attempt=1, run_id=1)
    head = {"commit": {"sha": build.sha}}
    run = dict(id=1, workflow_id=42, run_attempt=1, run_number=1, head_repository=dict(full_name="org/repo"),
               head_sha=build.sha, head_branch=cfg["branch"], status="completed", conclusion="success", event="push")

    async def fake(self, url, **kwargs):
        if "/branches/" in url:
            assert url.endswith("/branches/release%2F1")
            return httpx.Response(200, request=httpx.Request("GET", url), json=head)
        assert url.endswith("/actions/workflows/42/runs") and kwargs["params"]["event"] == "push"
        return httpx.Response(200, request=httpx.Request("GET", url), json={"workflow_runs": [run]})

    monkeypatch.setattr(settings, "GITHUB_TOKEN", "fixture")
    monkeypatch.setattr(httpx.AsyncClient, "get", fake)
    assert await verify_live(cfg, build) is None
    run["run_attempt"] = 2
    assert await verify_live(cfg, build)
    run["run_attempt"] = 1
    head["commit"]["sha"] = "b" * 40
    assert await verify_live(cfg, build)
    head.clear()
    assert await verify_live(cfg, build)
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    assert await verify_live(cfg, build)


async def test_rerun_invalidates_success_and_rejects_late_output(client, team, db_session, monkeypatch):
    from app.api.routes import workflow
    from app.services.sandbox_service import TDDSuiteResult

    task = RequirementTask(owner_id=UUID(team["product_id"]), requirement_id=UUID(team["rid"]),
                           title="重新验证", language="python", assignee_id=UUID(team["tester_id"]),
                           status="completed", test_code="assert f() == 1", implementation_code="def f(): return 1",
                           last_test_status="passed", last_test_mode="sandbox", last_coverage_percent=100)
    db_session.add(task)
    await db_session.commit()
    url = f"/api/requirements/tasks/{task.id}/run-tests"
    monkeypatch.setattr(settings, "SANDBOX_MODE", "disabled")
    assert (await client.post(url, headers=team["product"])).status_code == 503
    await db_session.refresh(task)
    assert task.last_test_status == "not_run" and task.last_test_mode == "blocked"
    assert task.last_coverage_percent is None and task.status != "completed"
    gate = (await client.get("/api/requirements/" + team["rid"] + "/pipeline/gate", headers=team["product"])).json()
    assert "runner" in [value["name"] for value in gate["blockers"]]

    async def late(*args, **kwargs):
        await db_session.refresh(task)
        task.evidence_version = "new-input"
        await db_session.commit()
        return TDDSuiteResult(mode="executed", status="passed", output="late", duration_ms=2)

    monkeypatch.setattr(workflow, "run_tdd_suite", late)
    assert (await client.post(url, headers=team["product"])).status_code == 409
    await db_session.refresh(task)
    assert task.evidence_version == "new-input" and task.last_test_mode == "blocked"

    async def fresh(*args, **kwargs):
        return TDDSuiteResult(mode="executed", status="passed", output="fresh", duration_ms=2, coverage_percent=87)

    monkeypatch.setattr(workflow, "run_tdd_suite", fresh)
    assert (await client.post(url, headers=team["product"])).status_code == 200
    await db_session.refresh(task)
    assert task.last_test_status == "passed" and task.status == "completed"
    assert task.last_test_mode == "sandbox" and task.last_coverage_percent == 87


async def test_failed_job_must_reacquire_capacity(client, team, db_session, monkeypatch):
    from app.models import ProjectJob

    monkeypatch.setattr(settings, "LLM_API_KEY", "")
    pid = UUID(team["path"].split("/")[-1])
    uid = UUID(team["product_id"])
    rid = UUID(team["rid"])
    await client.post(team["share"], headers=team["product"])
    fingerprint, _ = await project_jobs.inputs(db_session, pid, rid, uid)
    failed = ProjectJob(project_id=pid, author_id=uid, requirement_id=rid, status="failed", fingerprint=fingerprint)
    paused = []
    for n in range(10):
        response = await client.post("/api/requirements", headers=team["product"], json={"title": f"需求 {n}"})
        item = response.json()["id"]
        assert (await client.post(team["path"] + "/requirements/" + item, headers=team["product"])).status_code == 201
        paused.append(ProjectJob(project_id=pid, author_id=uid, requirement_id=UUID(item), status="paused",
                                 fingerprint="reserved"))
    db_session.add_all([failed, *paused])
    await db_session.commit()
    url = team["path"] + "/jobs/"
    assert (await client.post(f"{url}{failed.id}/resume", headers=team["product"])).status_code == 409
    assert (await client.post(f"{url}{paused[0].id}/cancel", headers=team["product"])).status_code == 200
    assert (await client.post(f"{url}{failed.id}/resume", headers=team["product"])).status_code == 200
    await project_jobs.drain()
    await db_session.refresh(failed)
    assert failed.status == "completed"


async def test_finished_draft_rechecks_current_inputs(client, team, db_session, monkeypatch):
    from app.models import Requirement

    monkeypatch.setattr(settings, "LLM_API_KEY", "")
    await client.post(team["share"], headers=team["product"])
    url = team["path"] + "/jobs"
    rid, uid = UUID(team["rid"]), UUID(team["product_id"])
    task = RequirementTask(owner_id=uid, requirement_id=rid, title="分页", acceptance_criteria=["每页 20 条"])
    db_session.add(task)
    await db_session.commit()

    async def generate():
        resp = await client.post(url, headers=team["product"], json={"requirements": [str(rid)]})
        assert resp.status_code == 202
        await project_jobs.drain()
        return resp.json()["ids"][0]

    async def drafts():
        return {j["id"]: j for j in (await client.get(url, headers=team["product"])).json()}

    first = await generate()
    original = (await drafts())[first]
    assert not original["source_changed"] and original["status"] == "completed"
    task.evidence_version = "another-ci-run"
    await db_session.commit()
    assert (await drafts())[first]["source_changed"]
    latest = await generate()
    current = await drafts()
    assert current[first]["source_changed"] and not current[latest]["source_changed"]
    assert current[first]["outputs"] == original["outputs"]
    await client.put(team["path"] + "/archive?enabled=true", headers=team["lead"])
    assert not (await drafts())[latest]["source_changed"]
    requirement = await db_session.get(Requirement, rid)
    requirement.description = "改为每页 50 条"
    await db_session.commit()
    assert (await drafts())[latest]["source_changed"]
    assert not (await client.get(url, headers=team["tester"])).json()
