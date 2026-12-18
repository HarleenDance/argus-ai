"""Deterministic static diff analyzer and rule-based fix prompt fallback."""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.prompts.fix_code_gen import LLMFixCodeOutput
from app.prompts.fix_prompt_gen import LLMFixPromptOutput
from app.prompts.sdd_decompose import LLMDecomposeOutput, LLMDecomposedTask
from app.prompts.sdd_generate import LLMSddDocumentOutput, LLMSddSection
from app.prompts.tdd_generate import LLMCodeGenOutput, LLMTestGenOutput
from app.schemas.review import LLMReviewIssueOutput, LLMReviewOutput, SeverityType, VerdictType

_DIFF_GIT_RE = re.compile(
    r'^diff --git\s+'
    r'(?:"a/(?P<a_dq>(?:\\.|[^"\\])+)"|\'a/(?P<a_sq>(?:\\.|[^\'\\])+)\'|a/(?P<a_uq>.+?))\s+'
    r'(?:"b/(?P<b_dq>(?:\\.|[^"\\])+)"|\'b/(?P<b_sq>(?:\\.|[^\'\\])+)\'|b/(?P<b_uq>.+?))\s*$'
)
_PLUS_PATH_RE = re.compile(r"^\+\+\+\s+(?:b/)?(.+?)\s*$")
_MINUS_PATH_RE = re.compile(r"^---\s+(?:a/)?(.+?)\s*$")
_HUNK_HEADER_RE = re.compile(r"^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@")

# SQL injection detection
_SQL_STMT_RE = re.compile(
    r"\b(?:SELECT\s+.+?\s+FROM|INSERT\s+INTO|UPDATE\s+.+?\s+SET|DELETE\s+FROM|DROP\s+TABLE|ALTER\s+TABLE)\b",
    re.IGNORECASE,
)
_SQL_FSTRING_RE = re.compile(r"""(?:^|[^A-Za-z0-9_])f(["'])(?:(?=(\\?))\2.)*\{[^}]+\}.*\1""")
_SQL_FORMAT_RE = re.compile(r"""["'][^"']*["']\s*\.format\s*\(""")
_SQL_PERCENT_RE = re.compile(r"""["'][^"']*["']\s*%\s*[\w(\[]""")
_SQL_CONCAT_RE = re.compile(r"""(?:["'][^"']*["']\s*\+\s*[A-Za-z_]|[A-Za-z_][A-Za-z0-9_.]*\s*\+\s*["'])""")
_SQL_JS_TEMPLATE_RE = re.compile(r"`[^`]*\$\{[^}]+\}[^`]*`")
_SQL_SINK_RE = re.compile(r"\.(?:execute|executemany|raw|query)\s*\(|\btext\s*\(", re.IGNORECASE)

# Hardcoded secret detection
_PROVIDER_SECRET_RE = re.compile(
    r"(?:sk-(?:live|proj|test)?[_-]?[A-Za-z0-9_-]{12,}|sk_live_[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)"
)
_SECRET_ASSIGN_RE = re.compile(
    r"""(?i)\b(api_key|api_secret_key|secret_key|app_secret|client_secret|jwt_secret|password|passwd|access_token|auth_token|private_key)\b\s*[:=]\s*["']([^"']{8,})["']"""
)
_SECRET_SAFE_SOURCE_RE = re.compile(r"\b(?:os\.getenv|os\.environ|getenv|settings\.)\b")
_SECRET_PLACEHOLDERS: tuple[str, ...] = (
    "changeme",
    "change_me",
    "placeholder",
    "example",
    "your_",
    "dummy",
    "test_only",
    "***",
    "<",
)

# Division by zero detection
_QUOTED_STR_RE = re.compile(r"""("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)""")
_ZERO_DIV_LITERAL_RE = re.compile(r"[A-Za-z0-9_)\]]\s*(?:/|//|%)\s*0(?:\.0+)?(?![0-9A-Za-z_.])")
_VAR_DIV_RE = re.compile(
    r"[A-Za-z0-9_)\]]\s*(?:/|//)\s*([A-Za-z_][A-Za-z0-9_.]*(?:\([^)]*\))?)"
)
_TRY_BLOCK_RE = re.compile(r"^\s*try\s*:\s*(?:#.*)?$")
_EXCEPT_ZERO_DIV_RE = re.compile(r"^except\b.*\bZeroDivisionError\b")

# N+1 loop query detection
_PY_LOOP_RE = re.compile(r"^(\s*)(?:async\s+)?(?:for\s+.+\s+in\s+.+|while\s+.+):\s*(?:#.*)?$")
_JS_LOOP_RE = re.compile(r"^(\s*).*\.(?:forEach|map)\s*\(")
_QUERY_CALL_RE = re.compile(
    r"(?:\.(?:execute|executemany|scalar|scalars|query|find_one|fetch_one|fetchall|fetchone|filter_by)\s*\(|\bawait\s+(?:db|session)\.\w+|\.objects\.(?:get|filter)\s*\()",
    re.IGNORECASE,
)

# Unsafe execution / deserialization
_SUBPROCESS_CALL_START_RE = re.compile(r"\bsubprocess\.(?:run|Popen|call|check_output)\s*\(")
_SHELL_TRUE_RE = re.compile(r"\bsubprocess\.(?:run|Popen|call|check_output)\s*\([^)]*shell\s*=\s*True")
_SHELL_TRUE_ARG_RE = re.compile(r"\bshell\s*=\s*True\b")
_OS_SYSTEM_RE = re.compile(r"\bos\.system\s*\(")
_EVAL_EXEC_RE = re.compile(r"(?<![.\w])(?:eval|exec)\s*\(")
_PICKLE_RE = re.compile(r"\bpickle\.loads?\s*\(")
_YAML_LOAD_RE = re.compile(r"\byaml\.load\s*\(")

_SEVERITY_PENALTY: dict[SeverityType, int] = {
    "critical": 30,
    "high": 20,
    "medium": 12,
    "low": 5,
    "info": 2,
}


_JS_REGEX_PREFIX_KEYWORDS: frozenset[str] = frozenset(
    {
        "return",
        "throw",
        "case",
        "typeof",
        "void",
        "delete",
        "in",
        "instanceof",
        "of",
        "await",
        "yield",
        "new",
        "else",
        "do",
    }
)
_NON_TRIPLE_QUOTE_EXTS: tuple[str, ...] = (
    ".js",
    ".jsx",
    ".ts",
    ".tsx",
    ".mjs",
    ".cjs",
    ".java",
    ".go",
    ".rs",
    ".c",
    ".cpp",
    ".h",
    ".hpp",
    ".sql",
)


@dataclass(frozen=True)
class _ParsedAddedLine:
    file_path: str
    line_number: int
    content: str
    effective_content: str
    prev_hunk_lines: tuple[str, ...]
    next_hunk_lines: tuple[str, ...]
    prev_hunk_is_added: tuple[bool, ...]
    is_added: bool = True
    deleted_hunk_lines: tuple[str, ...] = ()


def _clean_diff_path(raw: str) -> str:
    raw_stripped = raw.strip()
    was_quoted = (raw_stripped.startswith('"') and raw_stripped.endswith('"')) or (
        raw_stripped.startswith("'") and raw_stripped.endswith("'")
    )
    cleaned = raw_stripped.strip('"').strip("'")
    if was_quoted and (cleaned.startswith("a/") or cleaned.startswith("b/")):
        cleaned = cleaned[2:]
    return cleaned.replace("\\", "/")


def _strip_triple_quoted_segments(line: str, open_quote: str | None) -> tuple[str, str | None]:
    """Strip single-line and multiline Python triple-quoted string segments across lines."""
    out: list[str] = []
    i = 0
    n = len(line)
    while i < n:
        if open_quote is not None:
            end_idx = line.find(open_quote, i)
            if end_idx == -1:
                return "".join(out), open_quote
            bs = 0
            k = end_idx - 1
            while k >= i and line[k] == "\\":
                bs += 1
                k -= 1
            if bs % 2 == 1:
                i = end_idx + 1
                continue
            i = end_idx + 3
            open_quote = None
            continue

        ch = line[i]
        if ch == "#":
            out.append(line[i:])
            break

        if line.startswith('"""', i) or line.startswith("'''", i):
            tq = line[i : i + 3]
            out.append('""')
            i += 3
            open_quote = tq
            continue

        if ch in ('"', "'"):
            start = i
            quote_ch = ch
            i += 1
            while i < n:
                if line[i] == "\\":
                    i += 2
                    continue
                if line[i] == quote_ch:
                    i += 1
                    break
                i += 1
            out.append(line[start:i])
            continue

        out.append(ch)
        i += 1

    return "".join(out), open_quote


