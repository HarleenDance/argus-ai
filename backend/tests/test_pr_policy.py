import json
import uuid
from unittest.mock import AsyncMock
from fastapi import HTTPException
import pytest

from app.services import pr_policy, github_service, verification
from app.core.config import settings
from .test_github_webhook import _sign
from .conftest import register_user
from app.models.review import Review


def configure(monkeypatch, owner):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "fixture")
    monkeypatch.setattr(settings, "GITHUB_WEBHOOK_SECRET", "private-fixture")
    route = {"owner": owner, "verification": {"provider_id": str(uuid.uuid4())}}
    monkeypatch.setattr(settings, "PR_REVIEW_ROUTES", json.dumps({"org/demo": route}))


def test_binding(monkeypatch):
    configure(monkeypatch, str(uuid.uuid4()))
    assert pr_policy.binding("OTHER/demo", "a" * 40) is None
    assert not pr_policy.binding("Org/demo", "b" * 40).post_comment
    with pytest.raises(HTTPException):
        pr_policy.binding("org/demo", "no")
    assert "人工" in pr_policy.summary("b" * 40, [], {}, True, False)


@pytest.mark.asyncio
async def test_pr_changed_during_fetch_and_proper_owner(client, db_session, monkeypatch):
    reg = await register_user(client, "prtester", "pr@example.com", "Password123!")
    owner = reg.json()["user"]["id"]
    configure(monkeypatch, owner)
    monkeypatch.setattr(verification, "prepare_options", AsyncMock(return_value={"sample_percent": 10}))
    monkeypatch.setattr(pr_policy, "current", AsyncMock(side_effect=[True, False, True, True]))
    monkeypatch.setattr(github_service, "fetch_pr_diff", AsyncMock(return_value="modified"))
    launched = []
    monkeypatch.setattr("app.api.routes.webhooks.launch_review_task", lambda *a, **kw: launched.append(kw))
    body = json.dumps(
        {
            "action": "opened",
            "repository": {"full_name": "org/demo"},
            "pull_request": {"number": 1, "title": "abc", "head": {"sha": "b" * 40, "ref": "main"}},
        }
    ).encode()

    async def send():
        return await client.post(
            "/api/webhooks/github",
            content=body,
            headers={
                "X-GitHub-Event": "pull_request",
                "X-Hub-Signature-256": _sign(body, settings.GITHUB_WEBHOOK_SECRET),
            },
        )

    assert (await send()).status_code == 409
    response = await send()
    assert response.status_code == 202, response.text
    row = await db_session.get(Review, uuid.UUID(response.json()["review_id"]))
    assert str(row.owner_id) == owner and row.verification_options["sample_percent"] == 10
    assert (await send()).status_code == 202 and len(launched) == 1
    assert not launched[0]["post_github_comment"]
