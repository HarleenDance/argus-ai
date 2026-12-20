"""Read-only evidence from a bounded virtual workspace. Never follow host paths."""
from __future__ import annotations

import ast
import hashlib
import json
import re
from collections import defaultdict
from pathlib import PurePosixPath

from fastapi import HTTPException

from app.services.diff_processor import process_diff
from app.services.quality_plan import workspace

SECRET = re.compile(
    r"(?i)(?:credential|password|api[_-]?key|access[_-]?token|private[_-]?key|"
    r"auth[_-]?token|client[_-]?secret|bearer\s+\S|-----BEGIN|gh[pousr]_\w{15}|sk-[\w-]{18})"
)
WORD = re.compile(r"[A-Za-z_]\w{2,63}")
HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")


async def snapshot(db, owner, folder):
    if (not folder.isprintable() or "\\" in folder or ":" in folder or
            any(not p or p.startswith(".") for p in folder.split("/"))):
        raise HTTPException(422, "请选择本人工作区中的相对目录")
    files, _ = await workspace(db, owner, folder)
    safe = {}
    for key, source in files.items():
        path = key.removeprefix(folder + "/")
        if (not path or "\\" in path or ":" in path or any(
            not p or p.startswith(".") or p.lower() in {"secrets", "secrets.py", "secret.py", "private"}
            for p in path.split("/")
        ) or SECRET.search(path) or SECRET.search(source) or len(source) > 100_000):
            continue
        safe[path] = source
    if not safe:
        raise HTTPException(422, "目录内没有可用源码，请先导入代码并检查目录和敏感信息")
    fingerprint = hashlib.sha256(json.dumps(safe, sort_keys=True).encode()).hexdigest()
    return safe, fingerprint


def matches_hunks(source, section):
    """All visible post-image lines must agree, including unchanged context."""
    line = None
    checked = 0
    for value in section.splitlines():
        header = HUNK.match(value)
        if header:
            line = int(header[1])
        elif line is not None and value.startswith(("+", " ")):
            if not (1 <= line <= len(source)) or source[line - 1] != value[1:]:
                return False
            checked += 1
            line += 1
    return checked > 0


class Context:
    def __init__(self, files, diff):
        self.files = {path: text.splitlines() for path, text in files.items()}
        self.changed = set()
        self.visible = set()
        self.symbols = defaultdict(list)
        self.scopes = defaultdict(list)
        self.warnings = []
        for section in process_diff(diff).kept_files:
            path = section.file_path
            if not matches_hunks(self.files.get(path, []), section.raw_section):
                self.warnings.append(path)
                continue
            self.changed.update((path, line) for line, _ in section.added_lines)
            number = None
            for row in section.raw_section.splitlines():
                header = HUNK.match(row)
                if header:
                    number = int(header[1])
                elif number is not None and row.startswith(("+", " ")):
                    self.visible.add((path, number))
                    number += 1
        self.parse_errors = []
        for path, text in files.items():
            if PurePosixPath(path).suffix != ".py":
                continue
            try:
                tree = ast.parse(text)
            except (SyntaxError, ValueError, RecursionError, OverflowError, MemoryError):
                self.parse_errors.append(path)
                continue
            for node in ast.walk(tree):
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    self.symbols[node.name].append((path, node.lineno, "definition"))
                    self.scopes[path].append((node.lineno, node.end_lineno or node.lineno, node.name))
                elif isinstance(node, ast.Call):
                    name = getattr(node.func, "id", getattr(node.func, "attr", None))
                    if name:
                        self.symbols[name].append((path, node.lineno, "caller"))

    def anchor(self, item):
        key = (item.file_path, item.line_number)
        if key not in self.changed or self.warnings:
            return None
        line = self.files[key[0]][key[1] - 1]
        if not line.strip() or line.strip() not in [s.strip() for s in item.evidence_snippet.splitlines()]:
            return None
        return self.cite(*key, "change")

    def cite(self, path, line, kind):
        text = self.files[path][line - 1]
        if len(text) > 320 or not text.strip():
            return None
        return {"path": path, "line": line, "text": text, "kind": kind,
                "new": (path, line) not in self.visible}

    def supports(self, anchor, evidence, refs):
        """A line number alone is insufficient. Require a shared symbol near a cited line."""
        generic = {"return", "self", "True", "False", "None", "value", "values", "data", "result",
                   "this", "const", "function", "class", "def", "async", "await", "else", "import"}
        names = set(WORD.findall(anchor["text"])) - generic
        names.update(name for start, end, name in self.scopes[anchor["path"]]
                     if start <= anchor["line"] <= end)
        return any(
            names.intersection(WORD.findall(ref["text"]))
            and any(proof["path"] == ref["path"] and abs(proof["line"] - ref["line"]) <= 2
                    for proof in evidence)
            for ref in refs
        )

    def search(self, terms, limit=24):
        """AST definitions and call sites first, then bounded literal matches."""
        words = list(dict.fromkeys(t for t in terms if WORD.fullmatch(t)))[:6]
        hits = []
        for term in words:
            hits.extend(self.symbols[term][:4])
        if words:
            for path, lines in self.files.items():
                for n, line in enumerate(lines, 1):
                    if any(w in line for w in words):
                        hits.append((path, n, "match"))
                        if len(hits) >= 40:
                            break
                if len(hits) >= 40:
                    break
        result = {}
        for path, n, kind in hits:
            for line in [n, n - 1, n + 1, n + 2]:
                if 1 <= line <= len(self.files[path]):
                    ref = self.cite(path, line, kind if line == n else "context")
                    if ref and ref["new"]:
                        result.setdefault((path, line), ref)
                        if len(result) >= limit:
                            return list(result.values())
        return list(result.values())