def _build_hunk_entries(
    file_path: str,
    hunk_lines: list[tuple[int, bool, str]],
    deleted_lines: list[str] | None = None,
) -> list[_ParsedAddedLine]:
    use_triple_quote = not file_path.lower().endswith(_NON_TRIPLE_QUOTE_EXTS)
    open_quote: str | None = None
    effective_lines: list[str] = []
    for _, _, raw_code in hunk_lines:
        if use_triple_quote:
            eff_code, open_quote = _strip_triple_quoted_segments(raw_code, open_quote)
        else:
            eff_code = raw_code
        effective_lines.append(eff_code)

    deleted_tuple = tuple(deleted_lines) if deleted_lines else ()
    results: list[_ParsedAddedLine] = []
    total = len(hunk_lines)
    for idx, (line_no, is_added, raw_code) in enumerate(hunk_lines):
        if not is_added and not deleted_tuple:
            continue
        prev_start = max(0, idx - 12)
        next_end = min(total, idx + 11)
        prev_slice = tuple(effective_lines[prev_start:idx])
        prev_flags = tuple(hunk_lines[j][1] for j in range(prev_start, idx))
        next_slice = tuple(effective_lines[idx + 1 : next_end])
        results.append(
            _ParsedAddedLine(
                file_path=file_path,
                line_number=line_no,
                content=raw_code,
                effective_content=effective_lines[idx],
                prev_hunk_lines=prev_slice,
                next_hunk_lines=next_slice,
                prev_hunk_is_added=prev_flags,
                is_added=is_added,
                deleted_hunk_lines=deleted_tuple if not is_added else (),
            )
        )
    return results


def _parse_added_lines_with_context(diff_text: str) -> list[_ParsedAddedLine]:
    lines = diff_text.splitlines()
    has_diff_headers = any(
        line.startswith("+++ ") or line.startswith("@@ ") or line.startswith("diff --git ")
        for line in lines
    )

    if not has_diff_headers:
        raw_hunk = [
            (idx, True, line[1:] if line.startswith("+") else line)
            for idx, line in enumerate(lines, start=1)
        ]
        return _build_hunk_entries("unknown_file", raw_hunk)

    parsed: list[_ParsedAddedLine] = []
    current_file = "unknown_file"
    new_line_no: int | None = None
    in_hunk = False
    old_remaining = 0
    new_remaining = 0
    hunk_buffer: list[tuple[int, bool, str]] = []
    deleted_buffer: list[str] = []

    def _flush_hunk() -> None:
        if hunk_buffer:
            parsed.extend(_build_hunk_entries(current_file, hunk_buffer, deleted_buffer))
            hunk_buffer.clear()
        deleted_buffer.clear()

    for line in lines:
        m_git = _DIFF_GIT_RE.match(line)
        if m_git:
            _flush_hunk()
            raw_git_b = m_git.group("b_dq") or m_git.group("b_sq") or m_git.group("b_uq") or ""
            current_file = _clean_diff_path(raw_git_b)
            new_line_no = None
            in_hunk = False
            old_remaining = 0
            new_remaining = 0
            continue

        if not in_hunk:
            m_plus = _PLUS_PATH_RE.match(line)
            if m_plus:
                _flush_hunk()
                raw_p = m_plus.group(1).strip()
                if raw_p.strip('"').strip("'") != "/dev/null":
                    current_file = _clean_diff_path(raw_p)
                new_line_no = None
                continue

            m_minus = _MINUS_PATH_RE.match(line)
            if m_minus:
                raw_m = m_minus.group(1).strip()
                if raw_m.strip('"').strip("'") != "/dev/null" and current_file == "unknown_file":
                    current_file = _clean_diff_path(raw_m)
                continue

        m_hunk = _HUNK_HEADER_RE.match(line)
        if m_hunk:
            _flush_hunk()
            old_remaining = int(m_hunk.group(2)) if m_hunk.group(2) is not None else 1
            new_remaining = int(m_hunk.group(4)) if m_hunk.group(4) is not None else 1
            new_line_no = int(m_hunk.group(3))
            in_hunk = old_remaining > 0 or new_remaining > 0
            continue

        if new_line_no is None:
            continue

        if line.startswith("\\ No newline"):
            continue
        if line.startswith("+"):
            code = line[1:]
            hunk_buffer.append((new_line_no, True, code))
            new_line_no += 1
            new_remaining = max(0, new_remaining - 1)
        elif line.startswith("-"):
            deleted_buffer.append(line[1:])
            old_remaining = max(0, old_remaining - 1)
        else:
            code = line[1:] if line.startswith(" ") else line
            hunk_buffer.append((new_line_no, False, code))
            new_line_no += 1
            old_remaining = max(0, old_remaining - 1)
            new_remaining = max(0, new_remaining - 1)

        in_hunk = old_remaining > 0 or new_remaining > 0

    _flush_hunk()
    return parsed


def _strip_non_py_comments_strings_and_regex(line: str) -> str:
    """Strip strings, comments, and JS/TS regex literals while preserving division operators."""
    out: list[str] = []
    i = 0
    n = len(line)
    prev_kind = "start"  # start | op | keyword | ident | num | close

    while i < n:
        ch = line[i]

        if ch.isspace():
            out.append(ch)
            i += 1
            continue

        # Comments
        if ch == "#" or (ch == "/" and i + 1 < n and line[i + 1] == "/"):
            break
        if ch == "/" and i + 1 < n and line[i + 1] == "*":
            end_c = line.find("*/", i + 2)
            out.append(" ")
            if end_c == -1:
                break
            i = end_c + 2
            continue

        # Quoted strings / template literals
        if ch in ('"', "'", "`"):
            quote_ch = ch
            i += 1
            while i < n:
                if line[i] == "\\":
                    i += 2
                    continue
                if line[i] == quote_ch:
                    i += 1
                    break
                i += 1
            out.append('""')
            prev_kind = "close"
            continue

        # Potential JS/TS regex literal `/pattern/flags`
        if ch == "/" and prev_kind in ("start", "op", "keyword"):
            j = i + 1
            in_char_class = False
            found_close = False
            while j < n:
                c = line[j]
                if c == "\\":
                    j += 2
                    continue
                if c == "[" and not in_char_class:
                    in_char_class = True
                    j += 1
                    continue
                if c == "]" and in_char_class:
                    in_char_class = False
                    j += 1
                    continue
                if c == "/" and not in_char_class:
                    found_close = True
                    j += 1
                    while j < n and line[j].isalpha():
                        j += 1
                    break
                j += 1

            if found_close:
                out.append('""')
                prev_kind = "close"
                i = j
                continue

        # Identifiers / keywords
        if ch.isalpha() or ch in ("_", "$"):
            start = i
            i += 1
            while i < n and (line[i].isalnum() or line[i] in ("_", "$")):
                i += 1
            word = line[start:i]
            out.append(word)
            prev_kind = "keyword" if word in _JS_REGEX_PREFIX_KEYWORDS else "ident"
            continue

        # Numbers
        if ch.isdigit():
            start = i
            i += 1
            while i < n and (line[i].isalnum() or line[i] in (".", "_")):
                i += 1
            out.append(line[start:i])
            prev_kind = "num"
            continue

        # Increment / decrement operators count as postfix expression terminators
        if line[i : i + 2] in ("++", "--"):
            out.append(line[i : i + 2])
            prev_kind = "close"
            i += 2
            continue

        if ch in (")", "]", "}"):
            out.append(ch)
            prev_kind = "close"
            i += 1
            continue

        out.append(ch)
        prev_kind = "op"
        i += 1

    return "".join(out)


def _strip_comments_and_strings(line: str, file_path: str) -> str:
    if file_path.lower().endswith((".py", ".pyi")):
        stripped = _QUOTED_STR_RE.sub('""', line)
        hash_idx = stripped.find("#")
        if hash_idx != -1:
            stripped = stripped[:hash_idx]
        return stripped
    return _strip_non_py_comments_strings_and_regex(line)


def _is_comment_line(stripped: str, file_path: str) -> bool:
    if not stripped:
        return True
    if stripped.startswith(("#", "/*", "*")):
        return True
    if not file_path.lower().endswith((".py", ".pyi")) and stripped.startswith("//"):
        return True
    return False


def _has_zero_guard(divisor_expr: str, context_lines: list[str]) -> bool:
    candidates = [divisor_expr]
    inner_match = re.search(r"\(([^()]+)\)", divisor_expr)
    if inner_match:
        candidates.append(inner_match.group(1).strip())
    if "." in divisor_expr and "(" not in divisor_expr:
        candidates.append(divisor_expr.split(".")[-1])

    escaped = [re.escape(c) for c in candidates if c]
    if not escaped:
        return False
    token_group = "(?:" + "|".join(escaped) + ")"
    guard_patterns = (
        re.compile(rf"\b{token_group}\s*(?:==|!=|<=|>=|>|<)\s*0(?:\.0+)?\b"),
        re.compile(rf"\b0(?:\.0+)?\s*(?:==|!=|<=|>=|>|<)\s*{token_group}\b"),
        re.compile(rf"\b{token_group}\s*(?:>=|>)\s*1\b"),
        re.compile(rf"\bif\s+(?:not\s+)?{token_group}\s*:"),
        re.compile(rf"\b{token_group}\s+or\s+[1-9]\d*\b"),
        re.compile(rf"\bmax\s*\(\s*{token_group}\s*,"),
        re.compile(r"\bZeroDivisionError\b"),
    )
    joined = "\n".join(context_lines)
    return any(pat.search(joined) for pat in guard_patterns)


