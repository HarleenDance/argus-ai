"""TDD test-first and implementation generation prompts and output models."""

from __future__ import annotations

from pydantic import BaseModel, Field, field_validator


class LLMTestGenOutput(BaseModel):
    """Structured test-suite generation result (TDD red phase)."""

    test_code: str = Field(..., min_length=1)
    notes: str = ""

    @field_validator("test_code")
    @classmethod
    def _strip_code(cls, value: str) -> str:
        return value.strip()


class LLMCodeGenOutput(BaseModel):
    """Structured implementation generation result (TDD green phase)."""

    implementation_code: str = Field(..., min_length=1)
    notes: str = ""

    @field_validator("implementation_code")
    @classmethod
    def _strip_code(cls, value: str) -> str:
        return value.strip()


TEST_GEN_SYSTEM_PROMPT = """You are Argus AI's TDD test designer (red phase).
Given a task with acceptance criteria, write the failing test suite FIRST that fully specifies the expected behavior.
Respond with a SINGLE valid JSON object ONLY (no Markdown fences, no prose outside the JSON):
{
  "test_code": "...",
  "notes": "short notes about covered cases"
}

Rules:
- test_code must be a self-contained runnable file (imports included) for the requested language.
- For Python use pytest conventions (functions named test_*, plain asserts).
- Cover every acceptance criterion plus edge cases and failure paths.
- Do NOT include the implementation; the implementation will be written afterwards to make these tests pass.
- Language: code comments may match the task language; identifiers in English.
"""


def build_test_gen_messages(
    *,
    task_title: str,
    task_description: str,
    acceptance_criteria: list[str],
    language: str,
    requirement_title: str,
    knowledge_context: str = "",
    project_rules: str = "",
) -> list[dict[str, str]]:
    criteria_text = "\n".join(f"- {item}" for item in acceptance_criteria) or "- (none provided)"
    user_content = (
        f"Task:\n- Title: {task_title}\n- Parent Requirement: {requirement_title}\n"
        f"- Language: {language}\n\n"
        f"Task Description:\n{task_description or '(empty)'}\n\n"
        f"Acceptance Criteria:\n{criteria_text}\n"
    )
    system_prompt = TEST_GEN_SYSTEM_PROMPT
    if project_rules.strip():
        system_prompt += (
            "\nProject rules (AGENTS.md, user-defined conventions - the generated "
            "tests must follow them):\n" + project_rules.strip() + "\n"
        )
    if knowledge_context.strip():
        system_prompt += (
            "\nTeam knowledge base (accumulated standards, lessons, and patterns "
            "from past reviews - follow them strictly):\n" + knowledge_context.strip() + "\n"
        )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_content},
    ]


CODE_GEN_SYSTEM_PROMPT = """You are Argus AI's TDD implementation engineer (green phase).
Given a task, its acceptance criteria, and the already-written failing test suite, produce the minimal correct implementation that makes every test pass.
Respond with a SINGLE valid JSON object ONLY (no Markdown fences, no prose outside the JSON):
{
  "implementation_code": "...",
  "notes": "short notes about design decisions"
}

Rules:
- implementation_code must be a self-contained module (imports included) exposing the exact names the tests import or call.
- Follow the acceptance criteria; keep the change minimal and safe.
- Handle edge cases the tests assert (empty input, zero, invalid types).
- Do NOT modify the tests; implement against them.
"""


def build_code_gen_messages(
    *,
    task_title: str,
    task_description: str,
    acceptance_criteria: list[str],
    language: str,
    requirement_title: str,
    test_code: str,
    knowledge_context: str = "",
    project_rules: str = "",
) -> list[dict[str, str]]:
    criteria_text = "\n".join(f"- {item}" for item in acceptance_criteria) or "- (none provided)"
    user_content = (
        f"Task:\n- Title: {task_title}\n- Parent Requirement: {requirement_title}\n"
        f"- Language: {language}\n\n"
        f"Task Description:\n{task_description or '(empty)'}\n\n"
        f"Acceptance Criteria:\n{criteria_text}\n\n"
        f"Failing Test Suite (must pass after your implementation):\n"
        f"```\n{test_code or '(empty)'}\n```\n"
    )
    system_prompt = CODE_GEN_SYSTEM_PROMPT
    if project_rules.strip():
        system_prompt += (
            "\nProject rules (AGENTS.md, user-defined conventions - the generated "
            "implementation must follow them):\n" + project_rules.strip() + "\n"
        )
    if knowledge_context.strip():
        system_prompt += (
            "\nTeam knowledge base (accumulated standards, lessons, and patterns "
            "from past reviews - follow them strictly):\n" + knowledge_context.strip() + "\n"
        )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_content},
    ]
