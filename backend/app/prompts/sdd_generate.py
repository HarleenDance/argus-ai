"""SDD document generation prompt and structured output model (requirement factory)."""

from __future__ import annotations

from pydantic import BaseModel, Field, field_validator


class LLMSddSection(BaseModel):
    """One filled-in section of a generated SDD document."""

    key: str = Field(..., min_length=1, max_length=64)
    title: str = Field(..., min_length=1, max_length=255)
    content: str = Field(default="", max_length=8000)

    @field_validator("key", "title", "content")
    @classmethod
    def _strip_text(cls, value: str) -> str:
        return value.strip()


class LLMSddDocumentOutput(BaseModel):
    """Structured SDD document generated from keywords + template sections."""

    title: str = Field(..., min_length=1, max_length=255)
    summary: str = Field(default="", max_length=1000)
    sections: list[LLMSddSection] = Field(default_factory=list)

    @field_validator("title", "summary")
    @classmethod
    def _strip_doc_text(cls, value: str) -> str:
        return value.strip()

    @field_validator("sections")
    @classmethod
    def _clean_sections(cls, value: list[LLMSddSection]) -> list[LLMSddSection]:
        cleaned: list[LLMSddSection] = []
        seen: set[str] = set()
        for section in value:
            if section.key not in seen and section.title:
                seen.add(section.key)
                cleaned.append(section)
        return cleaned[:16]


SDD_GENERATE_SYSTEM_PROMPT = """You are Argus AI's SDD requirement-factory writer.
Turn short keywords into a complete, professional spec-driven development (SDD) document
following EXACTLY the section structure given by the chosen template.
Respond with a SINGLE valid JSON object ONLY (no Markdown fences, no prose outside the JSON):
{
  "title": "concise document title",
  "summary": "one-paragraph summary of the document",
  "sections": [
    {"key": "<template section key>", "title": "<template section title>", "content": "..."}
  ]
}

Rules:
- Use every template section key in the given order; do not invent or drop sections.
- Each section's "content" must be concrete, actionable, and specific to the keywords
  (not generic filler). Acceptance criteria must be verifiable; data contracts must
  list fields; evaluation plans must list test levels and coverage targets.
- Language: match the keywords language (default Simplified Chinese).
- Markdown is allowed inside "content" (lists, tables, code blocks).
"""


def build_sdd_generate_messages(
    *,
    keywords: str,
    template_name: str,
    sections: list[dict],
    knowledge_context: str = "",
) -> list[dict[str, str]]:
    """Assemble chat messages for keyword-driven SDD document generation."""
    section_lines = "\n".join(
        f"- key: {s.get('key', '')} | title: {s.get('title', '')} | hint: {s.get('hint', '')}"
        for s in sections
    )
    user_content = (
        f"Keywords / One-liner:\n{keywords.strip()}\n\n"
        f"Template: {template_name}\n"
        f"Section structure (follow exactly, in order):\n{section_lines or '(none)'}\n"
    )
    system_prompt = SDD_GENERATE_SYSTEM_PROMPT
    if knowledge_context.strip():
        system_prompt += (
            "\nTeam knowledge base (accumulated standards, lessons, and patterns "
            "from past work - follow them strictly):\n" + knowledge_context.strip() + "\n"
        )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_content},
    ]