def _has_try_except_zero_guard(
    prev_lines: tuple[str, ...],
    current_line: str,
    next_lines: tuple[str, ...],
) -> bool:
    if not next_lines:
        return False

    stripped_cur = current_line.lstrip()
    if not stripped_cur:
        return False
    cur_indent = len(current_line) - len(stripped_cur)

    # Identify enclosing `try:` blocks visible in preceding hunk lines
    try_indents: list[int] = []
    for prev in prev_lines:
        prev_stripped = prev.strip()
        if not prev_stripped or prev_stripped.startswith("#"):
            continue
        prev_indent = len(prev) - len(prev.lstrip())
        while try_indents and prev_indent <= try_indents[-1]:
            try_indents.pop()
        if _TRY_BLOCK_RE.match(prev):
            try_indents.append(prev_indent)
    while try_indents and cur_indent <= try_indents[-1]:
        try_indents.pop()

    if try_indents:
        active_tries = list(try_indents)
        for nxt in next_lines:
            nxt_stripped = nxt.strip()
            if not nxt_stripped or nxt_stripped.startswith("#"):
                continue
            nxt_indent = len(nxt) - len(nxt.lstrip())
            active_tries = [t for t in active_tries if nxt_indent >= t]
            if not active_tries:
                break
            if nxt_indent in active_tries:
                if _EXCEPT_ZERO_DIV_RE.match(nxt_stripped):
                    return True
                if not nxt_stripped.startswith(("except", "else:", "finally:")):
                    active_tries = [t for t in active_tries if t != nxt_indent]
                    if not active_tries:
                        break
        return False

    # Fallback when `try:` header fell above the hunk start: look for an enclosing
    # `except ZeroDivisionError` at strictly smaller indentation before leaving scope.
    min_scope_indent = cur_indent
    for nxt in next_lines:
        nxt_stripped = nxt.strip()
        if not nxt_stripped or nxt_stripped.startswith("#"):
            continue
        nxt_indent = len(nxt) - len(nxt.lstrip())
        if nxt_indent < min_scope_indent:
            if _EXCEPT_ZERO_DIV_RE.match(nxt_stripped):
                return True
            if not nxt_stripped.startswith(("except", "else:", "finally:")):
                break
            min_scope_indent = nxt_indent
        elif nxt_indent == min_scope_indent and nxt_indent < cur_indent:
            if _EXCEPT_ZERO_DIV_RE.match(nxt_stripped):
                return True
            if not nxt_stripped.startswith(("except", "else:", "finally:")):
                break
    return False


def _scan_call_contains_shell_true(
    start_line_sanitized: str,
    open_paren_idx: int,
    following_sanitized: list[str],
) -> bool:
    depth = 0
    collected: list[str] = []
    segments = [start_line_sanitized[open_paren_idx:]] + following_sanitized
    for seg in segments:
        for ch in seg:
            collected.append(ch)
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    return bool(_SHELL_TRUE_ARG_RE.search("".join(collected)))
        collected.append("\n")
    return bool(_SHELL_TRUE_ARG_RE.search("".join(collected)))


def _has_multiline_shell_true(entry: _ParsedAddedLine, sanitized_code: str) -> bool:
    m_sub = _SUBPROCESS_CALL_START_RE.search(sanitized_code)
    if m_sub is not None:
        following = [_strip_comments_and_strings(nxt, entry.file_path) for nxt in entry.next_hunk_lines]
        return _scan_call_contains_shell_true(sanitized_code, m_sub.end() - 1, following)

    if _SHELL_TRUE_ARG_RE.search(sanitized_code):
        for idx in range(len(entry.prev_hunk_lines) - 1, -1, -1):
            prev_sanitized = _strip_comments_and_strings(entry.prev_hunk_lines[idx], entry.file_path)
            m_prev = _SUBPROCESS_CALL_START_RE.search(prev_sanitized)
            if m_prev is None:
                continue
            if entry.prev_hunk_is_added[idx]:
                # Already inspected from the opening added line
                return False
            # Verify this subprocess call is still open when reaching current line
            depth = 0
            still_open = True
            between = [prev_sanitized[m_prev.end() - 1 :]] + [
                _strip_comments_and_strings(line, entry.file_path)
                for line in entry.prev_hunk_lines[idx + 1 :]
            ]
            for seg in between:
                for ch in seg:
                    if ch == "(":
                        depth += 1
                    elif ch == ")":
                        depth -= 1
                        if depth == 0:
                            still_open = False
                            break
                if not still_open:
                    break
            if still_open and depth > 0:
                return True
            return False

    return False


def _find_enclosing_loop(prev_lines: tuple[str, ...], current_line: str) -> str | None:
    stripped_cur = current_line.lstrip()
    if not stripped_cur:
        return None
    cur_indent = len(current_line) - len(stripped_cur)

    active_loops: list[tuple[int, str]] = []
    for prev in prev_lines:
        prev_stripped = prev.lstrip()
        if not prev_stripped or prev_stripped.startswith("#"):
            continue
        prev_indent = len(prev) - len(prev_stripped)
        while active_loops and prev_indent <= active_loops[-1][0]:
            active_loops.pop()

        m_py = _PY_LOOP_RE.match(prev)
        if m_py:
            active_loops.append((len(m_py.group(1)), prev.strip()))
            continue
        m_js = _JS_LOOP_RE.match(prev)
        if m_js:
            active_loops.append((len(m_js.group(1)), prev.strip()))

    while active_loops and cur_indent <= active_loops[-1][0]:
        active_loops.pop()

    if active_loops:
        return active_loops[-1][1]
    return None


