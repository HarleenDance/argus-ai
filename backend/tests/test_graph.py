from app.services.code_graph import graph

FILES = {
    "api.py": "from billing import total as calc\n@app.get('/cart')\ndef cart():\n    return calc()",
    "billing.py": "def total():\n    return 4",
    "test_billing.py": "from api import cart\ndef test_cart(): assert cart()==4",
}


def test_languages_and_aliases():
    result = graph(
        {
            **FILES,
            "broken.py": "def ?",
            "bar.ts": "const go = () => stop(); function stop(){}",
            "Main.java": "class Main { void start(){finish();} void finish(){} }",
            "demo.go": "package main\nfunc Run(){End()}\nfunc End(){}\n",
            "f.js": "function a(){ b() } function b(){}",
        }
    )
    assert len(result["edges"]) == 6
    assert result["skipped"] == ["broken.py"]
    assert any(e["kind"] == "import" and e["to"].endswith("total") for e in result["edges"])
    assert any(n["routes"] for n in result["nodes"])


def test_ambiguous_is_not_a_resolved_edge():
    result = graph({"a.py": "def run(): same()", "b.py": "def same(): pass", "c.py": "def same(): pass"})
    assert result["ambiguous"] == 1 and not result["edges"]


def test_impact_and_snapshot_drift():
    from app.services.code_graph import impact

    diff = "diff --git a/billing.py b/billing.py\n--- a/billing.py\n+++ b/billing.py\n@@ -2 +2 @@\n-    return 0\n+    return 4\n"
    rows = impact(FILES, diff)["rows"]
    assert [len(r["via"]) for r in rows] == [0, 1, 2]
    assert rows[-1]["id"].endswith("test_cart") and not rows[-1]["inferred"]
    assert not impact(FILES, diff.replace("return 4", "return 5"))["rows"]


def test_cyclic_inferred():
    from app.services.code_graph import impact

    diff = "--- a/x.py\n+++ b/x.py\n@@ -0,0 +1 @@\n+def x(): y()"
    result = impact({"x.py": "def x(): y()", "y.py": "def y(): x()"}, diff)
    assert len(result["rows"]) == 2 and result["rows"][1]["inferred"]

def test_thread_dispatch_uses_imports_without_inventing_unrelated_name_matches():
    files = {
        "api.py": (
            "from asyncio import to_thread as start\n"
            "import asyncio as tasks\n"
            "from pkg import billing as b\n"
            "async def checkout(): return await tasks.to_thread(b.total)\n"
            "async def refund():\n    from pkg.billing import total as price\n    return await start(price)\n"
            "def stats():\n    from unavailable import stats as other\n    return other.total()\n"
            "def fake(pool): return pool.to_thread(b.total)\n"
        ),
        "pkg/billing.py": "def total(): return 10",
    }
    edges = graph(files)["edges"]
    assert {(e["from"].split(":")[-1], e["to"]) for e in edges} == {
        ("checkout", "pkg/billing.py:1:total"),
        ("refund", "pkg/billing.py:1:total"),
    }
