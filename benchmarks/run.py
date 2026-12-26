"""Replay review and caller benchmarks without executing samples or making model calls."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "backend"))

from app.llm.fallback import fallback_review_diff
from app.services.code_graph import impact


def read(name):
    return json.loads((HERE / name).read_text(encoding="utf8"))


def serialize(data):
    return json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + "\n"


def ratio(n, d):
    return round(n / d, 4) if d else None


def key(row):
    return hashlib.sha256(row["diff"].encode()).hexdigest()[:16]


def reviews(samples, predictions=None):
    keys = {key(r) for r in samples}
    if len(keys) != len(samples) or len({r["id"] for r in samples}) != len(samples):
        raise ValueError("Duplicate case")
    if predictions is not None:
        if not isinstance(predictions, dict) or predictions.keys() != keys or any(
            type(v) is not bool for v in predictions.values()
        ):
            raise ValueError("Expected a JSON object with exactly one boolean per exported key")
    rows = []
    for r in samples:
        if predictions is None:
            issues = fallback_review_diff(r["diff"]).issues
            evidence = [dict(line=i.line_number, category=i.category, title=i.title) for i in issues]
            found = bool(issues)
        else:
            found, evidence = predictions[key(r)], []
        outcome = ("T" if found == bool(r["expected"]) else "F") + ("P" if found else "N")
        rows.append(dict(id=r["id"], outcome=outcome, detected=found, evidence=evidence))
    counts = Counter(r["outcome"] for r in rows)
    tp, fp, tn, fn = (counts[k] for k in ("TP", "FP", "TN", "FN"))
    return dict(total=len(rows), tp=tp, fp=fp, tn=tn, fn=fn,
                precision=ratio(tp, tp+fp), recall=ratio(tp, tp+fn),
                false_positive_rate=ratio(fp, fp+tn), rows=rows)


def callers(fixture):
    files = fixture["files"]
    rows = []
    correct = proposed = expected = 0
    for p in fixture["probes"]:
        path, n = p["path"], p["line"]
        source = files[path].splitlines()[n-1]
        if "def " + p["seed"] + "(" not in source:
            raise ValueError("Probe source drifted")
        # Probe an existing definition line in the frozen file. This is not a historical patch.
        diff = f"--- a/{path}\n+++ b/{path}\n@@ -{n-1},0 +{n},1 @@\n+{source}\n"
        result = impact(files, diff)
        reached = {r["id"].rsplit(":", 1)[1] for r in result["rows"]}
        if p["seed"] not in reached or result["warnings"]:
            raise ValueError(p["seed"] + " was not analyzed cleanly")
        reached.remove(p["seed"])
        label = set(p["expected"])
        correct += len(reached & label)
        proposed += len(reached)
        expected += len(label)
        rows.append(dict(seed=p["seed"], detected=sorted(reached), missing=sorted(label-reached),
                         extra=sorted(reached-label)))
    return dict(total=len(rows), expected=expected, proposed=proposed, matched=correct,
                precision=ratio(correct, proposed), recall=ratio(correct, expected), rows=rows)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="fail on published result drift")
    mode.add_argument("--write", action="store_true", help="update published JSON and offline explorer")
    mode.add_argument("--export", action="store_true", help="print blind review inputs to stdout")
    mode.add_argument("--score", type=Path, help="score externally obtained boolean predictions")
    args = cli.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf8")
    samples = read("reviews.json")
    if args.export:
        print(serialize({key(r): dict(contract=r["contract"], diff=r["diff"]) for r in samples}))
        return
    if args.score:
        print(serialize(reviews(samples, json.loads(args.score.read_text(encoding="utf-8-sig")))))
        return
    fixture = read("impact.json")
    report = dict(dataset="argus-public-1", engine="fallback_review_diff + code_graph.impact",
                  hashes={f:hashlib.sha256(serialize(read(f)).encode()).hexdigest()
                          for f in ("reviews.json","impact.json")},
                  review=reviews(samples), impact=callers(fixture))
    for name in ("review", "impact"):
        print(name, {k:v for k,v in report[name].items() if k != "rows"})
    if not (args.check or args.write):
        return
    data = dict(report=report, before=read("before.json")["impact"], samples=samples, probes=fixture["probes"], revision=fixture["revision"])
    template = (HERE / "explorer.html").read_text(encoding="utf8")
    page = template.replace("/*DATA*/null", serialize(data).replace("<", r"\u003c"))
    for dest, content in [(HERE / "baseline.json", serialize(report)),
                          (HERE.parent / "frontend/public/benchmark.html", page)]:
        if args.check:
            if dest.read_text(encoding="utf8") != content:
                raise SystemExit(f"Baseline drift in {dest.name}. Inspect the diff before --write.")
        else:
            dest.write_text(content, encoding="utf8", newline="\n")


if __name__ == "__main__":
    main()