def fallback_review_diff(
    diff_text: str,
    *,
    diff_truncated: bool = False,
) -> LLMReviewOutput:
    """Run deterministic high-precision static analysis on a unified diff."""
    added_lines = _parse_added_lines_with_context(diff_text)
    issues: list[LLMReviewIssueOutput] = []
    seen_keys: set[tuple[str, int, str]] = set()

    def _add_issue(rule_id: str, issue: LLMReviewIssueOutput) -> None:
        key = (issue.file_path, issue.line_number or 0, rule_id)
        if key not in seen_keys:
            seen_keys.add(key)
            issues.append(issue)

    for entry in added_lines:
        code = entry.effective_content
        stripped = code.strip()
        raw_stripped = entry.content.strip()
        if _is_comment_line(stripped, entry.file_path):
            continue

        if not entry.is_added:
            sanitized_code = _strip_comments_and_strings(code, entry.file_path)
            if not stripped.startswith(("import ", "from ")):
                deleted_ctx = [
                    _strip_comments_and_strings(d, entry.file_path)
                    for d in entry.deleted_hunk_lines
                ]
                guard_ctx = list(entry.prev_hunk_lines[-8:]) + [code]
                for div_match in _VAR_DIV_RE.finditer(sanitized_code):
                    divisor_expr = div_match.group(1)
                    if (
                        _has_zero_guard(divisor_expr, deleted_ctx)
                        and not _has_zero_guard(divisor_expr, guard_ctx)
                        and not _has_try_except_zero_guard(
                            entry.prev_hunk_lines, code, entry.next_hunk_lines
                        )
                    ):
                        _add_issue(
                            "division_by_zero",
                            LLMReviewIssueOutput(
                                title=f"Zero-division guard removed for '{divisor_expr}'",
                                severity="high",
                                category="bug",
                                file_path=entry.file_path,
                                line_number=entry.line_number,
                                evidence_snippet=raw_stripped,
                                description=(
                                    f"A zero/empty guard for '{divisor_expr}' was removed in this hunk, "
                                    "leaving the remaining division unguarded against ZeroDivisionError."
                                ),
                                suggestion=(
                                    f"Restore an explicit guard such as `if {divisor_expr} <= 0: return 0.0` "
                                    "or raise a domain-specific validation error before dividing."
                                ),
                                needs_manual_confirmation=False,
                            ),
                        )
                        break
            continue

        # 1. SQL Injection
        if _SQL_STMT_RE.search(code) and (
            _SQL_FSTRING_RE.search(code)
            or _SQL_FORMAT_RE.search(code)
            or _SQL_PERCENT_RE.search(code)
            or _SQL_CONCAT_RE.search(code)
            or _SQL_JS_TEMPLATE_RE.search(code)
        ):
            has_sink = bool(_SQL_SINK_RE.search(code))
            needs_confirm = not has_sink
            confirm_note = (
                " 未在当前行直接看到数据库执行入口，待人工确认是否传入 SQL 执行器。"
                if needs_confirm
                else ""
            )
            _add_issue(
                "sql_injection",
                LLMReviewIssueOutput(
                    title="Potential SQL injection via dynamic string interpolation",
                    severity="critical",
                    category="security",
                    file_path=entry.file_path,
                    line_number=entry.line_number,
                    evidence_snippet=stripped,
                    description=(
                        "SQL statement is constructed with string interpolation or concatenation, "
                        f"which allows attacker-controlled input to alter query structure.{confirm_note}"
                    ),
                    suggestion=(
                        "Use parameterized queries / bound parameters (e.g., cursor.execute(sql, params) "
                        "or SQLAlchemy bindparams / ORM expressions) instead of string interpolation."
                    ),
                    needs_manual_confirmation=needs_confirm,
                ),
            )

        # 2. Hardcoded Secrets
        if not _SECRET_SAFE_SOURCE_RE.search(code):
            provider_hit = _PROVIDER_SECRET_RE.search(code)
            assign_hit = _SECRET_ASSIGN_RE.search(code)
            if provider_hit is not None:
                _add_issue(
                    "hardcoded_secret",
                    LLMReviewIssueOutput(
                        title="Hardcoded API key or private credential detected",
                        severity="critical",
                        category="security",
                        file_path=entry.file_path,
                        line_number=entry.line_number,
                        evidence_snippet=stripped,
                        description=(
                            "A credential matching a known secret token or private key format "
                            "is hardcoded directly in source code."
                        ),
                        suggestion=(
                            "Remove the credential from source control immediately, rotate the exposed key, "
                            "and load secrets from environment variables or a secret manager."
                        ),
                        needs_manual_confirmation=False,
                    ),
                )
            elif assign_hit is not None:
                secret_val = assign_hit.group(2).strip().lower()
                if not any(ph in secret_val for ph in _SECRET_PLACEHOLDERS):
                    _add_issue(
                        "hardcoded_secret",
                        LLMReviewIssueOutput(
                            title="Hardcoded secret assignment in source code",
                            severity="critical",
                            category="security",
                            file_path=entry.file_path,
                            line_number=entry.line_number,
                            evidence_snippet=stripped,
                            description=(
                                f"Sensitive variable '{assign_hit.group(1)}' is assigned a literal value "
                                "instead of reading from runtime configuration (待人工确认是否为测试占位值)."
                            ),
                            suggestion=(
                                "Read this credential from os.getenv / settings / secret manager and rotate "
                                "if it represents a real environment secret."
                            ),
                            needs_manual_confirmation=True,
                        ),
                    )

        # 3. Division by Zero
        sanitized_code = _strip_comments_and_strings(code, entry.file_path)
        if not stripped.startswith(("import ", "from ")):
            if _ZERO_DIV_LITERAL_RE.search(sanitized_code):
                _add_issue(
                    "division_by_zero",
                    LLMReviewIssueOutput(
                        title="Direct division or modulo by literal zero",
                        severity="high",
                        category="bug",
                        file_path=entry.file_path,
                        line_number=entry.line_number,
                        evidence_snippet=stripped,
                        description=(
                            "Expression performs division or modulo by literal 0, which will raise "
                            "ZeroDivisionError or produce Infinity/NaN at runtime."
                        ),
                        suggestion="Replace the zero divisor or guard the denominator before dividing.",
                        needs_manual_confirmation=False,
                    ),
                )
            else:
                div_match = _VAR_DIV_RE.search(sanitized_code)
                if div_match is not None:
                    divisor_expr = div_match.group(1)
                    guard_ctx = list(entry.prev_hunk_lines[-8:]) + [code]
                    if not _has_zero_guard(divisor_expr, guard_ctx) and not _has_try_except_zero_guard(
                        entry.prev_hunk_lines, code, entry.next_hunk_lines
                    ):
                        _add_issue(
                            "division_by_zero",
                            LLMReviewIssueOutput(
                                title=f"Unguarded division by '{divisor_expr}' may cause division by zero",
                                severity="high",
                                category="bug",
                                file_path=entry.file_path,
                                line_number=entry.line_number,
                                evidence_snippet=raw_stripped,
                                description=(
                                    f"Division by '{divisor_expr}' has no visible zero/empty guard in the "
                                    "diff context; if callers can pass 0 or an empty collection, it will fail "
                                    "with ZeroDivisionError. 待人工确认调用方是否已保证非零约束。"
                                ),
                                suggestion=(
                                    f"Add an explicit guard such as `if {divisor_expr} <= 0: return 0.0` "
                                    "or raise a domain-specific validation error before dividing."
                                ),
                                needs_manual_confirmation=True,
                            ),
                        )

        # 4. N+1 Query in Loop
        if _QUERY_CALL_RE.search(code):
            loop_line = _find_enclosing_loop(entry.prev_hunk_lines, code)
            if loop_line is not None:
                _add_issue(
                    "n_plus_one",
                    LLMReviewIssueOutput(
                        title="Potential N+1 database query inside loop",
                        severity="medium",
                        category="performance",
                        file_path=entry.file_path,
                        line_number=entry.line_number,
                        evidence_snippet=f"{loop_line}\n{raw_stripped}",
                        description=(
                            "A database/ORM query is executed inside an iteration loop, which scales "
                            "query round-trips linearly with collection size (N+1 pattern)."
                        ),
                        suggestion=(
                            "Batch the lookup using an `IN (...)` clause, `selectinload`/`joinedload`, "
                            "or prefetch rows into a dictionary before the loop."
                        ),
                        needs_manual_confirmation=False,
                    ),
                )

        # 5. Unsafe Command Execution / Deserialization
        if (
            _SHELL_TRUE_RE.search(sanitized_code)
            or _has_multiline_shell_true(entry, sanitized_code)
            or _OS_SYSTEM_RE.search(sanitized_code)
            or _EVAL_EXEC_RE.search(sanitized_code)
            or _PICKLE_RE.search(sanitized_code)
            or (_YAML_LOAD_RE.search(sanitized_code) and "SafeLoader" not in code)
        ):
            _add_issue(
                "unsafe_execution",
                LLMReviewIssueOutput(
                    title="Unsafe dynamic code execution or deserialization",
                    severity="critical",
                    category="security",
                    file_path=entry.file_path,
                    line_number=entry.line_number,
                    evidence_snippet=raw_stripped,
                    description=(
                        "Detected shell=True, os.system, eval/exec, pickle, or unsafe yaml.load, "
                        "which can enable arbitrary command or code execution on untrusted input."
                    ),
                    suggestion=(
                        "Avoid shell=True/eval/exec/pickle; pass argument lists to subprocess without shell, "
                        "use yaml.safe_load(), and validate all external inputs."
                    ),
                    needs_manual_confirmation=False,
                ),
            )

    if not issues:
        summary = "Deterministic static analysis passed with no security, correctness, or performance issues detected."
        score = 96
        if diff_truncated:
            score = 92
            summary += " Note: Diff was truncated at character limit; omitted sections require 待人工确认."
        return LLMReviewOutput(
            verdict="approve",
            score=score,
            summary=summary,
            issues=[],
        )

    total_penalty = sum(_SEVERITY_PENALTY.get(item.severity, 5) for item in issues)
    score = max(0, min(100, 100 - total_penalty))
    has_blocking = any(item.severity in ("critical", "high") for item in issues)
    verdict: VerdictType = "request_changes" if (has_blocking or score < 70) else "comment"

    needs_manual = diff_truncated or any(item.needs_manual_confirmation for item in issues)
    summary = (
        f"Deterministic fallback analysis detected {len(issues)} issue(s) "
        f"(score {score}/100, verdict: {verdict})."
    )
    if needs_manual:
        summary += " 部分上下文缺失或存在待人工确认项，请结合完整上下文复核。"

    return LLMReviewOutput(
        verdict=verdict,
        score=score,
        summary=summary,
        issues=issues,
    )


