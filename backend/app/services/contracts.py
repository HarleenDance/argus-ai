"""Bounded OpenAPI 3 JSON comparison. No external references are fetched."""

import json
from fastapi import HTTPException
from pydantic import Field
from .lab import Context, digest


class Contract(Context):
    before: dict
    after: dict
    folder: str = Field(default="", max_length=255)


def signatures(doc):
    if len(json.dumps(doc)) > 500000 or not str(doc.get("openapi", "")).startswith("3."):
        raise ValueError
    result = {}
    budget = 5000

    def resolve(node):
        nonlocal budget
        budget -= 1
        if budget < 0:
            raise ValueError
        if "$ref" in node:
            pointer = node["$ref"]
            if not pointer.startswith("#/components/"):
                raise ValueError
            node = doc
            for k in pointer[2:].split("/"):
                node = node[k.replace("~1", "/").replace("~0", "~")]
            if "$ref" in node:
                raise ValueError
        return node

    def flatten(out, key, raw, required=False, level=0):
        n = resolve(raw)
        if level > 7 or any(k in n for k in ("oneOf", "allOf", "anyOf", "not", "$ref")):
            raise ValueError
        out[key] = (n.get("type", "object" if "properties" in n else "?"), required, n.get("enum"))
        for name, prop in n.get("properties", {}).items():
            flatten(out, key + "." + name, prop, name in n.get("required", []), level + 1)
        if "items" in n:
            flatten(out, key + "[]", n["items"], True, level + 1)

    for path, entry in doc["paths"].items():
        entry = resolve(entry)
        for method, op in entry.items():
            if method not in {"get", "head", "put", "delete", "post", "patch", "options", "trace"}:
                continue
            out = result[(method.upper(), path)] = {}
            for item in entry.get("parameters", []) + op.get("parameters", []):
                q = resolve(item)
                flatten(out, q["in"] + "." + q["name"], q["schema"], q.get("required", False))
            if "requestBody" in op:
                body = resolve(op["requestBody"])
                for media, info in body["content"].items():
                    flatten(out, "body." + media, info["schema"], body.get("required", False))
            for status, data in op["responses"].items():
                if status.startswith("2") or status == "default":
                    out["response." + status] = ("status", True, None)
                    for media, info in resolve(data).get("content", {}).items():
                        flatten(out, "response." + status + "." + media, info["schema"], True)
    return result


def compare(p, files):
    try:
        old, new = signatures(p.before), signatures(p.after)
        rows = []

        def flag(key, field, reason):
            if len(rows) >= 150:
                raise ValueError
            method, path = key
            rows.append(dict(method=method, path=path, field=field, reason=reason))

        for key, fields in old.items():
            if key not in new:
                flag(key, "*", "endpoint_removed")
                continue
            current = new[key]
            for k, (kind, required, choices) in fields.items():
                response = k.startswith("response.")
                if k not in current:
                    flag(key, k, "removed")
                    continue
                typ, req, values = current[k]
                if kind != typ:
                    flag(key, k, "type_changed")
                if required != req and response != req:
                    flag(key, k, "required_changed")
                if choices != values:
                    flag(key, k, "enum_changed")
            for k in current.keys() - fields.keys():
                if current[k][1] and not k.startswith("response."):
                    flag(key, k, "required_added")
        by_path = {}
        for r in rows:
            path = r["path"]
            if path not in by_path:
                prefix = path.split("{")[0].rstrip("/")
                by_path[path] = []
                if len(prefix) > 1:
                    for name, code in files.items():
                        if prefix in code:
                            line = code.count("\n", 0, code.index(prefix)) + 1
                            by_path[path].append(f"{name}:{line}")
                            if len(by_path[path]) >= 12:
                                break
            r["callers"] = by_path[path]
        return dict(
            rows=rows, operations=len(old), after_hash=digest(p.after), status="risk" if rows else "no_match"
        )
    except (KeyError, TypeError, ValueError, AttributeError, RecursionError) as exc:
        raise HTTPException(422, "请提供有界的 OpenAPI 3 JSON，暂不支持外部引用、递归和组合类型") from exc
