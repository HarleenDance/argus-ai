"""Personal repository analytics. Only confirmed evaluation pairs estimate detection quality."""

from collections import Counter, defaultdict
from datetime import timedelta
from sqlalchemy import select
from app.db.base import utcnow
from app.models.review import Review, ReviewIssue
from app.models.autofix import IssueAutoFix
from app.models.engineering import LabRecord


def rate(n, d):
    return round(n / d, 4) if d else None


async def metrics(db, owner, repo, days):
    start = utcnow() - timedelta(days=days)
    scope = (
        Review.owner_id == owner,
        Review.repo_name == repo,
        Review.status == "completed",
        Review.completed_at >= start,
    )
    reviews = await db.execute(
        select(
            Review.completed_at,
            Review.total_tokens,
            Review.estimated_cost_usd,
            Review.is_fallback,
            Review.missed_issue_at,
        ).where(*scope)
    )
    timeline = defaultdict(lambda: dict(reviews=0, tokens=0, cost=0, issues=0, open=0, verified=0))
    feedback = fallback = 0
    for at, tokens, cost, f, m in reviews:
        bucket = timeline[at.date().isoformat()]
        bucket["reviews"] += 1
        bucket["tokens"] += tokens
        bucket["cost"] += float(cost)
        feedback += int(m is not None)
        fallback += int(f)
    issues = await db.execute(
        select(
            Review.completed_at,
            ReviewIssue.file_path,
            ReviewIssue.category,
            ReviewIssue.title,
            ReviewIssue.status,
            IssueAutoFix.applied_at,
            IssueAutoFix.validation,
        )
        .join_from(Review, ReviewIssue, ReviewIssue.review_id == Review.id)
        .outerjoin(IssueAutoFix, (IssueAutoFix.issue_id == ReviewIssue.id) & (IssueAutoFix.owner_id == owner))
        .where(*scope)
    )
    repeats = Counter()
    applied = 0
    for at, path, category, title, status, applied_at, validation in issues:
        bucket = timeline[at.date().isoformat()]
        repeats[(path, category, title.casefold().strip())] += 1
        bucket["issues"] += 1
        bucket["open"] += int(status == "open")
        if applied_at:
            applied += 1
            bucket["verified"] += int((validation or {}).get("state") == "verified" and status == "resolved")
    experiments = await db.scalars(
        select(LabRecord)
        .where(
            LabRecord.owner_id == owner,
            LabRecord.repo == repo,
            LabRecord.kind == "experiment",
            LabRecord.created >= start,
        )
        .order_by(LabRecord.created.desc())
        .limit(20)
    )
    result = next((e.data["result"]["candidate"] for e in experiments if e.data.get("result")), {})
    totals = Counter()
    for bucket in timeline.values():
        totals.update(bucket)
    recall = result.get("recall")
    return dict(
        series=[dict(day=k, **v) for k, v in sorted(timeline.items())],
        totals=totals,
        applied=applied,
        fix_rate=rate(totals["verified"], applied),
        feedback=feedback,
        fallback=fallback,
        repetitions=sum(n - 1 for n in repeats.values()),
        cases=result.get("cases", 0),
        false_alarm=result.get("false_alarm_rate"),
        miss_rate=None if recall is None else round(1 - recall, 4),
    )