def generate_fallback_fix_prompt(
    *,
    title: str,
    severity: str,
    category: str,
    file_path: str,
    line_number: int | None,
    evidence_snippet: str,
    description: str,
    suggestion: str,
    needs_manual_confirmation: bool = False,
    review_title: str | None = None,
    repo_name: str | None = None,
) -> LLMFixPromptOutput:
    """Generate a deterministic Markdown remediation prompt and verification checklist."""
    location = f"{file_path}:{line_number}" if line_number is not None else file_path
    lower_cat = category.lower()
    lower_title = title.lower()

    if "sql" in lower_title or "injection" in lower_title:
        fix_guidance = (
            "1. Replace all string interpolation/concatenation in the SQL statement with bound parameters.\n"
            "2. Use driver placeholders (`%s` / `?`) or SQLAlchemy `bindparam()` / ORM `.where(...)` expressions.\n"
            "3. Ensure dynamic identifiers (table/column/sort direction), if any, are validated against a strict allowlist."
        )
        steps = [
            f"Inspect `{location}` and verify every SQL query uses bound parameters instead of f-strings or concatenation.",
            "Add a unit test passing SQL metacharacters (e.g., `' OR '1'='1`) to verify input is treated as literal data.",
            "Run the backend test suite to confirm no regressions.",
        ]
    elif "secret" in lower_title or "credential" in lower_title or "key" in lower_title:
        fix_guidance = (
            "1. Remove the hardcoded credential literal from source code immediately.\n"
            "2. Load the value via `os.getenv(...)` or application `settings` backed by `.env` / secret manager.\n"
            "3. Rotate/revoke the exposed credential if it was ever committed or shared."
        )
        steps = [
            f"Confirm no literal secret remains in `{location}` or git diff.",
            "Verify `.env.example` documents the environment variable name with a safe placeholder only.",
            "Rotate the exposed secret in the upstream provider and re-run tests.",
        ]
    elif "division" in lower_title or "zero" in lower_title:
        fix_guidance = (
            "1. Add an explicit guard checking whether the denominator is `0` (or `<= 0` / empty) prior to division.\n"
            "2. Return a safe fallback value (e.g., `0.0`) or raise a clear `ValueError` matching the caller contract.\n"
            "3. Preserve numeric precision and existing return types."
        )
        steps = [
            f"Add unit tests for `{location}` covering denominator = `0`, negative/empty inputs, and normal non-zero inputs.",
            "Verify callers handle the guarded return value or validation exception cleanly.",
        ]
    elif "n+1" in lower_title or lower_cat == "performance":
        fix_guidance = (
            "1. Hoist the per-item database query outside the loop using a single batch query (`IN (...)` or `selectinload`).\n"
            "2. Index fetched records by foreign key in a Python `dict` for O(1) lookup inside the loop.\n"
            "3. Verify query count remains O(1) regardless of input list length."
        )
        steps = [
            f"Verify `{location}` executes a constant number of queries for 1, 10, and 100 items.",
            "Confirm output ordering and empty-input behavior match the original implementation.",
        ]
    else:
        fix_guidance = (
            f"1. Refactor `{location}` to address the {severity} {category} issue described below.\n"
            "2. Validate boundary/untrusted inputs and preserve existing API contracts.\n"
            "3. Add focused regression tests covering both the failure case and nominal path."
        )
        steps = [
            f"Apply the remediation in `{location}` following the suggested fix.",
            "Add targeted unit/integration tests covering edge cases and failure paths.",
            "Run the project test suite and linter to confirm zero regressions.",
        ]

    manual_block = ""
    if needs_manual_confirmation:
        manual_block = (
            "\n## 待人工确认 (Manual Verification Required)\n"
            "- Diff context was incomplete or depended on external caller invariants. "
            "Confirm upstream caller guarantees and edge-case contracts before modifying behavior.\n"
        )
        steps.insert(0, "待人工确认: Inspect surrounding function and callers to confirm preconditions before editing.")

    prompt_markdown = (
        f"# Fix Prompt: {title}\n\n"
        f"## Context\n"
        f"- **File**: `{location}`\n"
        f"- **Severity**: `{severity}` | **Category**: `{category}`\n"
        f"- **Repository**: `{repo_name or 'N/A'}` | **Review**: {review_title or 'N/A'}\n\n"
        f"## Problem & Evidence\n"
        f"{description or 'Issue detected during automated code review.'}\n\n"
        f"```text\n{evidence_snippet or '(no snippet captured)'}\n```\n"
        f"{manual_block}\n"
        f"## Fix Requirements\n"
        f"{fix_guidance}\n\n"
        f"### Reviewer Suggestion\n"
        f"{suggestion or 'Apply minimal, safe remediation preserving public interfaces.'}\n\n"
        f"## Acceptance Criteria\n"
        f"- Root cause at `{location}` is eliminated with minimal, localized changes.\n"
        f"- Edge cases and invalid inputs are safely handled.\n"
        f"- Automated regression tests pass.\n"
    )

    return LLMFixPromptOutput(
        prompt_markdown=prompt_markdown,
        verification_steps=steps,
    )


def generate_fallback_fix_code(
    *,
    title: str,
    severity: str,
    file_path: str,
    line_number: int | None,
    description: str,
    suggestion: str,
    language: str,
    full_file_mode: bool,
    context_code: str,
) -> LLMFixCodeOutput:
    """Deterministic patch scaffold when no LLM provider is available.

    Keeps the original code with a TODO banner so the fix drawer still
    offers an applicable artifact; confidence is explicitly ``low``.
    """
    location = f"{file_path}:{line_number}" if line_number is not None else file_path
    token = _COMMENT_TOKENS.get((language or "").lower(), "#")
    mode_note = "完整文件" if full_file_mode else "缺陷片段"
    banner = (
        f"{token} TODO(auto-fix, {severity}): {title}\n"
        f"{token}   位置: {location} · 上下文: {mode_note}\n"
        f"{token}   当前无可用 AI 模型（确定性降级），请按建议人工完成修复:\n"
        f"{token}   {(suggestion or description or '参见问题描述')[:200]}\n"
    )
    patch = f"{banner}{context_code or ''}"
    if not patch.strip():
        patch = f"{banner}{token} (原上下文为空)"
    explanation = (
        f"未配置可用的 AI 模型，已生成确定性修复脚手架：保留{('完整文件' if full_file_mode else '缺陷片段')}原始内容"
        "并在顶部插入 TODO 修复指引。问题需按修复建议人工处理后再应用。"
    )
    return LLMFixCodeOutput(
        patch_code=patch,
        explanation=explanation,
        confidence="low",
    )


# ---------------------------------------------------------------------------
# Deterministic chat assistant fallback
# ---------------------------------------------------------------------------

_FALLBACK_NOTE = "\n\n> 本回复由本地确定性降级引擎生成（未配置模型 Provider 或上游 LLM 调用失败）。前往侧边栏「模型配置 (BYOK)」添加并激活模型即可获得完整 AI 能力。"


def _snake_case(text: str) -> str:
    cleaned = re.sub(r"[^0-9a-zA-Z\u4e00-\u9fff]+", "_", text.strip())
    cleaned = re.sub(r"_+", "_", cleaned).strip("_").lower()
    if not cleaned:
        cleaned = "task"
    if cleaned[0].isdigit():
        cleaned = f"t_{cleaned}"
    return cleaned[:64]


