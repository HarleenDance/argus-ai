"""Exact-location micro counts. Missing denominators stay undefined."""
from collections import Counter

from app.schemas.review import LLMReviewIssueOutput, LLMReviewOutput


def location(issue: LLMReviewIssueOutput) -> tuple:
    return (issue.file_path, issue.category, issue.line_number or issue.title.strip().casefold())


def measure(actual: LLMReviewOutput, expected: LLMReviewOutput) -> dict[str, int]:
    found = Counter(map(location, actual.issues))
    truth = Counter(map(location, expected.issues))
    hits = (found & truth).total()
    return {
        "tp": hits, "fp": len(actual.issues) - hits, "fn": len(expected.issues) - hits,
        "manual": sum(i.needs_manual_confirmation for i in actual.issues),
        "duplicates": sum(max(0, count - max(1, truth[k])) for k, count in found.items()),
        "clean": int(not truth), "false_alarm": int(not truth and bool(found)),
        "verdict_hit": int(actual.verdict == expected.verdict),
    }


def summarize(results: list[dict]) -> dict:
    valid = [r for r in results if r.get("counts") and r.get("confirmed") and not r.get("is_fallback")]
    counts = Counter()
    for row in valid:
        counts.update(row["counts"])

    def rate(hits, total):
        return round(hits / total, 4) if total else None

    reported = counts["tp"] + counts["fp"]
    return {
        "cases": len(valid), "excluded": len(results) - len(valid),
        "precision": rate(counts["tp"], reported),
        "recall": rate(counts["tp"], counts["tp"] + counts["fn"]),
        "manual_rate": rate(counts["manual"], reported),
        "duplicate_rate": rate(counts["duplicates"], reported),
        "false_alarm_rate": rate(counts["false_alarm"], counts["clean"]),
        "verdict_accuracy": rate(counts["verdict_hit"], len(valid)),
        "verification_accuracy": rate(counts["correct_decisions"], counts["decisions"]),
        "decisions": counts["decisions"],
        "duration_ms": sum(r.get("duration_ms", 0) for r in valid),
        "tokens": sum(r.get("tokens", 0) for r in valid),
        "estimated_usd": round(sum(r.get("estimated_usd", 0) for r in valid), 6),
    }


def decisions(trace, expected):
    """Adjudications only. Abstentions and duplicate merges are excluded."""
    truth = {(i.file_path, i.category, i.line_number) for i in expected.issues}
    hits = total = 0
    for row in trace["items"]:
        if row.get("reason") != "verified":
            continue
        present = (row["path"], row["category"], row["line"]) in truth
        total += 1
        hits += int(present == (row["decision"] == "confirmed"))
    return {"correct_decisions": hits, "decisions": total}


def paired(results):
    """Each pair shares the very same initial prediction. Keep coverage explicit."""
    if not any(r.get("paired") for r in results):
        return None
    rows = [r for r in results if r.get("paired") and r.get("verification_status") == "complete"
            and r.get("confirmed") and not r.get("is_fallback") and r.get("counts")]
    before = [{**r, **r["baseline"]} for r in rows]
    return {"before": summarize(before), "after": summarize(rows), "excluded": len(results) - len(rows)}
