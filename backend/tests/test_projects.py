"""Project permissions, team projections and aggregate-only meeting assistance."""

from datetime import date
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import settings
from app.models import HandoffEvent, LLMUsageLog, RequirementTask, Review, ReviewIssue
from app.services.backup_service import build_backup_payload
from app.services.project_service import Advice, llm
from tests.conftest import auth_headers, register_user


@pytest.fixture
async def team(client):
    users = {}
    for username in ("admin", "lead", "product", "tester"):
        response = await register_user(client, username, username + "@example.com", "DemoPass123")
        result = response.json()
        users[username] = auth_headers(result["access_token"])
        users[username + "_id"] = result["user"]["id"]
    project = await client.post("/api/projects", headers=users["lead"], json={"name": "研发一组"})
    path = "/api/projects/" + project.json()["id"]
    for username, role in [("product", "editor"), ("tester", "viewer")]:
        result = await client.post(path + "/members", headers=users["lead"], json=dict(username=username, role=role))
        assert result.status_code == 201
    req = await client.post("/api/requirements", headers=users["product"],
                            json=dict(title="分页", description="项目业务说明"))
    rid = req.json()["id"]
    users.update(path=path, share=path + "/requirements/" + rid, rid=rid, members=path + "/members/")
    return users


async def test_no_implicit_admin_or_personal_access(client, team):
    p = team
    assert (await client.get(p["path"])).status_code == 401
    assert (await client.get("/api/projects?view=admin", headers=p["admin"])).json() == []
    assert (await client.get(p["path"] + "?view=admin", headers=p["admin"])).status_code == 404
    assert (await client.post(p["share"], headers=p["lead"])).status_code == 404
    assert (await client.post(p["share"], headers=p["tester"])).status_code == 403
    assert (await client.get(p["path"], headers=p["tester"])).json()["items"] == []
    assert (await client.post(p["share"], headers=p["product"])).status_code == 201
    assert (await client.post(p["share"], headers=p["product"])).status_code == 409
    card = (await client.get("/api/projects", headers=p["tester"])).json()[0]
    assert (card["members"], card["shared"], card["role"]) == (3, 1, "viewer")
    info = (await client.get(p["path"], headers=p["tester"])).json()
    assert info["items"][0]["description"] == "项目业务说明"
    assert info["agenda"][0]["label"] == "待拆解"
    assert "example.com" not in str(info)
    assert (await client.get("/api/requirements/" + p["rid"], headers=p["tester"])).status_code in (403, 404)
    assert (await client.delete(p["share"], headers=p["tester"])).status_code == 403
    assert (await client.delete(p["share"], headers=p["product"])).status_code == 200
    assert not (await client.get(p["path"], headers=p["tester"])).json()["items"]


async def test_removal_downgrade_and_transfer(client, team):
    p = team
    lead, product = p["lead"], p["product"]
    target = p["members"] + p["product_id"]
    assert (await client.delete(p["members"] + p["lead_id"], headers=lead)).status_code == 409
    assert (await client.delete(target, headers=p["tester"])).status_code == 403
    assert (await client.post(p["share"], headers=product)).status_code == 201
    assert (await client.delete(target, headers=lead)).status_code == 200
    assert (await client.get(p["path"], headers=product)).status_code == 404
    assert (await client.post(p["share"], headers=product)).status_code == 404
    assert (await client.get(p["path"], headers=lead)).json()["items"] == []
    await client.post(p["path"] + "/members", headers=lead, json=dict(username="product", role="editor"))
    assert (await client.get(p["path"], headers=product)).json()["items"] == []
    assert (await client.post(p["share"], headers=product)).status_code == 201
    assert (await client.patch(target, headers=lead, json={"role": "viewer"})).status_code == 200
    assert (await client.get(p["path"], headers=lead)).json()["items"] == []
    transfer = p["path"] + "/transfer/" + p["product_id"]
    assert (await client.post(transfer, headers=lead)).status_code == 409
    await client.patch(target, headers=lead, json={"role": "editor"})
    assert (await client.post(transfer, headers=lead)).status_code == 200
    assert (await client.get(p["path"], headers=product)).json()["role"] == "owner"
    assert (await client.delete(target, headers=lead)).status_code == 403
    assert (await client.delete(p["members"] + p["lead_id"], headers=lead)).status_code == 200
    assert (await client.get("/api/requirements/" + p["rid"], headers=product)).status_code == 200


async def test_notes_isolation_and_backup(client, team, test_engine):
    p = team
    notes = p["path"] + "/notes"
    data = dict(kind="standard", title="分页参数", body="默认每页二十条")
    assert (await client.post(notes, headers=p["tester"], json=data)).status_code == 403
    for bad in ("  ", "hi\x00"):
        assert (await client.post(notes, headers=p["product"], json={**data, "body": bad})).status_code == 422
    assert (await client.post(notes, headers=p["product"], json=data)).status_code == 201
    record = (await client.get(p["path"], headers=p["tester"])).json()["notes"][0]
    other = (await client.post("/api/projects", headers=p["lead"], json={"name": "其他"})).json()["id"]
    assert (await client.delete(f"/api/projects/{other}/notes/" + record["id"], headers=p["lead"])).status_code == 404
    await client.post(p["share"], headers=p["product"])
    backup = await build_backup_payload(async_sessionmaker(test_engine))
    assert [len(backup[k]) for k in ("team_projects", "project_members", "project_requirements", "project_notes")] == [2, 4, 1, 1]
    await client.delete(p["members"] + p["product_id"], headers=p["product"])
    assert (await client.get(p["path"], headers=p["lead"])).json()["notes"][0]["author"] == "原项目成员"
    assert (await client.delete(notes + "/" + record["id"], headers=p["lead"])).status_code == 200


