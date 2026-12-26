"""Pair identical confirmed examples. Keep evaluation separate from live configuration."""

import math
from uuid import UUID
from fastapi import HTTPException
from pydantic import BaseModel, Field, ConfigDict
from sqlalchemy import select
from app.models.eval import EvalCase
from app.schemas.review import VerificationOptions
from app.services import lab, review_metrics, eval_service, routing, verification, rag_service


class Profile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    model: UUID
    prompt: str = Field(default="", max_length=1500)
    economy: UUID | None = None
    top_k: int = Field(default=0, ge=0, le=5)
    peer: UUID | None = None
    folder: str = Field(default="", max_length=255)


class Experiment(lab.Context):
    baseline: Profile
    candidate: Profile
    limit: int = Field(default=3, ge=1, le=10)


async def sample(db, owner, p):
    cases = await db.scalars(
        select(EvalCase)
        .where(
            EvalCase.owner_id == owner,
            EvalCase.pipeline == "review",
            EvalCase.confirmed.is_(True),
            EvalCase.quality == "golden",
        )
        .order_by(EvalCase.created_at.desc())
        .limit(500)
    )
    selected = []
    for c in cases:
        payload = eval_service._parse_case_input(c)
        if payload.get("repo_name") == p.repo and payload.get("diff") and not payload.get("diff_truncated"):
            selected.append(c)
            if len(selected) >= p.limit:
                break
    if not selected:
        raise HTTPException(422, "当前仓库没有已确认、未截断的审查样本，请到竞技场确认")
    return selected


async def run_one(db, owner, c, profile):
    payload = eval_service._parse_case_input(c)
    provider = await verification.verifier(db, owner, profile.model)
    if profile.economy:
        small = await verification.verifier(db, owner, profile.economy)
        if routing.decide(payload["diff"], small, provider)["role"] == "economy":
            provider = small
    opts = None
    if profile.peer:
        peer = await verification.verifier(db, owner, profile.peer)
        if peer.model.casefold() == provider.model.casefold():
            raise HTTPException(422, "复核与实际主审模型重合")
        opts = await verification.prepare_options(
            db,
            owner,
            VerificationOptions(
                provider_id=profile.peer,
                debate=bool(profile.folder),
                workspace_folder=profile.folder or None,
                sample_percent=100,
            ),
        )
    context = profile.prompt
    if profile.top_k:
        context += "\n" + await rag_service.build_rag_context(
            db,
            owner_id=owner,
            query=payload["diff"][:2000],
            limit=profile.top_k,
            exclude_source_ids=[str(c.source_id)],
        )
    return await eval_service._execute_case(
        db, c, owner_id=owner, provider_override=provider, verification=opts, instructions=context
    )


def summarize(pairs):
    def ok(x):
        return (
            x.get("confirmed")
            and x.get("counts")
            and not x.get("is_fallback")
            and x.get("verification_status", "complete") == "complete"
        )

    valid = [pair for pair in pairs if all(map(ok, pair))]

    def stats(i):
        rows = [pair[i] for pair in valid]
        result = review_metrics.summarize(rows)
        n = len(rows)
        result.update(
            p95_ms=sorted(r["duration_ms"] for r in rows)[math.ceil(n * 0.95) - 1] if n else None,
            avg_tokens=result["tokens"] / n if n else None,
            avg_usd=result["estimated_usd"] / n if n else None,
        )
        return result

    a, b = stats(0), stats(1)
    regressed = [
        k
        for k in ("precision", "recall", "false_alarm_rate", "verdict_accuracy")
        if a[k] is not None and (b[k] is None or (b[k] > a[k] if k == "false_alarm_rate" else b[k] < a[k]))
    ]
    return dict(
        baseline=a,
        candidate=b,
        regressed=regressed,
        excluded=len(pairs) - len(valid),
        decision="hold" if regressed or len(valid) != len(pairs) or len(valid) < 2 else "inspect",
        cases=[
            dict(
                id=x["case_id"],
                baseline=x.get("model"),
                candidate=y.get("model"),
                included=bool(ok(x) and ok(y)),
            )
            for x, y in pairs
        ],
    )


def fingerprint(c):
    return lab.digest([str(c.id), c.input_text, c.expected_text, c.confirmed, c.quality])


async def profile_stamp(db, owner, exp):
    from app.models.llm_provider import LLMProvider
    from app.services.review_context import snapshot

    values = []
    for profile in (exp.baseline, exp.candidate):
        for key in (profile.model, profile.economy, profile.peer):
            if not key:
                continue
            provider = await db.get(LLMProvider, key)
            if not provider or provider.owner_id != owner:
                raise HTTPException(404, "无法使用所选模型")
            values.append(
                [provider.model, provider.base_url, provider.input_cost_per_1m, provider.output_cost_per_1m]
            )
        if profile.peer and profile.folder:
            _, stamp = await snapshot(db, owner, profile.folder)
            values.append(stamp)
    return lab.digest(values)


def progress(row):
    data = row.data
    return dict(
        id=row.id,
        revision=row.revision,
        total=len(data["samples"]) * 2,
        done=len(data["steps"]),
        result=data.get("result"),
        config=data["config"],
        lease=data.get("lease", 0),
    )


async def start(db, owner, p):
    cases = await sample(db, owner, p)
    row = lab.LabRecord(
        owner_id=owner,
        repo=p.repo,
        kind="experiment",
        data=dict(
            samples=[[str(c.id), fingerprint(c)] for c in cases],
            steps=[],
            config=p.model_dump(mode="json"),
            models=await profile_stamp(db, owner, p),
        ),
    )
    db.add(row)
    await lab.commit(db, row)
    return progress(row)


async def step(db, owner, key, revision):
    import time

    row = await lab.owned(db, owner, key, "experiment", True)
    data = row.data
    if data.get("result"):
        return progress(row)
    if row.revision != revision or data.get("lease", 0) > time.time():
        raise HTTPException(409, "任务已推进或正在执行，请刷新后恢复")
    exp = Experiment.model_validate(data["config"])
    if await profile_stamp(db, owner, exp) != data["models"]:
        raise HTTPException(409, "模型或质证目录已变化，请重建实验")
    for cid, stamp in data["samples"]:
        item = await db.get(EvalCase, UUID(cid))
        if not item or item.owner_id != owner or fingerprint(item) != stamp:
            raise HTTPException(409, "样本已变化，请重建实验")
    i = len(data["steps"])
    case = await db.get(EvalCase, UUID(data["samples"][i // 2][0]))
    profile = (exp.baseline, exp.candidate)[i % 2]
    row.data = {**data, "lease": time.time() + 900}
    await lab.commit(db, row)
    try:
        result = await run_one(db, owner, case, profile)
    except HTTPException:
        row.data = {**data, "lease": 0}
        await lab.commit(db, row)
        raise
    steps = [*data["steps"], result]
    row.data = {**data, "steps": steps, "lease": 0}
    if len(steps) == len(data["samples"]) * 2:
        row.data = {**row.data, "result": summarize([steps[k : k + 2] for k in range(0, len(steps), 2)])}
    await lab.commit(db, row)
    return progress(row)
