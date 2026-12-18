"""Deterministic static contract checker for TDD test/implementation pairs.

Executes no untrusted code: it validates syntax and the naming contract between
pytest-style test functions (test_<target>_*) and implementation symbols.
"""

from __future__ import annotations

import ast
from dataclasses import dataclass


@dataclass(frozen=True)
class TestRunResult:
    status: str  # "passed" | "failed"
    output: str


def _extract_python_defs(source: str) -> tuple[set[str], set[str], str | None]:
    """Return (function names, class names, syntax error message)."""
    try:
        tree = ast.parse(source)
    except SyntaxError as exc:
        return set(), set(), f"SyntaxError: {exc.msg} (line {exc.lineno})"

    functions: set[str] = set()
    classes: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            functions.add(node.name)
        elif isinstance(node, ast.ClassDef):
            classes.add(node.name)
    return functions, classes, None


def _unmatched_tests(test_functions: set[str], impl_symbols: set[str]) -> list[str]:
    """Tests whose pytest name references no implementation symbol.

    A test ``test_<remainder>`` is satisfied by symbol ``S`` when the remainder
    equals ``S`` or starts with ``S_`` (standard test_<target>[_scenario] naming).
    """
    unmatched: list[str] = []
    for name in sorted(test_functions):
        if name == "test_":
            unmatched.append(name)
            continue
        remainder = name[len("test_") :]
        matched = any(
            remainder == symbol or remainder.startswith(symbol + "_")
            for symbol in impl_symbols
        )
        if not matched:
            unmatched.append(name)
    return unmatched


def run_static_tests(
    *,
    test_code: str,
    implementation_code: str,
    language: str,
) -> TestRunResult:
    """Run deterministic static contract validation on a TDD pair."""
    output_lines: list[str] = []

    if not (test_code or "").strip():
        return TestRunResult("failed", "FAIL: test suite is empty - generate tests first (TDD red phase).")
    if not (implementation_code or "").strip():
        return TestRunResult(
            "failed",
            "FAIL: implementation module is empty - generate code after tests (TDD green phase).",
        )

    if language.lower() in ("python", "py"):
        test_funcs, _test_classes, test_err = _extract_python_defs(test_code)
        impl_funcs, impl_classes, impl_err = _extract_python_defs(implementation_code)

        if test_err:
            return TestRunResult("failed", f"FAIL: test suite does not compile: {test_err}")
        if impl_err:
            return TestRunResult("failed", f"FAIL: implementation does not compile: {impl_err}")

        tests = sorted(name for name in test_funcs if name.startswith("test_"))
        if not tests:
            return TestRunResult(
                "failed",
                "FAIL: no test_* functions found - pytest requires test-prefixed functions.",
            )
        output_lines.append(f"collected {len(tests)} test(s): {', '.join(tests[:12])}")

        expected = _unmatched_tests(set(tests), impl_funcs | impl_classes)
        if expected:
            output_lines.append(
                "FAIL: tests reference no implementation symbol (expected test_<symbol>[_scenario] naming): "
                + ", ".join(f"`{m}`" for m in expected[:10])
            )
            output_lines.append("1 failed (static contract check)")
            return TestRunResult("failed", "\n".join(output_lines))

        has_assert = "assert" in test_code
        output_lines.append(
            "assert statements present: yes" if has_assert else "assert statements present: NO (placeholder tests)"
        )
        output_lines.append(
            f"{len(tests)} passed (static contract check: syntax + naming contract between tests and implementation)"
        )
        return TestRunResult("passed", "\n".join(output_lines))

    # Non-Python languages: lightweight structural validation.
    combined = f"{test_code}\n{implementation_code}"
    has_test_marker = any(
        marker in test_code for marker in ("test", "Test", "spec", "describe", "it(")
    )
    if not has_test_marker:
        return TestRunResult(
            "failed",
            "FAIL: test file contains no recognizable test declarations for this language.",
        )
    output_lines.append("language: " + language)
    output_lines.append("structural validation: test markers found, implementation present")
    output_lines.append(
        "passed (lightweight static check - runtime execution is not enabled for non-Python languages)"
    )
    return TestRunResult("passed", "\n".join(output_lines))
