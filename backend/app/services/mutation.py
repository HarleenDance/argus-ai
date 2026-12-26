"""Single syntax mutations. Infrastructure errors are never counted as killed mutants."""

import ast
from fastapi import HTTPException
from pydantic import Field
from . import lab


class Mutation(lab.Context):
    source: str = Field(min_length=1, max_length=16000)
    tests: str = Field(min_length=1, max_length=12000)
    limit: int = Field(default=4, ge=1, le=8)


OPS = {
    ast.Lt: ast.LtE,
    ast.LtE: ast.Lt,
    ast.Gt: ast.GtE,
    ast.GtE: ast.Gt,
    ast.Eq: ast.NotEq,
    ast.NotEq: ast.Eq,
    ast.Add: ast.Sub,
    ast.Sub: ast.Add,
    ast.Mult: ast.Div,
    ast.Div: ast.Mult,
    ast.Or: ast.And,
    ast.And: ast.Or,
}


def variants(source, limit):
    tree = lab.parse(source)
    seen = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Compare):
            targets = range(len(n.ops))
        elif isinstance(n, (ast.BinOp, ast.BoolOp)):
            targets = [None]
        else:
            continue
        for index in targets:
            old = n.op if index is None else n.ops[index]
            if type(old) not in OPS:
                continue
            before = ast.unparse(n)
            if index is None:
                n.op = OPS[type(old)]()
            else:
                n.ops[index] = OPS[type(old)]()
            try:
                code = ast.unparse(tree)
                after = ast.unparse(n)
            finally:
                if index is None:
                    n.op = old
                else:
                    n.ops[index] = old
            if code not in seen:
                seen.add(code)
                yield dict(line=n.lineno, before=before[:160], after=after[:160]), code
                if len(seen) >= limit:
                    return


async def run(owner, p):
    if not any(isinstance(n, ast.Assert) for n in ast.walk(lab.parse(p.tests))):
        raise HTTPException(422, "测试需要包含断言")
    baseline = await lab.suite(owner, p.source, p.tests)
    rows = []
    if baseline["status"] == "passed":
        for meta, code in variants(p.source, p.limit):
            result = await lab.suite(owner, code, p.tests)
            rows.append(
                {
                    **meta,
                    "state": {"failed": "killed", "passed": "survived"}.get(result["status"], "unknown"),
                    "ms": result["ms"],
                    "output": result["output"][-600:],
                }
            )
    killed = sum(r["state"] == "killed" for r in rows)
    valid = sum(r["state"] != "unknown" for r in rows)
    return dict(
        baseline=baseline,
        rows=rows,
        killed=killed,
        valid=valid,
        score=killed / valid if valid else None,
        source_hash=lab.digest(p.source),
        tests_hash=lab.digest(p.tests),
    )