def fallback_chat_reply(
    user_message: str,
    *,
    review: dict | None = None,
    issue: dict | None = None,
    file: dict | None = None,
) -> str:
    """Deterministic rule-based assistant reply grounded in review/issue/file context."""
    message = (user_message or "").strip()
    lower = message.lower()

    if file is not None:
        fname = file.get("filename", "unknown")
        lang = file.get("language", "python")
        lines = int(file.get("line_count", 0) or 0)
        funcs = file.get("symbols", []) or []
        parts = [
            f"**编辑器文件上下文**：`{fname}`（{lang}，{lines} 行）",
            f"- 识别符号：{('、'.join(f'`{f}`' for f in funcs[:10]) or '(未识别到函数/类)')}",
            "",
            "你可以这样继续：",
            "- 使用对话面板顶部的文件快捷操作（解释 / 优化 / 修复 / 注释）",
            "- 直接把修改要求写在消息里，AI 会结合文件内容作答",
        ]
        if any(kw in lower for kw in ("bug", "问题", "风险", "检查", "review")):
            parts.append("")
            parts.append("确定性快速体检：")
            parts.append(f"- 行数：{lines}（{'较多，建议拆分' if lines > 200 else '规模适中'}）")
            todo_count = int(file.get("todo_count", 0) or 0)
            if todo_count:
                parts.append(f"- 检测到 {todo_count} 处 TODO/FIXME 待处理")
            if lang == "python" and lines > 0 and "def " not in str(file.get("content", "")):
                parts.append("- 未检测到函数定义，建议模块化封装")
        return "\n".join(parts) + _FALLBACK_NOTE

    if issue is not None:
        location = issue.get("file_path", "unknown")
        line = issue.get("line_number")
        loc = f"{location}:{line}" if line is not None else location
        parts = [
            f"**问题上下文**：`{issue.get('title', '未知问题')}`",
            f"- 级别：`{issue.get('severity', '?')}` / 分类：`{issue.get('category', '?')}`",
            f"- 位置：`{loc}`",
            f"- 状态：`{issue.get('status', 'open')}`",
            "",
        ]
        if any(kw in lower for kw in ("修", "fix", "改", "解决", "how")):
            parts.extend(
                [
                    "**修复建议**：",
                    f"1. 定位 `{loc}`，理解 `{issue.get('title', '该问题')}` 的根因。",
                    "2. 按“最小安全改动”原则修改，不扩散影响面。",
                    "3. 为该缺陷补充回归测试（先写失败测试再修复）。",
                    "4. 在问题中心执行“生成修复提示词”可获得完整可复制的修复 Prompt。",
                ]
            )
        else:
            desc = issue.get("description") or "（无描述）"
            parts.append(f"**描述**：{desc[:600]}")
            suggestion = issue.get("suggestion")
            if suggestion:
                parts.append(f"**建议**：{suggestion[:400]}")
        return "\n".join(parts) + _FALLBACK_NOTE

    if review is not None:
        issues = review.get("issues") or []
        verdict = review.get("verdict") or "pending"
        score = review.get("score")
        parts = [f"**审查上下文**：{review.get('title', '未命名审查')}"]
        parts.append(f"- 结论：`{verdict}` | 评分：{score if score is not None else 'N/A'} | 问题数：{len(issues)}")
        if any(kw in lower for kw in ("多少", "几个", "count", "数量")):
            sev: dict[str, int] = {}
            for it in issues:
                sev[it.get("severity", "info")] = sev.get(it.get("severity", "info"), 0) + 1
            if sev:
                parts.append("- 严重级别分布：" + "、".join(f"`{k}`×{v}" for k, v in sorted(sev.items())))
            else:
                parts.append("- 未检测到任何问题。")
        elif any(kw in lower for kw in ("严重", "critical", "high", "高危")):
            blocking = [it for it in issues if it.get("severity") in ("critical", "high")]
            if blocking:
                parts.append("**高危问题**：")
                for it in blocking[:10]:
                    parts.append(f"- `{it.get('severity')}` {it.get('title')}（`{it.get('file_path')}`）")
            else:
                parts.append("- 当前审查无 critical/high 级别问题。")
        elif any(kw in lower for kw in ("总结", "摘要", "summary", "结论")):
            parts.append(f"**审查摘要**：{review.get('summary') or '（暂无摘要）'}")
        else:
            if issues:
                parts.append("**问题清单（前 5 条）**：")
                for it in issues[:5]:
                    parts.append(f"- `{it.get('severity')}` {it.get('title')}（`{it.get('file_path')}`）")
            else:
                parts.append("该审查未发现问题。")
            parts.append("")
            parts.append("可以继续问我：`有多少个问题`、`总结一下`、`列出严重问题`。")
        return "\n".join(parts) + _FALLBACK_NOTE

    if any(kw in lower for kw in ("你好", "hi", "hello", "在吗")):
        return (
            "你好，我是 Argus AI 工程助手。我可以：\n"
            "- 解读代码审查报告与问题详情\n"
            "- 讨论修复方案与测试策略（TDD）\n"
            "- 讲解需求拆解（SDD）与部署管道流程\n"
            "\n直接把问题发给我就行。" + _FALLBACK_NOTE
        )
    if any(kw in lower for kw in ("审查", "review", "diff", "提交代码")):
        return (
            "**关于代码审查**：\n"
            "1. 在「我的提交」页新建审查，粘贴 `git diff`（支持幂等键防重复提交）。\n"
            "2. 审查状态机：解析 → LLM 审查 → 持久化 → 完成，可实时查看过程矩阵。\n"
            "3. 结果进入「审查报告」与「问题中心」，问题可单独生成修复提示词。" + _FALLBACK_NOTE
        )
    if any(kw in lower for kw in ("需求", "sdd", "拆解", "spec")):
        return (
            "**关于需求驱动开发（SDD）**：\n"
            "1. 在「需求工作台」录入需求文档。\n"
            "2. 点击「AI 拆解」生成带验收标准的任务列表。\n"
            "3. 每个任务按 TDD 流程推进：先测试 → 后实现 → 运行测试。" + _FALLBACK_NOTE
        )
    if any(kw in lower for kw in ("测试", "tdd", "单测")):
        return (
            "**关于测试驱动开发（TDD）**：\n"
            "- 红灯：先生成失败测试套件（覆盖验收标准与边界）。\n"
            "- 绿灯：再生成最小实现让测试通过。\n"
            "- 重构：运行静态契约校验确认测试与实现匹配。" + _FALLBACK_NOTE
        )
    if any(kw in lower for kw in ("部署", "deploy", "发布", "运维", "ops")):
        return (
            "**关于部署与运维**：\n"
            "1. 在「交付管道」选择需求与环境（dev/staging/prod）发起部署。\n"
            "2. 管道步骤：准备 → 构建 → 测试 → 部署 → 验证；TDD 阶段未通过的任务会阻断测试步骤。\n"
            "3. 运维总览可一键生成 AI 运维洞察报告。" + _FALLBACK_NOTE
        )

    return (
        "我目前运行在确定性降级模式，能确定性地回答平台流程与上下文数据问题。\n"
        "建议尝试：\n"
        "- 在「审查报告」或「问题中心」绑定上下文后提问（回答会带数据）\n"
        "- 在侧边栏「模型配置 (BYOK)」添加并激活模型 Provider（OpenAI 兼容：GLM / DeepSeek / Kimi / Ollama 等）后可获得完整对话能力" + _FALLBACK_NOTE
    )


# ---------------------------------------------------------------------------
# Deterministic SDD decomposition fallback
# ---------------------------------------------------------------------------

_NUMBERED_ITEM_RE = re.compile(r"^\s*(?:\d+[.、)]|[-*•])\s*(.+)$")


def fallback_decompose_requirement(
    *,
    title: str,
    description: str,
    language: str,
    priority: str,
) -> LLMDecomposeOutput:
    """Deterministically decompose a requirement into SDD tasks."""
    items: list[str] = []
    for raw_line in (description or "").splitlines():
        match = _NUMBERED_ITEM_RE.match(raw_line)
        if match:
            item = match.group(1).strip()
            if len(item) >= 4:
                items.append(item[:200])

    snake = _snake_case(title)
    tasks: list[LLMDecomposedTask] = []

    for idx, item in enumerate(items[:6], start=1):
        tasks.append(
            LLMDecomposedTask(
                title=f"实现：{item}",
                description=f"按需求「{title}」第 {idx} 条条目实现对应功能（语言：{language}）。",
                acceptance_criteria=[
                    f"「{item}」描述的行为按契约实现",
                    "覆盖正常输入与至少一种异常输入",
                    "配套单元测试全部通过",
                ],
                priority="high" if idx <= 2 else "medium",
            )
        )

    if not tasks:
        tasks.append(
            LLMDecomposedTask(
                title=f"实现核心功能：{title}",
                description=f"根据需求描述实现 `{snake}` 的核心行为（语言：{language}）。",
                acceptance_criteria=[
                    "输入输出契约明确定义并实现",
                    "正常路径行为符合需求描述",
                    "异常/边界输入有明确处理策略",
                ],
                priority="high",
            )
        )

    tasks.append(
        LLMDecomposedTask(
            title="编写单元测试（TDD 红灯阶段）",
            description=(
                f"在实现之前为 `{snake}` 编写失败测试套件，覆盖全部验收标准、"
                "边界值与失败路径。"
            ),
            acceptance_criteria=[
                "每个验收标准至少对应一个测试用例",
                "测试命名清晰（test_<行为>_<场景>）",
                "测试与实现解耦，可独立重复运行",
            ],
            priority="high",
        )
    )
    tasks.append(
        LLMDecomposedTask(
            title="异常与边界处理加固",
            description="针对空输入、非法类型、极端数值等场景补充防御逻辑与测试。",
            acceptance_criteria=[
                "空输入/非法输入不抛未捕获异常",
                "错误信息可读且类型稳定",
                "对应防御性测试通过",
            ],
            priority="medium",
        )
    )
    tasks.append(
        LLMDecomposedTask(
            title="集成验证与文档",
            description="串联全部任务做端到端验证，补充使用文档与变更说明。",
            acceptance_criteria=[
                "端到端场景手工验证通过",
                "README/使用说明已更新",
                "全部任务测试套件通过",
            ],
            priority="low",
        )
    )

    notes = (
        f"确定性拆解：从需求「{title}」解析出 {len(items)} 条显式条目，"
        f"并补充 TDD 测试、边界加固与集成验证任务。"
    )
    return LLMDecomposeOutput(tasks=tasks, notes=notes)


# ---------------------------------------------------------------------------
# Deterministic TDD generation fallbacks
# ---------------------------------------------------------------------------


def fallback_generate_tests(
    *,
    task_title: str,
    task_description: str,
    acceptance_criteria: list[str],
    language: str,
    requirement_title: str,
) -> LLMTestGenOutput:
    """Deterministically scaffold a failing pytest suite from acceptance criteria."""
    target = _snake_case(task_title)
    criteria = [c for c in acceptance_criteria if c and c.strip()] or ["核心行为符合任务描述"]

    lines = [
        f'"""Deterministic TDD test scaffold for: {task_title}"""',
        "import pytest",
        "",
        f"# TDD 红灯阶段：以下测试基于任务 `{task_title}` 的验收标准生成。",
        f"# 实现模块生成后，取消注释并按实际接口导入（预期入口函数：`{target}`）。",
        f"# from implementation import {target}",
        "",
    ]
    for idx, criterion in enumerate(criteria, start=1):
        safe_name = _snake_case(criterion)[:40] or f"case_{idx}"
        lines.append(f"def test_{target}_{safe_name}():")
        lines.append(f'    """AC {idx}: {criterion}"""')
        lines.append("    # TODO: 断言实现行为，例如：")
        lines.append(f"    # assert {target}(...) is not None")
        lines.append("    assert True  # 占位断言：实现生成后替换为真实校验")
        lines.append("")
    lines.append(f"def test_{target}_rejects_invalid_input():")
    lines.append('    """异常路径：非法输入应被安全拒绝"""')
    lines.append("    # TODO: 覆盖空输入/非法类型")
    lines.append("    assert True")

    code = "\n".join(lines)
    return LLMTestGenOutput(
        test_code=code,
        notes=f"确定性测试脚手架：{len(criteria)} 条验收标准 + 1 条异常路径占位测试。",
    )


