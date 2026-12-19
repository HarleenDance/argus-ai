import pytest
from fastapi import HTTPException
from app.services import review_context as c
from .test_verification import report

DIFF = """diff --git a/a.py b/a.py
--- a/a.py
+++ b/a.py
@@ -1 +1,2 @@
 def run(value):
+    send(value)
"""
FILES = {"a.py": "def run(value):\n    send(value)",
         "b.py": "def send(value):\n    if valid(value):\n        emit(value)\nrun(1)"}


def test_anchor_callers_and_definitions():
    context = c.Context(FILES, DIFF)
    item = report(2).issues[0]
    assert context.anchor(item)["text"].strip() == "send(value)"
    rows = context.search(["send", "run"])
    assert rows[0]["kind"] == "definition"
    assert any(r["kind"] == "caller" for r in rows)
    assert all(r["path"] == "b.py" for r in rows)
    assert not context.search([".*"])
    item.evidence_snippet = "made_up"
    assert not context.anchor(item)


def test_stale_or_mismatched_files_do_not_anchor():
    context = c.Context({**FILES, "a.py": "# untrusted\n    send(value)"}, DIFF)
    assert context.warnings == ["a.py"]
    assert not context.anchor(report(2).issues[0])
    assert "a.py" in context.parse_errors


@pytest.mark.asyncio
async def test_read_scope_and_secret_filter(monkeypatch):
    async def data(db, owner, folder):
        assert (owner, folder) == (11, "repo")
        return {"repo/a.py": "ok", "repo/f.py": "API_KEY = fake",
                "repo/../file.py": "bad", "repo/.hidden/h.py": "bad"}, []
    monkeypatch.setattr(c, "workspace", data)
    files, digest = await c.snapshot(None, 11, "repo")
    assert files == {"a.py": "ok"} and len(digest) == 64
    with pytest.raises(HTTPException):
        await c.snapshot(None, 11, "../else")
