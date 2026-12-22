import uuid
import pytest
from fastapi import HTTPException
from app.models.review import Review
from app.services import routing
from app.schemas.review import ReviewCreateRequest
from .test_routing import provider, diff
from .conftest import register_user


@pytest.mark.asyncio
async def test_replay_equal_input_owner_and_snapshot(client, db_session, monkeypatch):
    reg = await register_user(client, "replaytester", "replay@example.com", "Password123!")
    owner = uuid.UUID(reg.json()["user"]["id"])
    original = Review(
        title="test",
        raw_diff=diff,
        owner_id=owner,
        repo_name="my/demo",
        status="completed",
        model_used="first",
    )
    db_session.add(original)
    await db_session.flush()
    req = ReviewCreateRequest(replay_of=original.id, primary_provider_id=uuid.uuid4(), raw_diff=diff)

    async def lookup(*args):
        return provider("second", 2)

    monkeypatch.setattr(routing, "verifier", lookup)
    with pytest.raises(HTTPException):
        await routing.replay(db_session, uuid.uuid4(), req)
    data = await routing.replay(db_session, owner, req)
    assert data["baseline"]["model"] == "first" and data["route"]["model"] == "second"
    assert req.repo_name == "my/demo" and data["baseline"]["id"] == str(original.id)
    req.raw_diff += "x"
    with pytest.raises(HTTPException):
        await routing.replay(db_session, owner, req)
