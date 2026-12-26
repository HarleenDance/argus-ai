import pytest
from fastapi import HTTPException
from app.services import lab

AVERAGE = "def average(xs):\n    return sum(xs)/len(xs)"


def probe(**kw):
    return lab.Probe(repo="demo", function="average", source=AVERAGE, **kw)


def test_counterexamples_require_contract():
    assert {"args": [[]]} in lab.local_inputs(probe())["examples"]
    with pytest.raises(HTTPException):
        lab.test_source(probe(cases=[{"args": [[]]}]))
    text = lab.test_source(
        probe(cases=[{"args": [[]], "raises": "ValueError"}, {"args": [[2, 4]], "expected": 3}])
    )
    assert "except ValueError" in text and "== 3" in text
    compile(text, "fixture", "exec")


@pytest.mark.asyncio
async def test_no_host_execution(monkeypatch):
    monkeypatch.setattr(lab.python_runner, "mode", lambda: "local")
    with pytest.raises(HTTPException):
        await lab.suite(None, AVERAGE, "pass")


@pytest.mark.asyncio
async def test_mutant_score_excludes_incomplete(monkeypatch):
    from app.services import mutation

    source = "def f(x): return x>=18 and x<80"
    assert len(list(mutation.variants(source, 8))) == 3
    statuses = iter(["passed", "inconclusive", "failed", "passed", "failed"])

    async def fake(*args):
        return dict(status=next(statuses), output="", ms=1)

    monkeypatch.setattr(lab, "suite", fake)
    p = mutation.Mutation(repo="demo", source=source, tests="def test_a(): assert True")
    result = await mutation.run(None, p)
    assert result["score"] == 0.5 and result["valid"] == 2
    assert (await mutation.run(None, p))["score"] is None


def test_delta_preserves_unresolved_and_removed():
    from app.services.incremental import select_delta

    def change(name, x):
        return f"diff --git a/{name} b/{name}\n--- a/{name}\n+++ b/{name}\n@@ -1 +1 @@\n-x\n+{x}\n"

    a, b, c = [change(k, 1) for k in "abc"]
    new = change("a", 2) + b + c
    text, meta = select_delta(a + b + c, new, ["b"])
    assert meta["skipped"] == ["c"] and "b/b" in text
    assert not select_delta(a + b + c, new, ["b"], ["c"])[1]["skipped"]
    assert not select_delta(a + b + c, a + b, [])[1]["skipped"]


@pytest.mark.asyncio
async def test_batch_preserves_baseline(monkeypatch):
    from app.services import batch_fix as b

    old = {"a.py": "old", "test_a.py": "existing"}
    new = {"a.py": "new", "test_a.py": "added"}

    async def stub(files):
        return dict(status="failed" if files["test_a.py"] == "added" and files["a.py"] == "old" else "passed")

    monkeypatch.setattr(b, "execute", stub)
    assert (await b.check(old, new))[0]
    assert not (await b.check(new, new))[0]
    with pytest.raises(HTTPException):
        b.changes(old, [b.Edit(path="../a.py", content="pass")])


def test_contract_risks_and_consumers():
    from app.services.contracts import compare, Contract

    def doc(req):
        return {
            "openapi": "3.0.1",
            "paths": {
                "/orders/{id}": {
                    "get": {
                        "responses": {"200": {}},
                        "parameters": [
                            dict(name="key", schema={"type": "string"}, required=req, **{"in": "query"})
                        ],
                    }
                }
            },
        }

    p = Contract(repo="repo", before=doc(False), after=doc(True))
    row = compare(p, {"a.ts": "fetch('/orders/1')"})["rows"][0]
    assert row["callers"] == ["a.ts:1"] and row["reason"] == "required_changed"
    p.after["paths"] = {}
    assert compare(p, {})["rows"][0]["reason"] == "endpoint_removed"
    p.after["paths"] = {"/x": {"$ref": "https://example.com/test"}}
    with pytest.raises(HTTPException):
        compare(p, {})


def test_gate_cannot_clear_missing_or_partial_evidence():
    from types import SimpleNamespace
    from app.services.gates import assess, Rules

    r = SimpleNamespace(
        is_fallback=False,
        diff_truncated=False,
        engineering={},
        verdict="approve",
        verification_trace=None,
        manual_review_status=None,
        missed_issue_at=None,
        commit_sha="a" * 40,
        raw_diff="--- a/x.py\n+++ b/x.py\n@@ -1 +1 @@\n-x\n+foo()",
        estimated_cost_usd=0,
    )
    p = Rules(repo="repo")
    records = {("probe", "x.py"): {"status": "passed"}}
    assert assess(r, [], p, {})["verdict"] == "hold"
    assert assess(r, [], p, records)["verdict"] == "eligible"
    p.blocked = ["FOO"]
    assert assess(r, [], p, records)["verdict"] == "hold"
    p.blocked = []
    r.engineering = {"delta": {"skipped": ["x"]}}
    assert assess(r, [], p, records)["verdict"] == "hold"


def test_paired_eval_filters_incomplete_and_blocks_regressions():
    from app.services.regression import summarize

    x = dict(case_id="1", confirmed=True, counts=dict(tp=1), tokens=10, estimated_usd=0, duration_ms=3)
    y = {**x, "counts": dict(fn=1), "duration_ms": 10}
    result = summarize([[x, y], [x, {**x, "is_fallback": True}]])
    assert result["excluded"] == 1 and result["decision"] == "hold"
    assert "recall" in result["regressed"] and result["candidate"]["p95_ms"] == 10


