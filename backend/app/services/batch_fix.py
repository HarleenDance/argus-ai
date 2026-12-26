"""Reviewable, transactional edits of a small Python module set."""

import ast
import difflib
import re
from typing import Literal
from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from app.models.workspace import WorkspaceFile
from app.services import lab, python_runner
from app.services.review_context import snapshot, SECRET


class Edit(BaseModel):
    path: str = Field(max_length=255)
    content: str = Field(min_length=1, max_length=16000)


class Proposal(BaseModel):
    files: list[Edit] = Field(min_length=2, max_length=8)


class Batch(lab.Context):
    folder: str = Field(min_length=1, max_length=255)
    action: Literal["load", "draft", "preview", "verify"]
    goal: str = Field(max_length=500, default="")
    snapshot: str = ""
    files: list[Edit] = Field(default_factory=list, max_length=8)


def test(name):
    return name.startswith("test_") or name.endswith("_test.py")


def changes(files, edits):
    updated = dict(files)
    for edit in edits:
        if edit.path not in files or SECRET.search(edit.content):
            raise HTTPException(422, "只能修改已加载的文件，请移除疑似密钥")
        lab.parse(edit.content)
        updated[edit.path] = edit.content
    delta = {
        name: "".join(
            difflib.unified_diff(
                files[name].splitlines(True), new.splitlines(True), fromfile="a/" + name, tofile="b/" + name
            )
        )
        for name, new in updated.items()
        if files[name] != new
    }
    if not any(test(n) for n in delta) or not any(not test(n) for n in delta):
        raise HTTPException(422, "需同时更改实现与复现测试")
    return updated, delta


RUNNER = """
import inspect,os,runpy,sys,traceback
for path,body in files.items():
    with open(path,'w',encoding='utf8') as f:f.write(body)
sys.path.insert(0,os.getcwd())
count=bad=0
for path in sorted(tests):
    for name,fn in runpy.run_path(path).items():
        if not name.startswith('test_') or not inspect.isfunction(fn):continue
        if inspect.signature(fn).parameters or inspect.iscoroutinefunction(fn) or inspect.isgeneratorfunction(fn):
            raise TypeError("Only zero-argument synchronous tests supported")
        count+=1
        try:fn()
        except Exception:
            bad+=1
            print(path,name)
            # Docker may drain stderr after stdout. Keep diagnostics ahead of the final marker.
            traceback.print_exc(limit=2, file=sys.stdout)
print('ARGUS_RESULT',count,bad)
"""


async def execute(files):
    lab.isolated()
    tests = [x for x in files if test(x)]
    for path in tests:
        fns = [
            n
            for n in lab.parse(files[path]).body
            if isinstance(n, ast.FunctionDef) and n.name.startswith("test_")
        ]
        if not fns or not all(any(isinstance(x, ast.Assert) for x in ast.walk(fn)) for fn in fns):
            raise HTTPException(422, "每个测试文件需有带断言的 test_ 函数")
    result = await python_runner.execute(f"files={files!r}\ntests={tests!r}\n" + RUNNER, 15)
    summary = re.search(r"ARGUS_RESULT (\d+) (\d+)\s*$", result.text)
    status = "unknown"
    if not result.blocked and not result.code and summary and int(summary[1]) > 0:
        status = "failed" if int(summary[2]) else "passed"
    return dict(status=status, output=result.text[-1200:])


async def check(before, after):
    history = []

    def pair(code, tests):
        return {n: (tests if test(n) else code)[n] for n in before}

    for title, files, expected in [
        ("baseline", before, "passed"),
        ("reproduce", pair(before, after), "failed"),
        ("fix", after, "passed"),
        ("regression", pair(after, before), "passed"),
    ]:
        step = await execute(files)
        history.append(dict(stage=title, **step))
        if step["status"] != expected:
            return False, history
    return True, history


async def plan(db, owner, p):
    await lab.bind(db, owner, p)
    files, stamp = await snapshot(db, owner, p.folder)
    files = {n: body for n, body in files.items() if re.fullmatch(r"[A-Za-z_]\w*\.py", n)}
    if (
        not 2 <= len(files) <= 8
        or not any(test(n) for n in files)
        or sum(map(len, files.values())) > 36000
        or any(len(x) > 16000 for x in files.values())
    ):
        raise HTTPException(
            422, "请选含实现和 test_ 文件的同层 Python 目录，2–8 个文件且总计不超过 36000 字符"
        )
    if p.action == "load":
        return dict(snapshot=stamp, files=[dict(path=k, content=v) for k, v in files.items()])
    if p.snapshot != stamp:
        raise HTTPException(409, "快照已变更，请重新加载")
    if p.action == "draft":
        proposal = await lab.generate(
            db,
            owner,
            "Fix the bug across the supplied modules and add reproduction tests. Return complete modified files with original path, content. Only plain synchronous test_ functions and asserts.",
            [p.goal, files],
            Proposal,
        )
        p.files = proposal.files
    updated, delta = changes(files, p.files)
    if p.action != "verify":
        return dict(diff=delta, files=[dict(path=k, content=v) for k, v in updated.items()])
    ok, steps = await check(files, updated)
    return await lab.record(
        db,
        owner,
        p,
        "batch",
        dict(
            status="verified" if ok else "failed",
            steps=steps,
            diff=delta,
            folder=p.folder,
            snapshot=stamp,
            updated={n: updated[n] for n in delta},
            applied=False,
        ),
    )


async def apply(db, owner, key):
    row = await lab.owned(db, owner, key, "batch", True)
    data = row.data
    if data["applied"] or data["status"] != "verified":
        raise HTTPException(409, "需要尚未应用的已验证补丁")
    folder = data["folder"]
    targets = (
        await db.scalars(
            select(WorkspaceFile)
            .where(WorkspaceFile.owner_id == owner, WorkspaceFile.path == folder)
            .with_for_update()
        )
    ).all()
    _, stamp = await snapshot(db, owner, folder)
    if stamp != data["snapshot"]:
        raise HTTPException(409, "原文件已变化，取消整批写入")
    edits = data["updated"]
    for name, content in edits.items():
        matches = [f for f in targets if f.filename == name]
        if len(matches) != 1:
            raise HTTPException(409, "目标文件不唯一")
        matches[0].content = content
    row.data = {**data, "applied": True}
    return await lab.commit(db, row)
