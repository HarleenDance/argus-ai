"""Select changed PR sections. Retain open findings, and never infer a fix by absence."""

from collections import defaultdict
import asyncio
from sqlalchemy import select
from app.models.review import Review, ReviewIssue
from app.services.diff_processor import process_diff
from app.services.code_graph import impact
from app.services.review_context import snapshot


def sections(diff):
    groups = defaultdict(list)
    for f in process_diff(diff, max_chars=max(len(diff), 1)).kept_files:
        groups[f.file_path].append(f.raw_section.strip("\n"))
    return {key: "\n".join(value) for key, value in groups.items()}


def select_delta(before, after, unresolved, affected=()):
    a, b = sections(before), sections(after)
    changed = {k for k in b if b[k] != a.get(k)}
    removed = sorted(set(a) - set(b))
    keep = (changed | set(unresolved) | set(affected)) & set(b)
    if removed or not keep or not changed:
        keep = set(b)
    meta = {
        "changed": sorted(changed),
        "removed": removed,
        "included": sorted(keep),
        "skipped": sorted(set(b) - keep),
        "pending": sorted(set(unresolved)),
    }
    return "\n".join(b[k] for k in b if k in keep), meta


async def findings(db, key):
    return list((await db.scalars(select(ReviewIssue).where(ReviewIssue.review_id == key))).all())


async def previous(db, r):
    if not r.owner_id or not r.pr_number:
        return None
    return await db.scalar(
        select(Review)
        .where(
            Review.owner_id == r.owner_id,
            Review.repo_name == r.repo_name,
            Review.pr_number == r.pr_number,
            Review.source == "github_webhook",
            Review.status == "completed",
            Review.created_at < r.created_at,
        )
        .order_by(Review.created_at.desc())
        .limit(1)
    )


async def prepare(db, r):
    prev = await previous(db, r)
    if (
        not prev
        or prev.is_fallback
        or prev.diff_truncated
        or (prev.verification_trace or {}).get("status") != "complete"
    ):
        return r.raw_diff, None
    open_paths = [
        i.file_path for i in await findings(db, prev.id) if i.status not in {"resolved", "dismissed"}
    ]
    last = (prev.engineering or {}).get("delta") or {}
    open_paths += last.get("pending", [])
    opts = r.verification_options or {}
    related = []
    if opts.get("workspace_folder"):
        files, digest = await snapshot(db, r.owner_id, opts["workspace_folder"])
        if digest != opts.get("snapshot"):
            return r.raw_diff, None
        delta, info = select_delta(prev.raw_diff, r.raw_diff, [])
        result = await asyncio.to_thread(impact, files, delta)
        if result["warnings"] or not result["rows"]:
            return r.raw_diff, None
        related = [x["id"].split(":")[0] for x in result["rows"]]
    text, info = select_delta(prev.raw_diff, r.raw_diff, open_paths, related)
    info.update(previous=str(prev.id), graph=bool(opts.get("workspace_folder")))
    return (text if info["skipped"] else r.raw_diff), info


def compare(old, new, info):
    rows = []

    def key(i):
        return (i.file_path, i.category, i.title.strip().casefold())

    unmatched = list(old)
    for issue in new:
        match = next((i for i in unmatched if key(i) == key(issue)), None)
        if match:
            unmatched.remove(match)
        rows.append(dict(path=issue.file_path, title=issue.title, state="retained" if match else "new"))
    for i in unmatched:
        state = "skipped" if i.file_path in info["skipped"] else "recheck"
        rows.append(dict(path=i.file_path, title=i.title, state=state))
    return rows
