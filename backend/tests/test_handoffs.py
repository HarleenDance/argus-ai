"""Acceptance is per assignment and version, independent from manually completing a task."""

from uuid import UUID

import pytest
from sqlalchemy import select

from app.core.config import settings
from app.models import Notification, RequirementTask, WorkspaceFile
from app.services.review_runner import drain_review_tasks
from tests.conftest import auth_headers, register_user


@pytest.fixture
async def pair(client, db_session):
    users = {}
    for name in ("admin", "owner", "worker", "next"):
        result = (await register_user(client, name, f"{name}@example.com", "DemoPass123")).json()
        users[name] = auth_headers(result["access_token"])
        users[name + "_id"] = UUID(result["user"]["id"])
    req = (await client.post("/api/requirements", headers=users["owner"],
                             json={"title": "分页", "description": "父级内容不共享"})).json()
    task = RequirementTask(owner_id=users["owner_id"], requirement_id=UUID(req["id"]), title="边界",
                           acceptance_criteria=["缺省取 20", "上限 100"], description="检查参数",
                           implementation_code="x = 1", test_code="assert x == 1",
                           last_test_status="passed", last_test_mode="sandbox", last_coverage_percent=100)
    db_session.add(task)
    await db_session.commit()
    tid = str(task.id)
    users.update(path="/api/handoffs/" + tid, task="/api/requirements/tasks/" + tid, tid=tid)
    assigned = await client.patch(users["task"], headers=users["owner"], json={"assignee_username": "worker"})
    assert assigned.status_code == 200
    return users


async def send(client, pair, who, action, **fields):
    current = (await client.get(pair["path"], headers=pair[who])).json()
    data = dict(sequence=current["sequence"], version=current["version"], action=action, note="复验结论")
    if action == "submit":
        data.update(checked=[0, 1], reference="CI #42 / abc123")
    return await client.post(pair["path"] + "/events", headers=pair[who], json={**data, **fields})


async def test_distinct_roles_checklist_and_history(client, db_session, pair):
    p = pair
    board = (await client.get("/api/handoffs?role=assignee&q=分页", headers=p["worker"])).json()
    assert board["total"] == 1 and board["counts"] == {"pending": 1}
    assert board["items"][0]["test_mode"] == "sandbox"
    for who in ("next", "admin"):
        assert (await client.get(p["path"], headers=p[who])).status_code == 404
        assert (await client.get("/api/handoffs?view=admin", headers=p[who])).json()["total"] == 0
    assert (await client.get("/api/handoffs")).status_code == 401
    assert (await client.get("/api/handoffs?q=%00", headers=p["worker"])).status_code == 422
    assert (await send(client, p, "owner", "submit")).status_code == 403
    assert (await send(client, p, "worker", "submit", note="  ")).status_code == 422
    assert (await send(client, p, "worker", "submit", checked=[0, 0])).status_code == 422
    assert (await send(client, p, "worker", "submit", reference="")).status_code == 422
    assert (await send(client, p, "worker", "blocked")).status_code == 201
    assert (await send(client, p, "owner", "accept")).status_code == 409
    assert (await send(client, p, "worker", "submit", sequence=0)).status_code == 409
    assert (await send(client, p, "worker", "submit")).status_code == 201
    assert (await send(client, p, "worker", "accept")).status_code == 403
    assert (await send(client, p, "owner", "return")).status_code == 201
    assert (await send(client, p, "worker", "submit")).status_code == 201
    accepted = (await send(client, p, "owner", "accept")).json()
    assert accepted["status"] == "accept" and accepted["sequence"] == 5
    assert accepted["events"][1]["criteria"] == ["缺省取 20", "上限 100"]
    assert "父级内容不共享" not in str(accepted) and "implementation_code" not in accepted
    assert (await client.get("/api/handoffs?role=owner&state=accept", headers=p["owner"])).json()["total"] == 1
    assert (await client.get("/api/handoffs?state=blocked", headers=p["owner"])).json()["total"] == 0
    notifications = (await db_session.scalars(select(Notification).where(Notification.source == "handoff"))).all()
    assert len(notifications) == 6


async def test_round_and_personal_scope(client, pair):
    p = pair
    assert (await send(client, p, "worker", "submit")).status_code == 201
    assert (await client.patch(p["task"], headers=p["worker"], json={"assignee_username": "next"})).status_code == 403
    for name in ("next", "worker", "owner"):
        assert (await client.patch(p["task"], headers=p["owner"], json={"assignee_username": name})).status_code == 200
        item = (await client.get(p["path"], headers=p[name])).json()
        assert item["events"] == [] and item["status"] == ("self" if name == "owner" else "pending")
        if name == "next":
            assert (await client.get(p["path"], headers=p["worker"])).status_code == 404
    assert (await send(client, p, "owner", "submit")).status_code == 409


async def test_tdd_change_requires_new_evidence(client, db_session, pair, monkeypatch):
    monkeypatch.setattr(settings, "LLM_API_KEY", "")
    p = pair
    assert (await send(client, p, "worker", "submit")).status_code == 201
    proof = (await send(client, p, "owner", "accept")).json()
    gate_url = f"/api/requirements/{proof['requirement_id']}/pipeline/gate"
    gate = (await client.get(gate_url, headers=p["owner"])).json()
    assert next(c for c in gate["checks"] if c["name"] == "handoffs")["status"] == "pass"
    assert not any(c["name"] == "execution" for c in gate["checks"])
    res = await client.post(gate_url.replace("/gate", "/submit-review"), headers=p["owner"])
    assert res.status_code == 200
    await drain_review_tasks()
    gate = (await client.get(gate_url, headers=p["owner"])).json()
    assert not any(c["name"] == "review_snapshot" for c in gate["checks"])
    file = WorkspaceFile(owner_id=p["owner_id"], task_id=UUID(p["tid"]), source_type="tdd_impl",
                         filename="x.py", content="x = 1")
    db_session.add(file)
    await db_session.commit()
    url = f"/api/workspace/files/{file.id}"
    await client.put(url, headers=p["owner"], json={"content": "x = 1"})
    assert (await client.get(p["path"], headers=p["worker"])).json()["status"] == "accept"
    await client.put(url, headers=p["owner"], json={"content": "x = 2"})
    latest = (await client.get(p["path"], headers=p["worker"])).json()
    assert latest["status"] == "stale" and latest["events"][0]["current"] is False
    assert latest["coverage"] is None and latest["test_status"] == "not_run"
    gate = (await client.get(gate_url, headers=p["owner"])).json()
    check = next(c for c in gate["checks"] if c["name"] == "handoffs")
    assert {"execution", "review_snapshot"} <= {c["name"] for c in gate["checks"] if c["status"] == "warn"}
    assert check["status"] == "warn" and "1 个待复验" in check["detail"]
    assert "CI #42" not in str(gate)
    assert (await send(client, p, "owner", "accept")).status_code == 409
    assert (await send(client, p, "worker", "submit", version=proof["version"])).status_code == 409
    assert (await send(client, p, "worker", "submit")).status_code == 201
    refreshed = await client.post(p["task"] + "/run-tests", headers=p["owner"])
    assert refreshed.status_code == 200
    assert (await client.get(p["path"], headers=p["owner"])).json()["status"] == "stale"

