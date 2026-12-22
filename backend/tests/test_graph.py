from app.services.code_graph import graph

FILES = {"api.py": "from billing import total as calc\n@app.get('/cart')\ndef cart():\n    return calc()",
         "billing.py": "def total():\n    return 4",
         "test_billing.py": "from api import cart\ndef test_cart(): assert cart()==4"}


def test_languages_and_aliases():
    result = graph({**FILES, "broken.py": "def ?", "bar.ts":"const go = () => stop(); function stop(){}",
        "Main.java":"class Main { void start(){finish();} void finish(){} }",
        "demo.go":"package main\nfunc Run(){End()}\nfunc End(){}\n", "f.js":"function a(){ b() } function b(){}"})
    assert len(result["edges"]) == 6
    assert result["skipped"] == ["broken.py"]
    assert any(e["kind"]=="import" and e["to"].endswith("total") for e in result["edges"])
    assert any(n["routes"] for n in result["nodes"])


def test_ambiguous_is_not_a_resolved_edge():
    result = graph({"a.py":"def run(): same()", "b.py":"def same(): pass","c.py":"def same(): pass"})
    assert result["ambiguous"] == 1 and not result["edges"]
