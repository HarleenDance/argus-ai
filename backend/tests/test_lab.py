import pytest
from fastapi import HTTPException
from app.services import lab

AVERAGE="def average(xs):\n    return sum(xs)/len(xs)"


def probe(**kw):
    return lab.Probe(repo="demo",function="average",source=AVERAGE,**kw)


def test_counterexamples_require_contract():
    assert {"args":[[]]} in lab.local_inputs(probe())["examples"]
    with pytest.raises(HTTPException):
        lab.test_source(probe(cases=[{"args":[[]]}]))
    text=lab.test_source(probe(cases=[{"args":[[]],"raises":"ValueError"},{"args":[[2,4]],"expected":3}]))
    assert "except ValueError" in text and "== 3" in text
    compile(text,"fixture","exec")


@pytest.mark.asyncio
async def test_no_host_execution(monkeypatch):
    monkeypatch.setattr(lab.python_runner,"mode",lambda:"local")
    with pytest.raises(HTTPException):
        await lab.suite(None,AVERAGE,"pass")

@pytest.mark.asyncio
async def test_mutant_score_excludes_incomplete(monkeypatch):
    from app.services import mutation
    source="def f(x): return x>=18 and x<80"
    assert len(list(mutation.variants(source,8)))==3
    statuses=iter(["passed","inconclusive","failed","passed","failed"])
    async def fake(*args):
        return dict(status=next(statuses),output="",ms=1)
    monkeypatch.setattr(lab,"suite",fake)
    p=mutation.Mutation(repo="demo",source=source,tests="def test_a(): assert True")
    result=await mutation.run(None,p)
    assert result["score"]==0.5 and result["valid"]==2
    assert (await mutation.run(None,p))["score"] is None
