"""SDD requirement decomposition prompt and structured output model."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator

TaskPriority = Literal["high", "medium", "low"]


class LLMDecomposedTask(BaseModel):
    """A single decomposed task produced from a requirement document."""

    title: str = Field(..., min_length=1, max_length=255)
    description: str = Field(default="", max_length=4000)
    acceptance_criteria: list[str] = Field(default_factory=list)
    priority: TaskPriority = "medium"

    @field_validator("title", "description")
    @classmethod
    def _strip_text(cls, value: str) -> str:
        return value.strip()

    @field_validator("acceptance_criteria")
    @classmethod
    def _clean_criteria(cls, value: list[str]) -> list[str]:
        return [item.strip() for item in value if item and item.strip()][:20]


class LLMDecomposeOutput(BaseModel):
    """Structured decomposition result for a requirement document."""

    tasks: list[LLMDecomposedTask] = Field(default_factory=list)
    notes: str = ""

    @field_validator("tasks")
    @classmethod
    def _limit_tasks(cls, value: list[LLMDecomposedTask]) -> list[LLMDecomposedTask]:
        return value[:24]


DECOMPOSE_SYSTEM_PROMPT = """You are Argus AI's spec-driven development (SDD) planner.
Decompose the given requirement document into an ordered list of engineering tasks suitable for test-first (TDD) execution.
Respond with a SINGLE valid JSON object ONLY (no Markdown fences, no prose outside the JSON):
{
  "tasks": [
    {
      "title": "...",
      "description": "...",
      "acceptance_criteria": ["...", "..."],
      "priority": "high|medium|low"
    }
  ],
  "notes": "short decomposition notes"
}

Rules:
- Produce 3 to 8 tasks ordered by execution sequence.
- Every task must be independently verifiable and carry 2-4 measurable acceptance criteria.
- Include at least one task explicitly about writing tests first (TDD red-green-refactor).
- Include a final task for integration verification or documentation.
- Language: match the requirement document language (default Simplified Chinese).
"""


def build_decompose_messages(
    *,
    title: str,
    description: str,
    language: str,
    priority: str,
    knowledge_context: str = "",
    project_rules: str = "",
) -> list[dict[str, str]]:
    user_content = (
        f"Requirement Document:\n"
        f"- Title: {title}\n"
        f"- Default Priority: {priority}\n"
        f"- Target Implementation Language: {language}\n\n"
        f"Description / Raw Document:\n{description or '(empty)'}\n"
    )
    system_prompt = DECOMPOSE_SYSTEM_PROMPT
    if project_rules.strip():
        system_prompt += (
            "\nProject rules (AGENTS.md, user-defined conventions - the decomposed "
            "tasks must follow them):\n" + project_rules.strip() + "\n"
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
