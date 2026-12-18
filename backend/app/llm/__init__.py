"""LLM invocation client and deterministic fallback exports."""

from __future__ import annotations

from app.llm.client import LLMClient, LLMInvocationError, LLMStructuredResult, llm
from app.llm.fallback import fallback_review_diff, generate_fallback_fix_prompt

__all__ = [
    "LLMClient",
    "LLMInvocationError",
    "LLMStructuredResult",
    "fallback_review_diff",
    "generate_fallback_fix_prompt",
    "llm",
]
