import uuid
import pytest
from fastapi import HTTPException
from app.services import routing
from app.llm.client import ProviderOverride


def provider(model, price):
    return ProviderOverride(model, "https://example.com", "", model, price, price)


diff = "--- a/x.py\n+++ b/x.py\n@@ -1 +1 @@\n-x\n+y"


def test_complexity_and_missing_prices():
    a, b = provider("a", 1), provider("b", 5)
    assert routing.decide(diff, a, b)["role"] == "economy"
    assert routing.decide(diff.replace("+y", "+payment"), a, b)["role"] == "complex"
    assert routing.decide(diff, b, a)["role"] == "complex"
    missing = routing.decide(diff, provider("a", 0), b)
    assert missing["role"] == "complex" and missing["economy_usd"] is None


@pytest.mark.asyncio
async def test_provider_drift_and_ownership(db_session, monkeypatch):
    key, owner = uuid.uuid4(), uuid.uuid4()
    route = routing.selected(key, provider("a", 1))
    with pytest.raises(HTTPException):
        await routing.resolve(db_session, owner, route)

    async def edited(*args):
        return provider("b", 1)

    monkeypatch.setattr(routing, "verifier", edited)
    with pytest.raises(HTTPException) as err:
        await routing.resolve(db_session, owner, route)
    assert err.value.status_code == 409
