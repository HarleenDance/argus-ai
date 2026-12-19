from app.schemas.review import LLMReviewOutput
from app.services.review_metrics import measure, summarize


def review(*lines):
    return LLMReviewOutput(verdict="comment", score=80, summary="sample", issues=[
        dict(title="sample", file_path="x.py", category="bug", line_number=line,
             severity="medium", needs_manual_confirmation=line == 4) for line in lines
    ])


def test_micro_counts_and_eligibility():
    row = dict(counts=measure(review(2, 2, 4), review(2, 3)), confirmed=True)
    assert row["counts"]["fn"] == row["counts"]["duplicates"] == 1
    scores = summarize([row, {**row, "is_fallback": True}, {}, {**row, "confirmed": False}])
    assert scores["precision"] == scores["manual_rate"] == .3333
    assert scores["recall"] == .5 and scores["excluded"] == 3
    assert scores["false_alarm_rate"] is None


def test_clean_diff_denominator():
    assert summarize([])["recall"] is None
    scores = summarize([dict(counts=measure(review(6), review()), confirmed=True)])
    assert scores["false_alarm_rate"] == 1 and scores["precision"] == 0
