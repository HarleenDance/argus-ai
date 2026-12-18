"""Python execution through the configured bounded runner."""
from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass
from uuid import UUID

from app.services.python_runner import execute, mode

logger = logging.getLogger(__name__)

MAX_CODE_LENGTH = 5000
TIMEOUT_SECONDS = 5.0
OUTPUT_CAP_CHARS = 4000

MAX_TDD_CHARS = 40000
TDD_TIMEOUT_SECONDS = 12.0

# Generated runner executed inside the sandbox temp dir. It reads the TDD pair
# from fixed filenames, registers the implementation under every module name
# the test suite imports, then calls each ``test_*`` function and reports a
# pytest-style summary. Exit codes: 0 = all passed, 1 = failures, 2 = setup
# error (import of third-party dependency etc. -> caller falls back).
# A sys.settrace hook counts executed implementation lines and prints a
# ``TDD-COVERAGE: <percent>`` marker the caller parses into the gate check.
_TDD_RUNNER_SOURCE = """\
import ast
import sys
import traceback
import types

IMPL = open("impl_module.py", encoding="utf-8").read()
TEST = open("test_module.py", encoding="utf-8").read()

def fail_setup(reason):
    print("TDD-SETUP-ERROR: " + reason)
    sys.exit(2)

try:
    tree = ast.parse(TEST)
except SyntaxError as exc:
    fail_setup("test suite does not compile: %s (line %s)" % (exc.msg, exc.lineno))

dep_names = set()
for node in tree.body:
    if isinstance(node, ast.Import):
        for alias in node.names:
            dep_names.add(alias.name.split(".")[0])
    elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
        dep_names.add(node.module.split(".")[0])

candidates = sorted(name for name in dep_names if name not in sys.stdlib_module_names)
if not candidates:
    fail_setup("no local module import found in test suite; cannot bind implementation")

loaded = []
for name in candidates:
    try:
        probe = __import__(name)
    except ImportError:
        continue
    if getattr(probe, "__file__", None) is not None:
        fail_setup("test suite imports third-party/local dependency '%s' which the sandbox cannot provide" % name)

try:
    impl_tree = ast.parse(IMPL)
except SyntaxError as exc:
    fail_setup("implementation does not compile: %s (line %s)" % (exc.msg, exc.lineno))

impl_names = set()
for node in ast.walk(impl_tree):
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        impl_names.add(node.name)

# --- Coverage instrumentation -------------------------------------------
IMPL_FILENAME = "impl_module.py"
impl_stmt_lines = set()
for node in ast.walk(impl_tree):
    if isinstance(node, ast.stmt):
        if (
            isinstance(node, ast.Expr)
            and isinstance(node.value, ast.Constant)
            and isinstance(node.value.value, str)
        ):
            continue  # docstring lines are not executable
        impl_stmt_lines.add(node.lineno)
covered_lines = set()

def _tracer(frame, event, arg):
    if event == "line" and frame.f_code.co_filename == IMPL_FILENAME:
        covered_lines.add(frame.f_lineno)
    return _tracer

for name in candidates:
    module = types.ModuleType(name)
    module.__dict__["__name__"] = name
    code = compile(IMPL, IMPL_FILENAME, "exec")
    sys.settrace(_tracer)
    exec(code, module.__dict__)
    sys.settrace(None)
    sys.modules[name] = module
    loaded.append(name)

tmod = types.ModuleType("test_module_under_sandbox")
try:
    exec(compile(TEST, "test_module.py", "exec"), tmod.__dict__)
except ImportError as exc:
    fail_setup("test suite import failed: %s" % exc)

tests = sorted(
    name
    for name in dir(tmod)
    if name.startswith("test_") and callable(getattr(tmod, name))
)
if not tests:
    fail_setup("no test_* functions found in test suite")

passed = 0
failed = 0
failures = []
sys.settrace(_tracer)
try:
    for name in tests:
        try:
            result = getattr(tmod, name)()
            if result is not None and hasattr(result, "__await__"):
                fail_setup("async test functions are not supported by the sandbox runner")
            passed += 1
            print("PASSED %s" % name)
        except Exception:
            failed += 1
            failures.append(name)
            print("FAILED %s" % name)
            tb = traceback.format_exc().strip().splitlines()
            print("\\n".join(tb[-4:]))
finally:
    sys.settrace(None)

print("collected %d test(s): %s" % (len(tests), ", ".join(tests[:12])))
print("implementation symbols: %s" % ", ".join(sorted(impl_names)[:12]))
print("summary: %d passed, %d failed" % (passed, failed))
total_lines = len(impl_stmt_lines)
cov_percent = (100.0 * len(covered_lines & impl_stmt_lines) / total_lines) if total_lines else 100.0
print("TDD-COVERAGE: %.1f" % cov_percent)
sys.exit(1 if failed else 0)
"""


