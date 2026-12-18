"""Prompt templates and message builders for Argus AI."""

from __future__ import annotations

from app.prompts.code_review import CODE_REVIEW_SYSTEM_PROMPT, build_code_review_messages
from app.prompts.fix_prompt_gen import (
    FIX_PROMPT_SYSTEM_PROMPT,
    LLMFixPromptOutput,
    build_fix_prompt_messages,
)

__all__ = [
    "CODE_REVIEW_SYSTEM_PROMPT",
    "FIX_PROMPT_SYSTEM_PROMPT",
    "LLMFixPromptOutput",
    "build_code_review_messages",
    "build_fix_prompt_messages",
]