def fallback_generate_code(
    *,
    task_title: str,
    task_description: str,
    acceptance_criteria: list[str],
    language: str,
    requirement_title: str,
    test_code: str,
) -> LLMCodeGenOutput:
    """Deterministically scaffold the implementation module matching test contracts."""
    target = _snake_case(task_title)
    criteria = [c for c in acceptance_criteria if c and c.strip()]
    doc_lines = [f'"""Implementation scaffold for task: {task_title}', ""]
    if criteria:
        doc_lines.append("Acceptance criteria:")
        for c in criteria:
            doc_lines.append(f"- {c}")
    doc_lines.append('"""')

    code = "\n".join(
        [
            *doc_lines,
            "from __future__ import annotations",
            "",
            "",
            f"def {target}(*args, **kwargs):",
            '    """核心入口：按任务契约实现最小安全行为。"""',
            "    # 确定性实现脚手架：请按验收标准补全真实逻辑。",
            "    if args and isinstance(args[0], (list, dict, str)) and not args[0]:",
            "        raise ValueError(\"empty input is not allowed\")",
            "    return None",
        ]
    )
    return LLMCodeGenOutput(
        implementation_code=code,
        notes="确定性实现脚手架：已定义入口函数与空输入防御，待补全业务逻辑。",
    )


# ---------------------------------------------------------------------------
# Deterministic ops insight fallback
# ---------------------------------------------------------------------------


def fallback_ops_insight(overview_payload: dict) -> str:
    """Deterministically render an ops report from aggregated telemetry."""
    reviews = overview_payload.get("reviews", {})
    issues = overview_payload.get("issues", {})
    sdd = overview_payload.get("sdd", {})
    deploys = overview_payload.get("deployments", {})
    terminal = overview_payload.get("terminal", {})
    llm = overview_payload.get("llm", {})

    open_issues = issues.get("open", 0)
    total_issues = issues.get("total", 0)
    failed_reviews = reviews.get("failed", 0)
    total_reviews = reviews.get("total", 0)
    running_deploys = deploys.get("running", 0)
    failed_deploys = deploys.get("failed", 0)
    total_deploys = deploys.get("total", 0)
    pending_tasks = sdd.get("pending_tasks", 0)
    total_tasks = sdd.get("total_tasks", 0)

    health = "良好"
    if open_issues > 20 or (total_reviews > 0 and failed_reviews / total_reviews > 0.2):
        health = "需关注"
    if failed_deploys >= 3 or open_issues > 50:
        health = "风险"

    lines = [
        "## 总体健康度",
        f"- 评级：**{health}**",
        f"- 审查：{total_reviews} 次（失败 {failed_reviews}）| 问题：未处理 {open_issues}/{total_issues}",
        f"- SDD 任务：{total_tasks} 个（待推进 {pending_tasks}）| 部署：{total_deploys} 次（失败 {failed_deploys}，进行中 {running_deploys}）",
        "",
        "## 关键风险",
    ]
    risks: list[str] = []
    if open_issues > 0:
        risks.append(f"- 存在 {open_issues} 个未处理问题，建议按严重级别排序清零")
    if failed_deploys > 0:
        risks.append(f"- {failed_deploys} 次部署失败，检查 TDD 阶段未通过的任务")
    if llm.get("is_fallback_ratio") is not None and llm["is_fallback_ratio"] > 0.5:
        risks.append("- LLM 降级比例偏高，请检查 LLM_API_KEY 配置与上游可用性")
    if not risks:
        risks.append("- 当前无显著风险信号")
    lines.extend(risks)

    lines.extend(
        [
            "",
            "## 趋势洞察",
            f"- 审查完成率：{(reviews.get('completed', 0) / total_reviews * 100):.0f}%" if total_reviews else "- 暂无审查数据",
            f"- LLM 累计成本：${llm.get('total_cost_usd', 0)} | Token：{llm.get('total_tokens', 0)}",
            (
                f"- 智能终端：主机 {terminal.get('hosts', 0)} 台（在线 {terminal.get('online_hosts', 0)}）"
                f" | 命令 {terminal.get('commands', 0)} 条 | 拦截高危 {terminal.get('blocked_commands', 0)} 次"
            ),
            "",
            "## 建议动作",
            "- 优先处理 critical/high 级别未解决问题",
            "- 将失败部署关联的需求任务回炉 TDD 流程",
            "- 保持“问题清零”节奏，再发起下一轮部署",
        ]
    )
    return "\n".join(lines) + _FALLBACK_NOTE


# ---------------------------------------------------------------------------
# Deterministic prompt-evolution insight fallback (v0.25.0)
# ---------------------------------------------------------------------------

_OP_LABELS = {
    "code_review": "代码审查",
    "sdd_decompose": "需求拆解",
    "sdd_generate": "SDD 文档生成",
    "tdd_generate": "TDD 生成",
    "auto_fix": "自动修复",
    "fix_prompt": "修复提示词",
    "chat": "对话助手",
    "ops_insight": "运维洞察",
    "model_eval": "模型竞技场",
}


def fallback_prompt_evolution(failure_digest: dict) -> str:
    """Deterministically render a prompt improvement report from failure stats."""
    operations = failure_digest.get("operations") or []
    if not operations:
        return "窗口内没有失败调用记录，无需生成 Prompt 改进建议。" + _FALLBACK_NOTE

    lines = ["## 失败模式诊断"]
    for entry in operations:
        op = str(entry.get("operation", "unknown"))
        label = _OP_LABELS.get(op, op)
        parts = []
        if entry.get("fallback_count"):
            parts.append(f"降级 {entry['fallback_count']} 次")
        if entry.get("error_count"):
            parts.append(f"报错 {entry['error_count']} 次")
        if entry.get("quota_exceeded_count"):
            parts.append(f"配额拦截 {entry['quota_exceeded_count']} 次")
        models = ", ".join((entry.get("models") or [])[:3]) or "未知模型"
        lines.append(
            f"- **{label}（{op}）**：共 {entry.get('total_failures', 0)} 次失败（{'，'.join(parts)}）；涉及模型：{models}"
        )

    lines.extend(["", "## Prompt 改进建议"])
    suggestions: list[str] = []
    for entry in operations:
        op = str(entry.get("operation", "unknown"))
        label = _OP_LABELS.get(op, op)
        sample = "; ".join((entry.get("sample_errors") or [])[:2])
        if entry.get("error_count"):
            suggestions.append(
                f"- **{label}**：出现结构化输出解析失败（样本：{sample[:160] or 'N/A'}）。"
                "建议在系统提示中追加约束行："
                "“必须输出一个合法 JSON 对象；所有字段使用简体中文；不要输出任何 JSON 之外的文字或代码围栏。”"
            )
        elif entry.get("fallback_count"):
            suggestions.append(
                f"- **{label}**：多次触发确定性降级。建议在提示中显式给出输出字段清单与示例结构，"
                "降低模型自由发挥导致的解析失败率。"
            )
    if not suggestions:
        suggestions.append("- 当前失败均为基础设施类（鉴权/配额/超时），调整 Prompt 收益有限，优先修复上游配置。")
    lines.extend(suggestions)

    lines.extend(
        [
            "",
            "## 预期收益",
            "- 结构化约束行通常可将 JSON 解析失败率降低一半以上",
            "- 明确字段清单能减少空输出与降级次数，缩短端到端延迟",
            "- 建议采纳本条目后观察一个窗口（约 14 天）的失败率变化再迭代",
        ]
    )
    return "\n".join(lines) + _FALLBACK_NOTE


# ---------------------------------------------------------------------------
# Deterministic workspace inline-assist fallback
# ---------------------------------------------------------------------------

_COMMENT_TOKENS = {
    "python": "#",
    "go": "//",
    "java": "//",
    "typescript": "//",
    "javascript": "//",
}

_SYMBOL_RE = re.compile(r"^\s*(?:def|class|func|type|interface|public|private|protected)\s+([A-Za-z_][\w]*)")


def _analyze_code(code: str) -> dict:
    lines = (code or "").splitlines()
    symbols = []
    for line in lines:
        match = _SYMBOL_RE.match(line)
        if match:
            symbols.append(match.group(1))
    todo_count = sum(1 for line in lines if "TODO" in line or "FIXME" in line)
    imports = sum(1 for line in lines if line.strip().startswith(("import ", "from ", "require(")))
    return {
        "line_count": len(lines),
        "symbols": symbols[:24],
        "todo_count": todo_count,
        "imports": imports,
    }


