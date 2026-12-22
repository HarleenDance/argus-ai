"""Lexical retrieval within one personal repository. No automatic promotion of AI output."""

import re
from sqlalchemy import select
from app.db.base import utcnow
from app.models.engineering import DefectMemory as Memory
from app.services.diff_processor import process_diff


def terms(text):
    words = set(re.findall(r"[a-z][a-z0-9]*|\d+", re.sub(r"([a-z])([A-Z])", r"\1 \2", text).lower()))
    for chunk in re.findall(r"[\u3400-\u9fff]+", text):
        words.update(chunk[i : i + 2] for i in range(len(chunk) - 1))
    return words - {
        "and",
        "the",
        "if",
        "else",
        "for",
        "a",
        "b",
        "in",
        "or",
        "of",
        "def",
        "return",
        "test",
        "to",
        "is",
    }


async def recall(db, owner, repo, diff):
    if not owner or not repo:
        return []
    entries = (
        await db.scalars(
            select(Memory)
            .where(
                Memory.owner_id == owner,
                Memory.repo == repo.strip(),
                Memory.active.is_(True),
                Memory.expires > utcnow(),
            )
            .order_by(Memory.updated.desc())
            .limit(500)
        )
    ).all()
    paths = {s.file_path for s in process_diff(diff).kept_files}
    tokens = terms(diff)
    hits = []
    for m in entries:
        keywords = terms(m.cause + " " + m.path)
        shared = sorted(tokens & keywords)
        exact = m.path in paths
        if exact or len(shared) >= 2:
            hits.append(
                (
                    int(exact) + len(shared) / max(1, len(keywords)),
                    dict(
                        id=str(m.id),
                        path=m.path,
                        cause=m.cause,
                        remedy=m.remedy,
                        reason="同文件" if exact else "共同词 " + " / ".join(shared[:5]),
                    ),
                )
            )
    return [item for _, item in sorted(hits, key=lambda x: -x[0])[:3]]
