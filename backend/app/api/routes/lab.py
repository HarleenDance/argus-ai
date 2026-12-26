from uuid import UUID
from typing import Annotated
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from app.api.deps import ViewScope, resolve_view_scope
from app.db.session import get_db
from app.services import (
    sharing,
    repo_import,
    incidents,
    regression,
    gates,
    contracts,
    lab,
    mutation,
    batch_fix,
)

router = APIRouter(prefix="/lab", tags=["quality"])
DB = Annotated[AsyncSession, Depends(get_db)]
User = Annotated[ViewScope, Depends(resolve_view_scope)]


@router.post("/suggest")
async def suggest(p: lab.Probe, db: DB, scope: User):
    return lab.local_inputs(p)


@router.post("/generate")
async def generate(p: lab.Probe, db: DB, scope: User):
    return await lab.generate(
        db,
        scope.user.id,
        "Propose boundary cases with positional args and expected values or raises per contract. Include valid and invalid inputs.",
        [p.contract, p.function, p.source],
        lab.Inputs,
    )


@router.post("/probe")
async def probe(p: lab.Probe, db: DB, scope: User):
    owner = scope.user.id
    await lab.bind(db, owner, p)
    path = await gates.linked(db, owner, p)
    tests = lab.test_source(p)
    result = await lab.suite(owner, p.source, tests)
    return await lab.record(
        db,
        owner,
        p,
        "probe",
        dict(
            **result,
            path=path,
            tests=tests,
            cases=[c.model_dump() for c in p.cases],
            function=p.function,
            source_hash=lab.digest(p.source),
            contract=p.contract,
        ),
    )


@router.post("/mutation")
async def mutate(p: mutation.Mutation, db: DB, scope: User):
    owner = scope.user.id
    await lab.bind(db, owner, p)
    return await lab.record(db, owner, p, "mutation", await mutation.run(owner, p))


@router.post("/delta")
async def compare_reviews(p: lab.Context, db: DB, scope: User):
    from app.services import incremental as inc

    await lab.bind(db, scope.user.id, p)
    r = await lab.report(db, scope.user.id, p.review_id)
    prev = await inc.previous(db, r)
    if not prev:
        raise HTTPException(404, "该 PR 暂无更早的已完成报告")
    old = await inc.findings(db, prev.id)
    new = await inc.findings(db, r.id)
    info = (r.engineering or {}).get("delta")
    if not info or info["previous"] != str(prev.id):
        _, info = inc.select_delta(prev.raw_diff, r.raw_diff, [])
        info["skipped"] = []
        info["included"] = sorted(inc.sections(r.raw_diff))
    return dict(
        previous=str(prev.id),
        before=prev.commit_sha,
        after=r.commit_sha,
        files=info,
        issues=inc.compare(old, new, info),
    )


@router.post("/batch")
async def batch(p: batch_fix.Batch, db: DB, scope: User):
    return await batch_fix.plan(db, scope.user.id, p)


@router.post("/batch/{key}/apply")
async def apply_batch(key: UUID, db: DB, scope: User):
    return await batch_fix.apply(db, scope.user.id, key)


@router.post("/contracts")
async def contract(p: contracts.Contract, db: DB, scope: User):
    from app.services.review_context import snapshot
    import asyncio

    files, _ = await snapshot(db, scope.user.id, p.folder) if p.folder else ({}, None)
    return await lab.record(
        db, scope.user.id, p, "contract", await asyncio.to_thread(contracts.compare, p, files)
    )


@router.post("/rules")
async def rules(p: gates.Rules, db: DB, scope: User):
    if p.review_id or any(not x.strip() or len(x) > 100 for x in p.blocked):
        raise HTTPException(422, "请按仓库设置有效文本规则")
    return await lab.record(db, scope.user.id, p, "policy", dict(rules=p.model_dump(mode="json")))


@router.get("/rules")
async def read_rules(repo: str, db: DB, scope: User):
    row = await gates.latest(db, scope.user.id, repo, "policy")
    return row.data["rules"] if row else gates.Rules(repo=repo)


@router.get("/gate/{key}")
async def gate(key: UUID, db: DB, scope: User, sha: str | None = None):
    from fastapi.responses import JSONResponse

    result = await gates.evaluate(db, scope.user.id, key)
    if sha is not None:
        import re

        if not re.fullmatch(r"[0-9a-fA-F]{40}", sha) or result["sha"] != sha:
            raise HTTPException(409, "报告与提交不匹配")
        if result["enforce"] and result["verdict"] != "eligible":
            return JSONResponse(result, status_code=409)
    return result


@router.post("/experiment")
async def experiment(p: regression.Experiment, db: DB, scope: User):
    return await regression.start(db, scope.user.id, p)


@router.get("/experiment")
async def last_experiment(repo: str, db: DB, scope: User):
    row = await gates.latest(db, scope.user.id, repo, "experiment")
    return regression.progress(row) if row else None


@router.post("/experiment/{key}/step")
async def next_step(key: UUID, revision: int, db: DB, scope: User):
    return await regression.step(db, scope.user.id, key, revision)


@router.post("/incident")
async def incident(p: incidents.Incident, db: DB, scope: User):
    return await incidents.learn(db, scope.user.id, p)


@router.get("/probes/{key}")
async def failing(key: UUID, db: DB, scope: User):
    from sqlalchemy import select
    from app.models.engineering import LabRecord

    await lab.report(db, scope.user.id, key)
    rows = await db.scalars(
        select(LabRecord)
        .where(LabRecord.owner_id == scope.user.id, LabRecord.review_id == key, LabRecord.kind == "probe")
        .order_by(LabRecord.created.desc())
        .limit(100)
    )
    return [
        dict(id=r.id, path=r.data["path"], tests=r.data["tests"], function=r.data["function"])
        for r in rows
        if r.data["status"] == "failed" and r.data.get("path") and not r.data.get("incident")
    ]


@router.get("/health")
async def health(repo: str, db: DB, scope: User, days: int = 30):
    from app.services.health_trends import metrics

    if days not in (7, 30, 90):
        raise HTTPException(422, "请选择 7、30 或 90 天")
    return await metrics(db, scope.user.id, repo, days)


@router.post("/snapshots")
async def import_snapshot(p: repo_import.Snapshot, db: DB, scope: User):
    return await repo_import.local(db, scope.user.id, p)


@router.get("/snapshots")
async def recent_snapshots(db: DB, scope: User):
    return await repo_import.recent(db, scope.user.id)


@router.post("/github")
async def github_import(p: repo_import.Repo, db: DB, scope: User):
    return await repo_import.load(db, scope.user.id, p)


@router.post("/shares")
async def share(p: sharing.Share, db: DB, scope: User):
    from fastapi.responses import JSONResponse
    from fastapi.encoders import jsonable_encoder

    return JSONResponse(
        jsonable_encoder(await sharing.create(db, scope.user.id, p)), headers={"Cache-Control": "no-store"}
    )


@router.get("/shares/{key}")
async def links(key: UUID, db: DB, scope: User):
    return await sharing.links(db, scope.user.id, key)


@router.delete("/shares/{key}")
async def revoke(key: UUID, db: DB, scope: User):
    item = await lab.owned(db, scope.user.id, key, "share", True)
    item.data = {**item.data, "revoked": True}
    await lab.commit(db, item)
    return dict(revoked=True)


@router.post("/public")
async def public(p: sharing.Link, db: DB):
    from fastapi.responses import JSONResponse

    return JSONResponse(
        await sharing.read(db, p), headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
    )