def fallback_workspace_assist(
    *,
    action: str,
    code: str,
    language: str,
    filename: str | None,
) -> str:
    """Deterministic inline assist grounded in static code structure analysis."""
    stats = _analyze_code(code)
    lines = (code or "").splitlines()
    token = _COMMENT_TOKENS.get(language, "#")
    name = filename or "未命名文件"
    stats_lines = [
        f"- 行数：{stats['line_count']}",
        f"- 识别符号（{len(stats['symbols'])}）：{('、'.join(f'`{s}`' for s in stats['symbols'][:10]) or '无')}",
        f"- import 语句：{stats['imports']} | TODO/FIXME：{stats['todo_count']}",
    ]

    if action == "explain":
        body = [
            f"### 结构分析：`{name}`",
            *stats_lines,
            "",
            "**逐段解读（确定性模式）**：",
        ]
        for index, line in enumerate(lines[:60], start=1):
            stripped = line.strip()
            if not stripped:
                continue
            if stripped.startswith(("def ", "class ", "func ", "type ", "interface ")):
                body.append(f"- L{index}：定义 `{stripped.split('(')[0].split(':')[0]}`")
            elif stripped.startswith(("import ", "from ")):
                body.append(f"- L{index}：依赖引入")
            elif "return" in stripped:
                body.append(f"- L{index}：返回值出口")
            elif "raise" in stripped or "throw" in stripped:
                body.append(f"- L{index}：异常抛出点")
            elif "TODO" in stripped or "FIXME" in stripped:
                body.append(f"- L{index}：待办标记")
        if stats["symbols"]:
            body.append("")
            body.append("建议：优先为主符号补充文档字符串并明确输入输出契约。")
        return "\n".join(body) + _FALLBACK_NOTE

    if action == "optimize":
        checklist = [
            "拆分过长函数（建议单函数不超过 50 行）",
            "为公开符号补充文档字符串/类型标注",
            "消除重复逻辑，提取公共辅助函数",
            "将魔法数字提取为命名常量",
            "梳理异常处理层级，避免裸 except",
        ]
        header = [f"{token} 优化建议（确定性检查清单）"]
        header.extend(f"{token} {item}" for item in checklist)
        commented = "\n".join(header) + "\n\n" + (code or "")
        return (
            "### 优化建议\n"
            + "\n".join(f"- {item}" for item in checklist)
            + f"\n\n以下为追加检查清单注释后的完整代码：\n\n```\n{commented}\n```"
            + _FALLBACK_NOTE
        )

    if action == "fix":
        risks = []
        joined = "\n".join(lines)
        if "except:" in joined or "except Exception" in joined and "pass" in joined:
            risks.append("存在过宽异常捕获或静默吞异常，请收窄捕获范围并记录日志")
        if re.search(r"(password|secret|token|api_key)\s*=\s*['\"]", joined, re.IGNORECASE):
            risks.append("检测到疑似硬编码密钥/口令，请改用环境变量或密钥管理")
        if re.search(r"(\+\s*str\(|f['\"].*\{|['\"].*\+\s*\w+\s*\+\s*['\"])\s*(WHERE|SELECT|INSERT)", joined, re.IGNORECASE) or (
            "execute(" in joined and ("+" in joined or "f'" in joined or 'f"' in joined)
        ):
            risks.append("SQL 语句疑似拼接变量，存在注入风险，请使用参数化查询")
        if stats["todo_count"]:
            risks.append(f"存在 {stats['todo_count']} 处 TODO/FIXME，可能隐藏未完成逻辑")
        if not risks:
            risks.append("未发现确定性规则可命中的高风险模式；建议补充单元测试后再重构")
        header = [f"{token} 修复清单（确定性检查）"]
        header.extend(f"{token} {item}" for item in risks)
        commented = "\n".join(header) + "\n\n" + (code or "")
        return (
            "### 风险与修复建议\n"
            + "\n".join(f"- {item}" for item in risks)
            + f"\n\n以下为追加修复清单注释后的完整代码：\n\n```\n{commented}\n```"
            + _FALLBACK_NOTE
        )

    if action == "comment":
        header = [
            f"{token} 文件：{name}（{language}）",
            f"{token} 行数：{stats['line_count']} | 符号：{len(stats['symbols'])} 个",
            f"{token} 说明：由确定性降级引擎生成的结构注释，请按需精简。",
            "",
        ]
        commented_body = []
        for line in lines:
            stripped = line.strip()
            if stripped.startswith(("def ", "class ", "func ", "type ", "interface ")):
                symbol = stripped.split("(")[0].split(":")[0].split()[-1]
                indent = line[: len(line) - len(line.lstrip())]
                commented_body.append(
                    f"{indent}{token} TODO(文档): 说明 {symbol} 的职责、参数与返回值契约"
                )
            commented_body.append(line)
        full = "\n".join(header) + "\n".join(commented_body)
        return (
            f"### 注释建议：`{name}`\n"
            "- 为主函数/类补充职责说明注释（已在下方代码中插入占位）\n"
            "- 关键分支逻辑建议补充行内注释\n\n"
            f"```\n{full}\n```"
            + _FALLBACK_NOTE
        )

    # custom
    return (
        "### 自定义指令（确定性降级模式）\n"
        f"已收到你的指令，但当前未配置 `LLM_API_KEY`，无法由大模型执行自由改写。\n"
        f"当前文件 `{name}` 静态概况：\n"
        + "\n".join(stats_lines)
        + "\n\n可先用「解释 / 优化 / 修复 / 注释」按钮获得确定性分析，"
        "或配置 LLM_API_KEY 后重试。" + _FALLBACK_NOTE
    )


# ---------------------------------------------------------------------------
# Deterministic workspace project-analysis fallback (v0.20.0)
# ---------------------------------------------------------------------------


def fallback_workspace_analyze(files: list) -> str:
    """Deterministic project report: directory tree + language/structure stats.

    ``files`` is a list of objects with ``path``, ``language`` and ``content``
    attributes (prompt AnalyzeFile or ORM WorkspaceFile both fit).
    """
    by_language: dict[str, int] = {}
    by_dir: dict[str, list[str]] = {}
    total_lines = 0
    total_symbols = 0
    for item in files:
        # AnalyzeFile carries the full relative path in `path` (no filename);
        # ORM WorkspaceFile splits it into directory `path` + `filename`.
        filename = getattr(item, "filename", None)
        if filename:
            directory = item.path or ""
            rel = f"{directory}/{filename}" if directory else filename
        else:
            rel = str(item.path or "")
            directory = rel.rsplit("/", 1)[0] if "/" in rel else ""
            filename = rel.rsplit("/", 1)[-1]
        by_language[item.language] = by_language.get(item.language, 0) + 1
        by_dir.setdefault(directory, []).append(filename)
        stats = _analyze_code(item.content or "")
        total_lines += stats["line_count"]
        total_symbols += len(stats["symbols"])

    lang_lines = [
        f"- {lang}：{count} 个文件" for lang, count in sorted(by_language.items(), key=lambda kv: -kv[1])
    ]
    tree_lines = []
    for directory in sorted(by_dir):
        names = sorted(by_dir[directory])
        label = f"{directory}/" if directory else "(根目录)"
        tree_lines.append(f"- **{label}**（{len(names)} 个文件）：{('、'.join(names[:12]))}{'…' if len(names) > 12 else ''}")

    body = [
        "## 技术栈与依赖",
        *(lang_lines or ["- 暂无文件"]),
        f"- 合计 {len(files)} 个文件、约 {total_lines} 行代码、识别符号 {total_symbols} 个",
        "",
        "## 模块结构",
        *(tree_lines or ["- 暂无文件"]),
        "",
        "## 业务逻辑概览",
        "- 确定性降级模式无法阅读文件语义；请配置 LLM_API_KEY 获得大模型生成的业务流程分析。",
        "- 可先通过目录结构与文件命名（entry/model/util/test 等）人工梳理模块职责。",
        "",
        "## 模块依赖关系",
        "- 降级模式未做跨文件 import 分析；建议关注根目录入口文件与其直接依赖的模块。",
        "",
        "## 潜在风险与改进建议",
        "- 为核心模块补充单元测试，保证后续重构安全。",
        "- 若文件数量较多，建议按目录拆分构建单元或包。",
    ]
    return "\n".join(body) + _FALLBACK_NOTE


# ---------------------------------------------------------------------------
# Deterministic SDD document generation fallback (requirement factory)
# ---------------------------------------------------------------------------


def fallback_generate_sdd_document(
    *,
    keywords: str,
    sections: list[dict],
) -> LLMSddDocumentOutput:
    """Deterministically draft an SDD document skeleton from template sections."""
    kw = (keywords or "").strip()
    topic = kw[:60] if kw else "新需求"
    filled: list[LLMSddSection] = []
    for idx, section in enumerate(sections[:16]):
        title = str(section.get("title", f"章节{idx + 1}")).strip()
        key = str(section.get("key", f"section_{idx + 1}")).strip()
        hint = str(section.get("hint", "")).strip()
        content_lines = [
            f"围绕「{topic}」填写本章节。",
            "",
            f"- 关注点：{hint or '按章节标题要求展开'}",
            "- 待补充：配置 LLM_API_KEY 后由大模型按关键字生成完整内容。",
        ]
        if key in ("acceptance",):
            content_lines.append("- AC1：核心正常路径行为符合描述")
            content_lines.append("- AC2：异常/边界输入有明确处理")
        filled.append(
            LLMSddSection(key=key, title=title, content="\n".join(content_lines))
        )
    return LLMSddDocumentOutput(
        title=f"{topic} SDD 文档",
        summary=f"基于关键字「{topic}」与所选模板生成的规格文档骨架（确定性降级模式）。",
        sections=filled,
    )
