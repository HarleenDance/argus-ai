"""Read-only static graph. Name matches deliberately remain hypotheses."""

import ast
import re
from collections import defaultdict
from pathlib import PurePosixPath

from fastapi import HTTPException
from tree_sitter import Language, Parser
import tree_sitter_typescript as ts
import tree_sitter_go as go
import tree_sitter_java as java
import tree_sitter_javascript as js

LANG = {
    ".ts": ts.language_typescript,
    ".tsx": ts.language_tsx,
    ".go": go.language,
    ".java": java.language,
    ".js": js.language,
    ".jsx": js.language,
}
DEFS = {
    "function_declaration",
    "method_declaration",
    "method_definition",
    "function_definition",
    "generator_function_declaration",
    "constructor_declaration",
}
TABLE = re.compile(r"\b(?:from|join|update|insert\s+into|delete\s+from)\s+([\w.]+)", re.I)


def node(path, name, line, end, language, text):
    return dict(
        id=f"{path}:{line}:{name}",
        path=path,
        name=name,
        line=line,
        end=end,
        language=language,
        test=bool(
            re.search(r"(^|/)(tests?/|test_)|(_test|\.test|\.spec)\.", path, re.I)
            or name.startswith(("test_", "Test"))
        ),
        code=text[:700],
        calls=[],
        tables=[],
        routes=[],
    )


