"""Pair identical confirmed examples. Keep evaluation separate from live configuration."""
import math
from uuid import UUID
from fastapi import HTTPException
from pydantic import BaseModel,Field,ConfigDict
from sqlalchemy import select
from app.models.eval import EvalCase
from app.schemas.review import VerificationOptions
from app.services import lab,review_metrics,eval_service,routing,verification,rag_service


class Profile(BaseModel):
    model_config=ConfigDict(extra="forbid")
    model:UUID
    prompt:str=Field(default="",max_length=1500)
    economy:UUID|None=None
    top_k:int=Field(default=0,ge=0,le=5)
    peer:UUID|None=None
    folder:str=Field(default="",max_length=255)


class Experiment(lab.Context):
    baseline:Profile
    candidate:Profile
    limit:int=Field(default=3,ge=1,le=10)


async def sample(db,owner,p):
    cases=await db.scalars(select(EvalCase).where(EvalCase.owner_id==owner,EvalCase.pipeline=="review",
        EvalCase.confirmed.is_(True),EvalCase.quality=="golden").order_by(EvalCase.created_at.desc()).limit(500))
    selected=[]
    for c in cases:
        payload=eval_service._parse_case_input(c)
        if payload.get("repo_name")==p.repo and payload.get("diff") and not payload.get("diff_truncated"):
            selected.append(c)
            if len(selected)>=p.limit:break
    if not selected:raise HTTPException(422,"当前仓库没有已确认、未截断的审查样本，请到竞技场确认")
    return selected


async def run_one(db,owner,c,profile):
    payload=eval_service._parse_case_input(c)
    provider=await verification.verifier(db,owner,profile.model)
    if profile.economy:
        small=await verification.verifier(db,owner,profile.economy)
        if routing.decide(payload["diff"],small,provider)["role"]=="economy":provider=small
    opts=None
    if profile.peer:
        peer=await verification.verifier(db,owner,profile.peer)
        if peer.model.casefold()==provider.model.casefold():raise HTTPException(422,"复核与实际主审模型重合")
        opts=await verification.prepare_options(db,owner,VerificationOptions(provider_id=profile.peer,
            debate=bool(profile.folder),workspace_folder=profile.folder or None,sample_percent=100))
    context=profile.prompt
    if profile.top_k:
        context+="\n"+await rag_service.build_rag_context(db,owner_id=owner,query=payload["diff"][:2000],
            limit=profile.top_k,exclude_source_ids=[str(c.source_id)])
    return await eval_service._execute_case(db,c,owner_id=owner,provider_override=provider,
        verification=opts,instructions=context)


def summarize(pairs):
    def ok(x):
        return x.get("confirmed") and x.get("counts") and not x.get("is_fallback") and x.get("verification_status","complete")=="complete"
    valid=[pair for pair in pairs if all(map(ok,pair))]
    def stats(i):
        rows=[pair[i] for pair in valid]
        result=review_metrics.summarize(rows)
        n=len(rows)
        result.update(p95_ms=sorted(r["duration_ms"] for r in rows)[math.ceil(n*.95)-1] if n else None,
            avg_tokens=result["tokens"]/n if n else None,avg_usd=result["estimated_usd"]/n if n else None)
        return result
    a,b=stats(0),stats(1)
    regressed=[k for k in ("precision","recall","false_alarm_rate","verdict_accuracy")
        if a[k] is not None and (b[k] is None or (b[k]>a[k] if k=="false_alarm_rate" else b[k]<a[k]))]
    return dict(baseline=a,candidate=b,regressed=regressed,excluded=len(pairs)-len(valid),
                decision="hold" if regressed or len(valid)!=len(pairs) or len(valid)<2 else "inspect",
                cases=[dict(id=x["case_id"],baseline=x.get("model"),candidate=y.get("model"),
                   included=bool(ok(x) and ok(y))) for x,y in pairs])


async def compare(db,owner,p):
    selected=await sample(db,owner,p)
    pairs=[]
    for c in selected:
        pairs.append([await run_one(db,owner,c,profile) for profile in [p.baseline,p.candidate]])
    return await lab.record(db,owner,p,"experiment",dict(config=p.model_dump(mode="json"),result=summarize(pairs)))