def test_incident_requires_exact_path_and_added_line():
    from types import SimpleNamespace
    from app.services.incidents import target

    r = SimpleNamespace(raw_diff="--- a/a.py\n+++ b/a.py\n@@ -1 +1,2 @@\n keep\n+fail")
    assert target(r, "a.py", 2) and not target(r, "a.py", 1) and not target(r, "b.py", 2)


@pytest.mark.asyncio
async def test_resume_each_side_once_and_detect_drift(client, db_session, monkeypatch):
    import uuid, json
    from app.services import regression as r
    from app.models.eval import EvalCase
    from .conftest import register_user

    reg = await register_user(client, "checkpointdemo", "checkpoint@example.com", "Password123!")
    owner = uuid.UUID(reg.json()["user"]["id"])
    case = EvalCase(
        owner_id=owner,
        pipeline="review",
        name="demo",
        quality="golden",
        confirmed=True,
        input_text=json.dumps(dict(repo_name="demo", diff="x")),
        expected_text="{}",
        source_id="fixture",
        source_type="test",
    )
    db_session.add(case)
    await db_session.commit()

    async def signature(*args):
        return "stable"

    calls = []

    async def evaluate(db, owner, c, p):
        calls.append(p.model)
        return dict(case_id=str(c.id), model="fixture", is_fallback=True)

    monkeypatch.setattr(r, "profile_stamp", signature)
    monkeypatch.setattr(r, "run_one", evaluate)
    p = r.Experiment(repo="demo", baseline=dict(model=uuid.uuid4()), candidate=dict(model=uuid.uuid4()))
    first = await r.start(db_session, owner, p)

    async def advance(row):
        return await r.step(db_session, owner, row["id"], row["revision"])

    second = await advance(first)
    assert second["done"] == 1
    with pytest.raises(HTTPException):
        await advance(first)
    result = await advance(second)
    assert result["result"]["excluded"] == 1 and calls == [p.baseline.model, p.candidate.model]
    stale = await r.start(db_session, owner, p)
    case.confirmed = False
    await db_session.commit()
    with pytest.raises(HTTPException):
        await advance(stale)


@pytest.mark.asyncio
async def test_metrics_window_scope_and_unknown(client, db_session):
    import uuid
    from app.services.health_trends import metrics
    from app.db.base import utcnow
    from app.models.review import Review
    from .conftest import register_user

    reg = await register_user(client, "healthdemo", "metrics@example.com", "Password123!")
    owner = uuid.UUID(reg.json()["user"]["id"])
    db_session.add(
        Review(
            owner_id=owner,
            title="Example",
            repo_name="demo",
            raw_diff="x",
            status="completed",
            completed_at=utcnow(),
            total_tokens=8,
        )
    )
    await db_session.commit()
    data = await metrics(db_session, owner, "demo", 7)
    assert data["totals"]["tokens"] == 8 and data["miss_rate"] is None and data["fix_rate"] is None
    assert not (await metrics(db_session, uuid.uuid4(), "demo", 7))["series"]


def test_repository_only_bounded_plain_source_blobs():
    from app.services.repo_import import allowed

    item = dict(path="src/code.py", type="blob", size=120, mode="100644")
    assert allowed(item)
    for delta in [dict(path="../x.py"), dict(mode="120000"), dict(size=70000), dict(path=".env")]:
        assert not allowed({**item, **delta})


@pytest.mark.asyncio
async def test_expiring_private_snapshot_and_revoke(client, db_session):
    import uuid
    from app.models.review import Review
    from app.db.base import utcnow
    from .conftest import register_user, auth_headers

    async def account(name):
        res = (await register_user(client, name, name + "@example.com", "Password123!")).json()
        return uuid.UUID(res["user"]["id"]), auth_headers(res["access_token"])

    owner, a = await account("shareone")
    _, b = await account("sharetwo")
    row = Review(
        owner_id=owner,
        title="private title",
        repo_name="secretProject",
        raw_diff="secret code",
        status="completed",
        verdict="comment",
        completed_at=utcnow(),
    )
    db_session.add(row)
    await db_session.commit()
    payload = dict(review_id=str(row.id))
    path = "/api/lab/shares"
    assert (await client.post(path, json=payload, headers=b)).status_code == 404
    data = (await client.post(path, json=payload, headers=a)).json()

    async def open_link(token):
        return await client.post("/api/lab/public", json=dict(key=data["id"], token=token))

    resp = await open_link(data["token"])
    assert resp.status_code == 200 and "secret" not in resp.text and "private" not in resp.text
    assert (await open_link("x" * 32)).status_code == 404
    assert (await client.delete(path + "/" + data["id"], headers=b)).status_code == 404
    assert (await client.delete(path + "/" + data["id"], headers=a)).status_code == 200
    assert (await open_link(data["token"])).status_code == 404

def test_batch_summary_follows_traceback_even_with_separate_container_streams(tmp_path):
    """Docker may deliver stderr after stdout. Preserve a single ordered result stream."""
    import subprocess
    import sys
    from app.services.batch_fix import RUNNER

    # A fixed trusted fixture only. Never substitute project content into this host test.
    fixture = {"test_example.py": "def test_empty(): assert 1 / 0 == 0"}
    result = subprocess.run(
        [sys.executable, "-I", "-B", "-"],
        input="files=" + repr(fixture) + "\ntests=list(files)\n" + RUNNER,
        text=True,
        capture_output=True,
        cwd=tmp_path,
        timeout=10,
        check=True,
    )
    assert "ZeroDivisionError" in result.stdout
    assert result.stdout.strip().endswith("ARGUS_RESULT 1 1")
    assert "ZeroDivisionError" not in result.stderr
