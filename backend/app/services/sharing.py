"""Revocable, expiring, aggregate-only report snapshots."""

import secrets
from datetime import datetime, timedelta
from uuid import UUID
from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from app.db.base import utcnow
from app.services import lab, incremental


class Share(BaseModel):
    review_id: UUID
    hours: int = Field(default=24, ge=1, le=168)


class Link(BaseModel):
    key: UUID
    token: str = Field(min_length=32, max_length=100)


def public_data(r, issues):
    return dict(
        verdict=r.verdict,
        partial=bool(
            r.diff_truncated or r.is_fallback or (r.engineering or {}).get("delta", {}).get("skipped")
        ),
        count=len(issues),
        pending=sum(i.needs_manual_confirmation for i in issues),
        high=sum(i.severity in ("critical", "high") for i in issues),
        checked=(r.verification_trace or {}).get("status") == "complete",
    )


async def create(db, owner, p):
    review = await lab.report(db, owner, p.review_id)
    issues = await incremental.findings(db, review.id)
    token = secrets.token_urlsafe(32)
    expires = (utcnow() + timedelta(hours=p.hours)).isoformat()
    row = lab.LabRecord(
        owner_id=owner,
        repo=review.repo_name or "",
        review_id=review.id,
        kind="share",
        data=dict(
            token_hash=lab.digest(token),
            expires=expires,
            summary=public_data(review, issues),
            completed=str(review.completed_at),
            revoked=False,
        ),
    )
    db.add(row)
    await lab.commit(db, row)
    return dict(id=row.id, token=token, expires=expires)


async def links(db, owner, key):
    await lab.report(db, owner, key)
    rows = await db.scalars(
        select(lab.LabRecord)
        .where(lab.LabRecord.kind == "share", lab.LabRecord.owner_id == owner, lab.LabRecord.review_id == key)
        .order_by(lab.LabRecord.created.desc())
    )
    return [
        dict(id=r.id, expires=r.data["expires"])
        for r in rows
        if not r.data["revoked"] and datetime.fromisoformat(r.data["expires"]) > utcnow()
    ]


async def read(db, p):
    row = await db.get(lab.LabRecord, p.key)
    invalid = HTTPException(404, "链接已失效")
    if not row or row.kind != "share" or not row.review_id:
        raise invalid
    d = row.data
    if (
        d["revoked"]
        or datetime.fromisoformat(d["expires"]) <= utcnow()
        or not secrets.compare_digest(lab.digest(p.token), d["token_hash"])
    ):
        raise invalid
    r = await db.get(lab.Review, row.review_id)
    if (
        not r
        or r.owner_id != row.owner_id
        or r.status != "completed"
        or str(r.completed_at) != d["completed"]
    ):
        raise invalid
    return {**d["summary"], "expires": d["expires"]}
