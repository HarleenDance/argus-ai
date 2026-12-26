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
