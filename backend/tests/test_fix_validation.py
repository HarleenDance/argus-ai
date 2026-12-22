import pytest
from fastapi import HTTPException
from app.core.config import settings
from app.services.fix_validation import ValidationInput, run_pair

BASE = "def total(x):\n    return x[0]"
PATCH = "def total(x):\n    return x[0] if x else 0"
INPUT = ValidationInput(
    action="verify",
    regression="from solution import total\ndef test_empty(): assert total([])==0",
    existing="from solution import total\ndef test_one(): assert total([2])==2",
)


@pytest.mark.asyncio
async def test_gate_forbids_host_and_checks_both_versions(monkeypatch):
    monkeypatch.setattr(settings, "SANDBOX_MODE", "local")
    with pytest.raises(HTTPException):
        await run_pair(BASE, PATCH, INPUT, None)
    # Only the bundled fixtures below execute in the existing local test runner.
    monkeypatch.setattr(
        "app.services.fix_validation.python_runner", type("Runner", (), {"mode": lambda: "docker"})
    )
    with pytest.raises(HTTPException):
        await run_pair(
            BASE, PATCH, INPUT.model_copy(update={"existing": "assert True\ndef test_noop(): pass"}), None
        )
    result = await run_pair(BASE, PATCH, INPUT, None)
    assert result["state"] == "verified", result
    assert (await run_pair(PATCH, PATCH, INPUT, None))["state"] == "before_failed"
    assert (await run_pair(BASE, BASE, INPUT, None))["state"] == "after_failed"
    assert (await run_pair(BASE, "def total(x): return 0", INPUT, None))["state"] == "regression_failed"