@dataclass(frozen=True)
class SandboxResult:
    ok: bool
    output: str
    duration_ms: int
    timed_out: bool


@dataclass(frozen=True)
class TDDSuiteResult:
    """Outcome of a sandboxed TDD pair execution.

    ``mode`` is "executed" when the suite genuinely ran inside the sandbox,
    "fallback" for a development setup issue, "blocked" for an incomplete
    run which must not be promoted to a successful static check.
    """

    mode: str  # "executed" | "fallback" | "blocked"
    status: str  # "passed" | "failed"
    output: str
    duration_ms: int
    reason: str = ""
    # Line coverage of the implementation module measured via ``sys.settrace``
    # inside the sandbox runner. ``None`` when the suite did not genuinely
    # execute (fallback mode) so no number can be trusted.
    coverage_percent: float | None = None


async def run_sandbox_code(code: str, *, user_id: UUID | None) -> SandboxResult:
    """Execute a Python snippet in the restricted interpreter and return output."""
    code = (code or "").strip()
    if not code:
        return SandboxResult(ok=False, output="代码为空", duration_ms=0, timed_out=False)
    if len(code) > MAX_CODE_LENGTH:
        return SandboxResult(
            ok=False,
            output=f"代码超过长度上限（{MAX_CODE_LENGTH} 字符）",
            duration_ms=0,
            timed_out=False,
        )

    t0 = time.perf_counter()
    result = await execute(code, TIMEOUT_SECONDS)
    duration_ms = int((time.perf_counter() - t0) * 1000)
    logger.info("Sandbox user=%s mode=%s exit=%s duration=%s", user_id, mode(), result.code, duration_ms)
    return SandboxResult(ok=result.code == 0, output=result.text[:OUTPUT_CAP_CHARS] or "(无输出)",
                         duration_ms=duration_ms, timed_out=result.timed_out)


async def run_tdd_suite(
    test_code: str,
    implementation_code: str,
    *,
    user_id: UUID | None,
) -> TDDSuiteResult:
    """Genuinely execute a TDD test/implementation pair in the sandbox.

    Only the development runner may fall back to contract checks on setup errors.
    Runtime limits and unavailable execution backends fail closed.
    """

    test_code = (test_code or "").strip()
    implementation_code = (implementation_code or "").strip()
    if not test_code:
        return TDDSuiteResult(
            mode="fallback" if mode() == "local" else "blocked",
            status="failed",
            output="",
            duration_ms=0,
            reason="test suite is empty",
        )
    if not implementation_code:
        return TDDSuiteResult(
            mode="fallback" if mode() == "local" else "blocked",
            status="failed",
            output="",
            duration_ms=0,
            reason="implementation is empty",
        )
    if len(test_code) + len(implementation_code) > MAX_TDD_CHARS:
        return TDDSuiteResult(
            mode="fallback" if mode() == "local" else "blocked",
            status="failed",
            output="",
            duration_ms=0,
            reason=f"pair exceeds {MAX_TDD_CHARS} chars",
        )

    t0 = time.perf_counter()
    # No host mounts or code in process arguments. Both files live only in the runner.
    source = (f"open('impl_module.py','w',encoding='utf-8').write({implementation_code!r})\n"
              f"open('test_module.py','w',encoding='utf-8').write({test_code!r})\n"
              + _TDD_RUNNER_SOURCE)
    result = await execute(source, TDD_TIMEOUT_SECONDS)
    duration_ms = int((time.perf_counter() - t0) * 1000)
    logger.info("TDD user=%s mode=%s exit=%s duration=%s", user_id, mode(), result.code, duration_ms)
    if result.blocked or result.code == 2:
        reason = (result.text or "setup error").splitlines()[0][:500]
        return TDDSuiteResult(mode="blocked" if result.blocked or mode() != "local" else "fallback",
                              status="failed", output="", duration_ms=duration_ms, reason=reason)
    matches = re.findall(r"TDD-COVERAGE:\s*([0-9]+(?:\.[0-9]+)?)", result.text)
    coverage = min(100.0, float(matches[-1])) if matches else None
    return TDDSuiteResult(
        mode="executed", status="passed" if result.code == 0 else "failed",
        output=(f"sandbox: 真实执行 TDD 测试套件（{mode()}）\n" + result.text)[:OUTPUT_CAP_CHARS],
        duration_ms=duration_ms, coverage_percent=coverage,
    )
