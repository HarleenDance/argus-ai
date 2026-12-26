"""Turn confirmed production regressions into replayable, unconfirmed evaluation cases."""

import json
from datetime import timedelta
from uuid import UUID, uuid4
from fastapi import HTTPException
from pydantic import Field
from app.models.eval import EvalCase
from app.models.engineering import DefectMemory, LabRecord
from app.schemas.review import LLMReviewOutput, LLMReviewIssueOutput
from app.services import lab
from app.services.diff_processor import process_diff
from app.db.base import utcnow


class Incident(lab.Context):
    probe_id: UUID
    reference: str = Field(min_length=2, max_length=90)
    cause: str = Field(min_length=3, max_length=500)
    remedy: str = Field(min_length=3, max_length=500)
    fixed: str = Field(min_length=5, max_length=16000)
    line: int = Field(ge=1)
    missed: bool = False


def target(r, path, line):
    return any(
        s.file_path == path and any(n == line for n, _ in s.added_lines)
        for s in process_diff(r.raw_diff).kept_files
    )


async def learn(db, owner, p):
    stamp = await lab.bind(db, owner, p)
    r = await lab.report(db, owner, p.review_id)
    probe = await lab.owned(db, owner, p.probe_id, "probe")
    data = probe.data
    if (
        probe.review_id != r.id
        or data.get("stamp") != stamp
        or data["status"] != "failed"
        or not target(r, data.get("path"), p.line)
        or data.get("incident")
    ):
        raise HTTPException(409, "需要此报告关联、尚未登记且匹配新增行的失败用例")
    if lab.SECRET.search(p.model_dump_json() + r.raw_diff + data["tests"]):
        raise HTTPException(422, "请先脱敏")
    result = await lab.suite(owner, p.fixed, data["tests"])
    if result["status"] != "passed":
        raise HTTPException(422, "修复版未通过同一份回归测试")
    key = uuid4()
    truth = LLMReviewOutput(
        verdict="request_changes",
        score=60,
        summary=p.cause,
        issues=[
            LLMReviewIssueOutput(
                title=p.reference,
                category="bug",
                severity="high",
                file_path=data["path"],
                line_number=p.line,
                description=p.cause,
                suggestion=p.remedy,
            )
        ],
    )
    for pipeline, payload, expected in [
        ("review", dict(diff=r.raw_diff, repo_name=p.repo), truth.model_dump_json()),
        (
            "impl",
            dict(
                task_title=p.reference,
                task_description=p.cause,
                language="python",
                acceptance_criteria=[p.remedy],
                test_code=data["tests"],
            ),
            p.fixed,
        ),
    ]:
        db.add(
            EvalCase(
                owner_id=owner,
                pipeline=pipeline,
                name=p.reference,
                input_text=json.dumps(payload, ensure_ascii=False),
                expected_text=expected,
                source_type="incident",
                source_id=str(key),
                quality="golden",
                confirmed=False,
            )
        )
    db.add(
        DefectMemory(
            owner_id=owner,
            repo=p.repo,
            path=data["path"],
            cause=p.cause,
            remedy=p.remedy,
            expires=utcnow() + timedelta(days=90),
        )
    )
    row = LabRecord(
        id=key,
        owner_id=owner,
        repo=p.repo,
        review_id=r.id,
        kind="incident",
        data=dict(
            reference=p.reference,
            path=data["path"],
            line=p.line,
            tests=data["tests"],
            stamp=stamp,
            fixed_hash=lab.digest(p.fixed),
            probe_id=str(probe.id),
            missed=p.missed,
        ),
    )
    db.add(row)
    probe.data = {**data, "incident": str(key)}
    if p.missed:
        r.missed_issue_at = utcnow()
    return await lab.commit(db, row)
