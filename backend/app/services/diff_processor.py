"""Unified diff preprocessing: lockfile/minified filtering, hunk parsing, and size truncation."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Literal

from app.core.config import settings

IGNORED_LOCKFILES: frozenset[str] = frozenset(
    {
        "package-lock.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "poetry.lock",
        "cargo.lock",
        "gemfile.lock",
        "composer.lock",
        "pipfile.lock",
        "bun.lockb",
        "npm-shrinkwrap.json",
    }
)

IGNORED_SUFFIXES: tuple[str, ...] = (
    ".lock",
    ".min.js",
    ".min.css",
    ".map",
)

_DIFF_GIT_RE = re.compile(
    r'^diff --git\s+'
    r'(?:"a/(?P<a_dq>(?:\\.|[^"\\])+)"|\'a/(?P<a_sq>(?:\\.|[^\'\\])+)\'|a/(?P<a_uq>.+?))\s+'
    r'(?:"b/(?P<b_dq>(?:\\.|[^"\\])+)"|\'b/(?P<b_sq>(?:\\.|[^\'\\])+)\'|b/(?P<b_uq>.+?))\s*$'
)
_PLUS_PATH_RE = re.compile(r"^\+\+\+\s+(?:b/)?(.+?)\s*$")
_MINUS_PATH_RE = re.compile(r"^---\s+(?:a/)?(.+?)\s*$")
_HUNK_HEADER_RE = re.compile(r"^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@")


@dataclass(frozen=True)
class DiffLine:
    """Single parsed line from a unified diff hunk."""

    line_number: int | None
    content: str
    change_type: Literal["add", "del", "context"]


@dataclass(frozen=True)
class DiffFileSection:
    """Parsed per-file unified diff section."""

    file_path: str
    raw_section: str
    is_ignored: bool
    ignore_reason: str | None = None
    added_lines: list[tuple[int, str]] = field(default_factory=list)


@dataclass(frozen=True)
class ProcessedDiffResult:
    """Output of diff preprocessing passed to LLM review and persisted on Review."""

    processed_diff: str
    diff_truncated: bool
    original_diff_chars: int
    processed_diff_chars: int
    ignored_files: list[str]
    preprocessing_notes: list[str]
    kept_files: list[DiffFileSection]


def _clean_path(raw_path: str) -> str:
    raw = raw_path.strip()
    was_quoted = (raw.startswith('"') and raw.endswith('"')) or (
        raw.startswith("'") and raw.endswith("'")
    )
    cleaned = raw.strip('"').strip("'")
    if was_quoted and (cleaned.startswith("a/") or cleaned.startswith("b/")):
        cleaned = cleaned[2:]
    return cleaned.replace("\\", "/")


def _match_ignore_rule(file_path: str) -> str | None:
    normalized = file_path.replace("\\", "/").strip()
    if not normalized or normalized == "/dev/null":
        return None
    filename = PurePosixPath(normalized).name.lower()
    if filename in IGNORED_LOCKFILES:
        return f"lockfile ({filename})"
    lower_path = normalized.lower()
    for suffix in IGNORED_SUFFIXES:
        if lower_path.endswith(suffix):
            return f"generated/lock asset (*{suffix})"
    return None


def _split_diff_sections(raw_diff: str) -> list[str]:
    lines = raw_diff.splitlines(keepends=True)
    if not lines:
        return []

    has_git_headers = any(line.startswith("diff --git ") for line in lines)
    sections: list[list[str]] = []
    current: list[str] = []

    if has_git_headers:
        for line in lines:
            if line.startswith("diff --git "):
                if current:
                    sections.append(current)
                current = [line]
            else:
                current.append(line)
        if current:
            sections.append(current)
        return ["".join(sec) for sec in sections if any(l.strip() for l in sec)]

    # Fallback split on "--- " followed by "+++ " only when outside an active @@ hunk
    in_hunk = False
    old_remaining = 0
    new_remaining = 0
    for idx, line in enumerate(lines):
        if (
            not in_hunk
            and line.startswith("--- ")
            and idx + 1 < len(lines)
            and lines[idx + 1].startswith("+++ ")
        ):
            if current:
                sections.append(current)
            current = [line]
            continue

        current.append(line)
        m_hunk = _HUNK_HEADER_RE.match(line)
        if m_hunk:
            old_remaining = int(m_hunk.group(2)) if m_hunk.group(2) is not None else 1
            new_remaining = int(m_hunk.group(4)) if m_hunk.group(4) is not None else 1
            in_hunk = old_remaining > 0 or new_remaining > 0
            continue

        if in_hunk:
            if line.startswith("\\ No newline"):
                continue
            if line.startswith("-"):
                old_remaining = max(0, old_remaining - 1)
            elif line.startswith("+"):
                new_remaining = max(0, new_remaining - 1)
            else:
                old_remaining = max(0, old_remaining - 1)
                new_remaining = max(0, new_remaining - 1)
            in_hunk = old_remaining > 0 or new_remaining > 0

    if current:
        sections.append(current)
    return ["".join(sec) for sec in sections if any(l.strip() for l in sec)]


def _extract_file_path(section_lines: list[str]) -> str:
    plus_candidate: str | None = None
    minus_candidate: str | None = None
    git_candidate: str | None = None

    for line in section_lines:
        if _HUNK_HEADER_RE.match(line):
            break
        if git_candidate is None:
            m_git = _DIFF_GIT_RE.match(line)
            if m_git:
                raw_git_b = m_git.group("b_dq") or m_git.group("b_sq") or m_git.group("b_uq") or ""
                git_candidate = _clean_path(raw_git_b)
        if plus_candidate is None:
            m_plus = _PLUS_PATH_RE.match(line)
            if m_plus:
                raw_p = m_plus.group(1).strip()
                if raw_p.strip('"').strip("'") != "/dev/null":
                    plus_candidate = _clean_path(raw_p)
        if minus_candidate is None:
            m_minus = _MINUS_PATH_RE.match(line)
            if m_minus:
                raw_m = m_minus.group(1).strip()
                if raw_m.strip('"').strip("'") != "/dev/null":
                    minus_candidate = _clean_path(raw_m)

    return plus_candidate or git_candidate or minus_candidate or "unknown_file"


def _extract_added_lines(section_lines: list[str]) -> list[tuple[int, str]]:
    added: list[tuple[int, str]] = []
    new_line_no: int | None = None
    in_hunk = False
    old_remaining = 0
    new_remaining = 0

    for line in section_lines:
        m_hunk = _HUNK_HEADER_RE.match(line)
        if m_hunk:
            old_remaining = int(m_hunk.group(2)) if m_hunk.group(2) is not None else 1
            new_remaining = int(m_hunk.group(4)) if m_hunk.group(4) is not None else 1
            new_line_no = int(m_hunk.group(3))
            in_hunk = old_remaining > 0 or new_remaining > 0
            continue

        if new_line_no is None:
            continue

        if line.startswith("\\ No newline"):
            continue
        if not in_hunk and (line.startswith("+++ ") or line.startswith("--- ")):
            continue
        if line.startswith("+"):
            added.append((new_line_no, line[1:]))
            new_line_no += 1
            new_remaining = max(0, new_remaining - 1)
        elif line.startswith("-"):
            old_remaining = max(0, old_remaining - 1)
        else:
            new_line_no += 1
            old_remaining = max(0, old_remaining - 1)
            new_remaining = max(0, new_remaining - 1)
        in_hunk = old_remaining > 0 or new_remaining > 0

    return added


def process_diff(raw_diff: str, max_chars: int | None = None) -> ProcessedDiffResult:
    """Filter lock/minified files, parse added line numbers, and enforce MAX_DIFF_CHARS truncation."""
    limit = max_chars if max_chars is not None else int(settings.MAX_DIFF_CHARS)
    limit = max(1, limit)
    original_diff_chars = len(raw_diff)

    raw_sections = _split_diff_sections(raw_diff)
    ignored_files: list[str] = []
    seen_ignored: set[str] = set()
    kept_files: list[DiffFileSection] = []
    kept_raw_blocks: list[str] = []
    preprocessing_notes: list[str] = []

    for section_text in raw_sections:
        lines = section_text.splitlines()
        file_path = _extract_file_path(lines)
        ignore_reason = _match_ignore_rule(file_path)

        if ignore_reason is not None:
            if file_path not in seen_ignored:
                seen_ignored.add(file_path)
                ignored_files.append(file_path)
            continue

        added_lines = _extract_added_lines(lines)
        section_obj = DiffFileSection(
            file_path=file_path,
            raw_section=section_text,
            is_ignored=False,
            ignore_reason=None,
            added_lines=added_lines,
        )
        kept_files.append(section_obj)
        kept_raw_blocks.append(section_text)

    if ignored_files:
        preprocessing_notes.append(
            f"Ignored {len(ignored_files)} lock/generated file(s): {', '.join(ignored_files)}"
        )

    assembled = "".join(kept_raw_blocks)
    if not assembled.strip() and ignored_files:
        preprocessing_notes.append(
            "All changed files matched ignore rules; no reviewable source diff remains."
        )

    diff_truncated = False
    if len(assembled) > limit:
        diff_truncated = True
        assembled_len = len(assembled)
        sliced = assembled[:limit]
        last_nl = sliced.rfind("\n")
        if last_nl >= int(limit * 0.8):
            cut = last_nl - 1 if last_nl > 0 and sliced[last_nl - 1] == "\r" else last_nl
            processed_diff = sliced[:cut]
        else:
            processed_diff = sliced
        preprocessing_notes.append(
            f"Diff truncated from {assembled_len} to {len(processed_diff)} characters "
            f"(limit: {limit}). Context may be incomplete; 待人工确认."
        )
    else:
        processed_diff = assembled

    return ProcessedDiffResult(
        processed_diff=processed_diff,
        diff_truncated=diff_truncated,
        original_diff_chars=original_diff_chars,
        processed_diff_chars=len(processed_diff),
        ignored_files=ignored_files,
        preprocessing_notes=preprocessing_notes,
        kept_files=kept_files,
    )
