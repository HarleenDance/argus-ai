from app.services.requirements_matrix import candidates, apply_verdicts, Findings, Decision
from .test_graph import FILES


def test_matrix_rejects_missing_or_invented_references():
    rows = candidates(FILES, ["cart", "total", "unknown_widget"])["rows"]
    assert len(rows[0]["evidence"]) >= 2 and not rows[2]["evidence"]

    def answer(i, refs):
        return Decision(row=i, status="supported", reason="ok", citations=refs)

    apply_verdicts(rows, Findings(decisions=[answer(0, [0, 1]), answer(1, [0]), answer(2, [-1, 42])]))
    assert [r["decision"]["status"] for r in rows] == ["supported", "unknown", "unknown"]
    apply_verdicts(rows, Findings(decisions=[answer(0, [0, 1])] * 2))
    assert rows[0]["decision"]["status"] == "unknown"