def python_nodes(path, source):
    tree = ast.parse(source)
    lines = source.splitlines()
    def imports(body, inherited):
        symbols, modules = (dict(d) for d in inherited)
        for entry in body:
            if isinstance(entry, ast.Import):
                for imp in entry.names:
                    key = imp.asname or imp.name.split(".")[0]
                    modules[key] = imp.name.replace(".", "/") if imp.asname else key
            if isinstance(entry, ast.ImportFrom):
                base = path.split("/")[: -entry.level] if entry.level else []
                package = "/".join(base + (entry.module or "").split(".")).rstrip("/")
                for imp in entry.names:
                    key = imp.asname or imp.name
                    symbols[key] = (package + ".py", imp.name)
                    modules[key] = "/".join(filter(None, (package, imp.name)))
        return symbols, modules

    global_imports = imports(tree.body, ({}, {}))
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        start = min([fn.lineno, *(d.lineno for d in fn.decorator_list)])
        item = node(path, fn.name, start, fn.end_lineno, "py", "\n".join(lines[start - 1 : fn.end_lineno]))
        item["routes"] = [
            ast.unparse(d)[:150]
            for d in fn.decorator_list
            if isinstance(d, ast.Call)
            and getattr(d.func, "attr", "") in {"get", "post", "put", "delete", "patch", "route"}
        ]
        aliases, modules = imports(fn.body, global_imports)
        for arg in [*fn.args.posonlyargs, *fn.args.args, *fn.args.kwonlyargs]:
            aliases.pop(arg.arg, None)
            modules.pop(arg.arg, None)

        def target(expr):
            if isinstance(expr, ast.Name):
                return expr.id, aliases.get(expr.id)
            if isinstance(expr, ast.Attribute):
                if isinstance(expr.value, ast.Name) and expr.value.id in modules:
                    return expr.attr, (modules[expr.value.id] + ".py", expr.attr)
                return expr.attr, None
            return "", None

        stack = list(fn.body)
        while stack:
            cur = stack.pop()
            if isinstance(cur, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                continue
            if isinstance(cur, ast.Call):
                name, binding = target(cur.func)
                if name:
                    item["calls"].append((name, cur.lineno, binding))
                if binding == ("asyncio.py", "to_thread") and cur.args:
                    callback, source = target(cur.args[0])
                    if callback:
                        item["calls"].append((callback, cur.args[0].lineno, source))
            if isinstance(cur, ast.Constant) and isinstance(cur.value, str):
                item["tables"].extend(TABLE.findall(cur.value)[:10])
            stack.extend(ast.iter_child_nodes(cur))
        yield item


def parsed_nodes(path, text, ext):
    tree = Parser(Language(LANG[ext]())).parse(text.encode())
    if tree.root_node.has_error:
        raise SyntaxError(path)
    stack = [(tree.root_node, None)]
    while stack:
        entry, parent = stack.pop()
        start = entry.start_point.row + 1
        if entry.type in DEFS or entry.type == "arrow_function":
            name = (entry.parent if entry.type == "arrow_function" else entry).child_by_field_name("name")
            if name:
                parent = node(
                    path,
                    name.text.decode(),
                    start,
                    entry.end_point.row + 1,
                    ext[1:],
                    entry.text[:1500].decode(errors="replace"),
                )
                yield parent
        elif parent and entry.type in {"call_expression", "method_invocation"}:
            ref = entry.child_by_field_name("function") or entry.child_by_field_name("name")
            if ref:
                parent["calls"].append((ref.text.decode().split(".")[-1], start, None))
        elif parent and "string" in entry.type:
            parent["tables"].extend(TABLE.findall(entry.text.decode())[:10])
        stack.extend((child, parent) for child in reversed(entry.named_children))


def graph(files):
    nodes, skipped, edges = [], [], []
    index = defaultdict(list)
    for path, source in sorted(files.items()):
        ext = PurePosixPath(path).suffix
        try:
            if ext == ".py":
                items = list(python_nodes(path, source))
            elif ext in LANG:
                items = list(parsed_nodes(path, source, ext))
            else:
                skipped.append(path)
                continue
        except (SyntaxError, RecursionError, ValueError, OverflowError):
            skipped.append(path)
            continue
        for item in items:
            if len(nodes) >= 2000:
                raise HTTPException(422, "目录超过 2000 个符号，请缩小目录")
            item["tables"] = sorted(set(item["tables"]))[:12]
            index[item["name"]].append(item)
            nodes.append(item)
    ambiguous = 0
    for item in nodes:
        for name, line, binding in item.pop("calls"):
            target_name = binding[1] if binding else name
            language = item["language"]
            same = {"js", "jsx", "ts", "tsx"} if language in {"js", "jsx", "ts", "tsx"} else {language}
            matches = [n for n in index[target_name] if n["language"] in same]
            local = [n for n in matches if n["path"] == (binding[0] if binding else item["path"])]
            candidates = local if binding or local else matches
            if len(candidates) != 1:
                ambiguous += int(len(candidates) > 1)
                continue
            kind = "import" if binding else "local" if local else "name"
            edges.append({"from": item["id"], "to": candidates[0]["id"], "line": line, "kind": kind})
            if len(edges) > 6000:
                raise HTTPException(422, "关系超过 6000 条，请缩小目录")
    return dict(nodes=nodes, edges=edges, skipped=skipped, ambiguous=ambiguous)


def impact(files, diff):
    """Reverse reachability with a shortest witness per symbol and explicit blind spots."""
    from collections import deque
    from app.services.diff_processor import process_diff
    from app.services.review_context import matches_hunks

    data = graph(files)
    parsed = process_diff(diff, max_chars=len(diff))
    warnings = [f"{p} · 忽略文件" for p in parsed.ignored_files]
    seeds = {}
    by_path = defaultdict(list)
    for node in data["nodes"]:
        by_path[node["path"]].append(node)
    for section in parsed.kept_files:
        path = section.file_path
        if not matches_hunks(files.get(path, "").splitlines(), section.raw_section):
            warnings.append(f"{path} · 无法核对改后快照")
            continue
        lines = {n for n, _ in section.added_lines}
        covered = set()
        for item in by_path[path]:
            hits = {n for n in lines if item["line"] <= n <= item["end"]}
            if hits:
                seeds[item["id"]] = min(hits)
                covered |= hits
        if not lines or lines - covered:
            warnings.append(f"{path} · 包含删除或符号范围外变更，请核对文件级影响")
        if any(s.startswith("-") and not s.startswith("--- ") for s in section.raw_section.splitlines()):
            warnings.append(f"{path} · 删除行的旧调用关系需要人工核对")
    if not parsed.kept_files:
        warnings.append("没有可分析的 unified diff")
    parents = defaultdict(list)
    for edge in data["edges"]:
        parents[edge["to"]].append(edge)
    todo = deque((key, [], line) for key, line in seeds.items())
    seen = set(seeds)
    rows = []
    while todo:
        key, via, line = todo.popleft()
        rows.append(
            {"id": key, "via": via, "changed_line": line, "inferred": any(e["kind"] == "name" for e in via)}
        )
        for edge in parents[key]:
            if edge["from"] in seen:
                continue
            if len(via) >= 6:
                warnings.append("调用链超过六层，结果已截断")
                continue
            seen.add(edge["from"])
            todo.append((edge["from"], [edge, *via], line))
    return {"rows": rows, "warnings": list(dict.fromkeys(warnings))}
