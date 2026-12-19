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
        "tokens": sum(r.get("tokens", 0) for r in valid),
        "estimated_usd": round(sum(r.get("estimated_usd", 0) for r in valid), 6),
    }
