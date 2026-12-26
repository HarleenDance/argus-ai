"""CI runs these checks in real disposable Docker containers."""

import os
import pytest
from app.services import lab, mutation

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(os.getenv("ARGUS_DOCKER_CHECK") != "1", reason="Docker integration job only"),
]


async def test_contract_and_boundary():
    p = lab.Probe(
        repo="example",
        function="avg",
        source="def avg(xs): return sum(xs)/len(xs)",
        cases=[dict(args=[[]], expected=0), dict(args=[[1, 3]], expected=2)],
    )
    assert (await lab.suite(None, p.source, lab.test_source(p)))["status"] == "failed"
    m = mutation.Mutation(
        repo="example",
        source="def adult(x): return x>=18",
        tests="from solution import adult\ndef test_adult(): assert adult(22)",
    )
    assert (await mutation.run(None, m))["score"] == 0
    m.tests += "\ndef test_boundary(): assert adult(18)"
    assert (await mutation.run(None, m))["score"] == 1


async def test_multi_file_repair():
    from app.services.batch_fix import check

    old = {
        "maths.py": "def avg(xs): return sum(xs)/len(xs)",
        "service.py": "from maths import avg\ndef summary(xs):return avg(xs)",
        "test_avg.py": "from service import summary\ndef test_avg(): assert summary([2,4])==3",
    }
    new = {
        **old,
        "maths.py": "def avg(xs): return sum(xs)/len(xs) if xs else 0",
        "test_avg.py": old["test_avg.py"] + "\ndef test_empty(): assert summary([])==0",
    }
    ok, steps = await check(old, new)
    assert ok, steps
