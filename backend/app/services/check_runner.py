"""Run a fixed set of non-business Python examples on a configured execution node."""

import asyncio

from app.services import python_runner
from app.services.sandbox_service import run_tdd_suite


async def check() -> int:
    mode = python_runner.mode()
    if mode not in ("docker", "worker"):
        print("未运行。请在独立执行节点选择 docker 模式，或在已接入执行节点的后端选择 worker 模式。")
        return 2

    print(f"检查运行环境 {mode}", flush=True)
    sample = await python_runner.execute("import os; print(os.getuid(), 6 * 7)", 5)
    if sample.code or sample.text != "65534 42":
        print("未通过。请核对镜像、运行用户、执行节点与队列连接。")
        return 1
    print("已确认非特权运行用户和计算结果。", flush=True)

    for expected, status in [(42, "passed"), (0, "failed")]:
        pair = await run_tdd_suite(
            f"from sample_calc import answer\ndef test_answer():\n    assert answer() == {expected}",
            "def answer():\n    return 6 * 7", user_id=None,
        )
        if pair.mode != "executed" or pair.status != status or pair.coverage_percent != 100:
            print("未通过。请检查用例执行、失败识别和覆盖率。")
            return 1
    print("已确认测试通过、失败与覆盖率回传。", flush=True)

    large = await python_runner.execute("print('x' * 70000)", 5)
    if not large.blocked or "64 KiB" not in large.text:
        print("未通过。请检查输出限制。")
        return 1
    slow = await python_runner.execute("import time; time.sleep(8)", 5)
    if not slow.blocked or not slow.timed_out or "运行已中止" not in slow.text:
        print("未通过。未收到执行端超时中止结果。")
        return 1
    print("已确认输出超限与执行超时均会中止。")
    return 0


async def main() -> int:
    try:
        return await check()
    finally:
        if python_runner.mode() == "worker":
            from app.db.session import engine

            await engine.dispose()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
