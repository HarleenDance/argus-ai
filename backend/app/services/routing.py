"""User-selected providers only. Deterministic cost estimates do not imply equal quality."""

import hashlib
import math
import re
from fastapi import HTTPException
from app.services.diff_processor import process_diff
from app.services.verification import verifier
from app.core.config import settings


def price(p, tokens):
    rates = (p.input_cost_per_1m, p.output_cost_per_1m)
    if not all(math.isfinite(r) and r > 0 for r in rates):
        return None
    return round((tokens * rates[0] + 1000 * rates[1]) / 1_000_000, 8)


def decide(diff, small, large):
    parsed = process_diff(diff, max_chars=settings.MAX_DIFF_CHARS)
    text = parsed.processed_diff
    changes = sum(
        1 for s in text.splitlines() if s.startswith(("+", "-")) and not s.startswith(("+++", "---"))
    )
    reasons = []
    if parsed.diff_truncated or changes > 100 or len(text) > 8000:
        reasons.append("较大或截断的变更")
    if len(parsed.kept_files) > 3:
        reasons.append("跨多个文件")
    if re.search(
        r"auth|payment|permission|transaction|migration|billing|concurrent|lock|支付|权限|并发|事务",
        text,
        re.I,
    ):
        reasons.append("涉及需重点核对的关键词")
    tokens = 600 + math.ceil(len(text) / 3)
    low, high = price(small, tokens), price(large, tokens)
    if not reasons:
        if low is None or high is None:
            reasons.append("单价缺失或为零，保守使用复杂任务模型")
        elif low >= high:
            reasons.append("候选模型没有价格优势")
    use_large = bool(reasons)
    return dict(
        role="complex" if use_large else "economy",
        changed_lines=changes,
        files=len(parsed.kept_files),
        reasons=reasons or ["小范围变更，轻量候选估价较低"],
        input_estimate=tokens,
        economy_usd=low,
        complex_usd=high,
    )


def selected(key, provider):
    return dict(
        provider_id=str(key),
        model=provider.model,
        endpoint=hashlib.sha256(provider.base_url.encode()).hexdigest(),
    )


async def plan(db, owner, payload):
    policy = payload.routing
    a = await verifier(db, owner, policy.economy)
    b = await verifier(db, owner, policy.complex)
    if a.model.casefold() == b.model.casefold():
        raise HTTPException(422, "两档主审需选择不同模型")
    route = decide(payload.raw_diff, a, b)
    key, p = (policy.economy, a) if route["role"] == "economy" else (policy.complex, b)
    if payload.verification:
        peer = await verifier(db, owner, payload.verification.provider_id)
        if peer.model.casefold() == p.model.casefold():
            raise HTTPException(422, "路由选中的主审与复核模型重合，请更换复核模型")
    return {**route, **selected(key, p)}


async def resolve(db, owner, route):
    p = await verifier(db, owner, route["provider_id"])
    if any(route.get(k) != v for k, v in selected(route["provider_id"], p).items()):
        raise HTTPException(409, "模型配置已变化，请重新提交")
    return p


async def replay(db, owner, payload):
    from sqlalchemy import select
    from app.models.review import Review, ReviewIssue

    if (
        not (payload.replay_of and payload.primary_provider_id)
        or payload.routing
        or payload.verification
        or payload.use_memory
    ):
        raise HTTPException(422, "对比重跑仅允许指定原报告与一个主审模型")
    original = await db.scalar(select(Review).where(Review.id == payload.replay_of, Review.owner_id == owner))
    if not original:
        raise HTTPException(404, "未找到原报告")
    if original.status != "completed" or original.raw_diff != payload.raw_diff:
        raise HTTPException(409, "仅能从已完成的原报告按相同变更重跑")
    provider = await verifier(db, owner, payload.primary_provider_id)
    issues = (await db.scalars(select(ReviewIssue).where(ReviewIssue.review_id == original.id))).all()
    baseline = dict(
        id=str(original.id),
        model=original.model_used,
        verdict=original.verdict,
        cost=float(original.estimated_cost_usd),
        tokens=original.total_tokens,
        ms=original.duration_ms,
        fallback=original.is_fallback,
        verified=bool(original.verification_trace),
        issues=[dict(path=i.file_path, line=i.line_number, title=i.title) for i in issues],
    )
    payload.repo_name, payload.branch, payload.commit_sha = (
        original.repo_name,
        original.branch,
        original.commit_sha,
    )
    payload.title = original.title
    return dict(
        baseline=baseline,
        route={
            **selected(payload.primary_provider_id, provider),
            "role": "replay",
            "reasons": ["同一变更单模型重跑，未继承知识、缺陷记忆或复核"],
        },
    )
