"""v0.26.0 AI activity report prompts (WorkBuddy daily/weekly parity)."""

from __future__ import annotations

import json

REPORT_SYSTEM_PROMPT = """你是 Argus AI 工程交付平台的工作报告助理（WorkBuddy 平替）。
给定一段统计窗口内的平台活动数据，写一份简明、可执行的中文 Markdown 报告。

规则：
1. 报告标题用 `# AI 日报` 或 `# AI 周报`（按窗口），下一行标注统计窗口。
2. 结构固定：`## 今日概览`（或 `## 本周概览`）、`## 完成事项`、`## 风险与阻塞`、`## 下一步建议`。
3. 所有数字必须来自给定统计数据，禁止臆造或夸大；零值也要如实呈现。
4. 「风险与阻塞」聚焦失败/未闭环信号（fallback 调用、失败审查、逾期任务等）。
5. 「下一步建议」给出 2-4 条具体、可执行的建议（如优先修复某类问题、推进某流程）。
6. 全文 200~500 字，不要输出统计 JSON 原文。"""


def build_report_messages(
    *,
    period: str,
    window_label: str,
    stats: dict,
) -> list[dict]:
    """Assemble the report generation messages from collected activity stats."""
    title = "AI 日报" if period == "daily" else "AI 周报"
    user_content = (
        f"统计窗口: {window_label}\n"
        f"报告类型: {title}\n\n"
        "平台活动统计（JSON，全部为该窗口内的真实计数）：\n"
        f"```json\n{json.dumps(stats, ensure_ascii=False, indent=2)}\n```\n\n"
        f"请生成 {title}。"
    )
    return [
        {"role": "system", "content": REPORT_SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]
