import pytest
from datetime import timedelta
from app.db.base import utcnow
from app.services.defects import recall
from app.models.engineering import DefectMemory
from sqlalchemy import select
from tests.conftest import auth_headers, register_user


@pytest.mark.asyncio
async def test_memory_scope_edit_and_expiration(client, db_session):
    async def login(name):
        response = await register_user(client, name, name + "@example.com", "Password123!")
        return auth_headers(response.json()["access_token"])

    a, b = await login("memory_one"), await login("memory_two")
    path = "/api/studio/memories"
    data = dict(repo="demo", path="x.py", cause="double total rounding", remedy="decimal", days=2)
    res = await client.post(path, headers=a, json=data)
    assert res.status_code == 200, res.text
    data["id"] = res.json()["id"]
    assert (await client.post(path, headers=b, json=data)).status_code == 404
    assert (await client.get(path, headers=b)).json() == []
    m = await db_session.scalar(select(DefectMemory))
    diff = "--- a/x.py\n+++ b/x.py\n@@ -1 +1 @@\n-x\n+new"
    assert await recall(db_session, m.owner_id, "demo", diff)
    assert not await recall(db_session, m.owner_id, "other", diff)
    m.expires = utcnow() - timedelta(days=1)
    await db_session.flush()
    assert not await recall(db_session, m.owner_id, "demo", diff)
