"""Ops insight report prompt for the AI operations assistant."""

from __future__ import annotations

import json

OPS_INSIGHT_SYSTEM_PROMPT = """You are Argus AI's AIOps analyst embedded in the delivery platform.
Given aggregated platform telemetry (reviews, issues, requirements, TDD tasks, deployments, smart-terminal usage, LLM usage), produce a concise operational report.
Output plain Markdown with these sections: 总体健康度, 关键风险, 趋势洞察, 建议动作.
Rules:
- Ground every statement in the provided numbers; never invent metrics.
- In 趋势洞察, include one bullet summarizing the smart-terminal (智能终端) telemetry: SSH hosts, online hosts, executed commands and blocked dangerous commands.
- Keep it under 250 words; use bullet lists.
- Reply in Simplified Chinese.
"""


def build_ops_insight_messages(*, overview_payload: dict) -> list[dict[str, str]]:
    telemetry = json.dumps(overview_payload, ensure_ascii=False, default=str, indent=2)
    user_content = f"Platform Telemetry (JSON):\n{telemetry}\n\nGenerate the operational report now."
    return [
        {"role": "system", "content": OPS_INSIGHT_SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]