async def test_brief_scope_and_current_evidence(client, db_session, team):
    p = team
    await client.post(p["share"], headers=p["product"])
    owner, rid = UUID(p["product_id"]), UUID(p["rid"])
    task = RequirementTask(requirement_id=rid, title="上限校验", owner_id=owner, assignee_id=UUID(p["lead_id"]),
                           due_date=date(2001, 1, 1), status="completed", last_test_status="passed",
                           last_test_mode="static_fallback", acceptance_criteria=["最多一百条"],
                           implementation_code="private code", last_test_output="private log")
    review = Review(requirement_id=rid, owner_id=owner, title="private review", raw_diff="private diff", status="completed",
                    verdict="request_changes", is_fallback=True, manual_review_comment="private comment")
    db_session.add_all([task, review])
    await db_session.flush()
    db_session.add_all([
        ReviewIssue(review_id=review.id, title="private issue", file_path="private.py", category="other", severity="high"),
        HandoffEvent(task_id=task.id, actor_id=owner, action="accept", note="private note", reference="private url",
                     sequence=1, assignment_round=0, evidence_version="initial",
                     test_status="passed", test_mode="static_fallback"),
    ])
    await db_session.commit()
    view = (await client.get(p["path"], headers=p["tester"])).json()
    assert "private" not in str(view)
    assert view["stats"] == dict(tasks=1, requirements=1, paired=1, measured=0, accepted=1)
    assert view["items"][0]["tasks"][0]["participant"] is False
    assert view["items"][0]["review"]["high"] == 1
    assert view["items"][0]["labels"] == ["高危问题未关闭", "审查需修改", "缺少实测", "降级审查"]
    task.invalidate_tests()
    await db_session.commit()
    changed = (await client.get(p["path"], headers=p["lead"])).json()
    assert changed["stats"]["accepted"] == 0
    assert {"需复验", "已逾期", "未测试"} <= set(changed["items"][0]["labels"])
    task.assignment_round += 1
    task.last_test_mode, task.last_test_status = "sandbox", "passed"
    await db_session.commit()
    fresh = (await client.get(p["path"], headers=p["tester"])).json()
    assert fresh["stats"]["measured"] == 1
    assert fresh["items"][0]["tasks"][0]["handoff"] == "pending"


async def test_advice_only_counts_and_explicit_owner(client, team, monkeypatch, db_session):
    p = team
    monkeypatch.setattr(settings, "LLM_API_KEY", "")
    await client.post(p["share"], headers=p["product"])
    url = p["path"] + "/advice"
    for role in ("product", "tester", "admin"):
        assert (await client.post(url, headers=p[role])).status_code in (403, 404)
    local = (await client.post(url, headers=p["lead"])).json()
    assert local["fallback"] and "拆解" in local["suggestions"][0]
    usage = await db_session.scalar(select(LLMUsageLog).where(LLMUsageLog.operation == "project_brief"))
    assert usage.is_fallback and str(usage.user_id) == p["lead_id"]

    async def model(**kwargs):
        import json
        assert json.loads(kwargs["messages"][1]["content"]) == {
            "requirements": 1, "tasks": 0, "paired": 0, "measured": 0, "accepted": 0, "待拆解": 1,
        }
        return SimpleNamespace(data=Advice(suggestions=["产品确认边界"]), is_fallback=False)

    monkeypatch.setattr(llm, "chat_structured", model)
    answer = (await client.post(url, headers=p["lead"])).json()
    assert not answer["fallback"] and answer["suggestions"] == ["产品确认边界"]


async def test_quota_and_cross_project_shares(client, team, monkeypatch, db_session):
    from app.models import User

    p = team
    second = (await client.post("/api/projects", headers=p["product"], json={"name": "独立项目"})).json()
    other = "/api/projects/" + second["id"]
    await client.post(p["share"], headers=p["product"])
    assert (await client.get(other, headers=p["product"])).json()["items"] == []
    assert (await client.post(other + "/requirements/" + p["rid"], headers=p["product"])).status_code == 201
    assert (await client.get(other, headers=p["lead"])).status_code == 404
    audience = "/api/projects/shared/" + p["rid"]
    assert (await client.get(audience, headers=p["admin"])).json() == []
    assert (await client.get(audience, headers=p["lead"])).json() == []
    assert sorted(row["members"] for row in (await client.get(audience, headers=p["product"])).json()) == [1, 3]
    owner = await db_session.get(User, UUID(p["lead_id"]))
    owner.monthly_token_quota = 0
    await db_session.commit()
    monkeypatch.setattr(settings, "LLM_API_KEY", "unused-test-only")
    monkeypatch.setattr(settings, "LLM_BASE_URL", "http://127.0.0.1:1")
    answer = (await client.post(p["path"] + "/advice", headers=p["lead"])).json()
    assert answer["fallback"]
    usage = await db_session.scalar(select(LLMUsageLog).where(LLMUsageLog.operation == "project_brief"))
    assert usage.status == "quota_exceeded"
    await client.delete(p["members"] + p["product_id"], headers=p["lead"])
    assert len((await client.get(other, headers=p["product"])).json()["items"]) == 1
    assert (await client.get(audience, headers=p["product"])).json() == [
        {"id": second["id"], "name": "独立项目", "members": 1},
    ]
