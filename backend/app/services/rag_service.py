"""RAG retrieval service: semantic (embedding) search with keyword fallback.

This is the retrieval layer behind the "gets stronger with use" promise:
requirements, TDD tasks, and team knowledge are indexed into ``rag_chunks``;
SDD decomposition and TDD generation then retrieve the most similar history
and inject it into prompts.

Design notes:
- Embeddings live as JSON float arrays (works on SQLite and PostgreSQL alike).
- When embeddings are unavailable (no API key, provider without /embeddings,
  request failure) retrieval silently degrades to keyword search — the RAG
  gear keeps turning, just less precisely.
- Every entry point is best-effort: indexing/retrieval failures never break
  the main generation pipeline.
"""

from __future__ import annotations

import json
import logging
import math
import re
import uuid
from dataclasses import dataclass

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.base import utcnow
from app.llm.client import llm
from app.models.rag import RagChunk
from app.models.workspace import WorkspaceFile

logger = logging.getLogger(__name__)

MAX_RAG_CHARS = 800
MAX_SCAN_ROWS = 500
MAX_CODEBASE_FILES = 500

# v0.26.0 @codebase retrieval: workspace file chunks share the rag_chunks
# table with a dedicated source_type; source_id format is "{file_id}:{chunk}".
CODEBASE_SOURCE_TYPE = "workspace_file"
_CODEBASE_CHUNK_CHARS = 700
_CODEBASE_CONTEXT_SNIPPET_CHARS = 600

_KEYWORD_RE = re.compile(r"[A-Za-z][A-Za-z0-9_]{1,}|[\u4e00-\u9fff]{2,}")
_CAMEL_SPLIT_RE = re.compile(r"[A-Z]?[a-z]+|[A-Z]+(?=[A-Z][a-z]|\b)|\d+")


def _tokenize_bm25(text: str) -> list[str]:
    """Code-aware BM25 tokenizer: keeps exact identifiers + splits snake_case/camelCase + CJK bigrams."""
    tokens: list[str] = []
    for raw in _KEYWORD_RE.findall(text or ""):
        if raw[0].isascii():
            low = raw.lower()
            tokens.append(low)
            if "_" in raw:
                for part in raw.split("_"):
                    if len(part) >= 2:
                        tokens.append(part.lower())
            elif any(c.isupper() for c in raw[1:]):
                for part in _CAMEL_SPLIT_RE.findall(raw):
                    if len(part) >= 2:
                        tokens.append(part.lower())
        else:
            for i in range(len(raw) - 1):
                tokens.append(raw[i : i + 2])
    return tokens


def _bm25_scores(query: str, rows: list[RagChunk], k1: float = 1.5, b: float = 0.75) -> dict[int, float]:
    """Compute Okapi BM25 scores over candidate chunks with 2x title weight."""
    q_terms = list(dict.fromkeys(_tokenize_bm25(query)))
    if not q_terms or not rows:
        return {}
    doc_tokens: list[list[str]] = []
    doc_freq: dict[str, int] = {t: 0 for t in q_terms}
    q_set = set(q_terms)
    for row in rows:
        # Weight title terms twice so filename / symbol headings rank higher
        t_toks = _tokenize_bm25(row.title)
        c_toks = _tokenize_bm25(row.content)
        toks = t_toks + t_toks + c_toks
        doc_tokens.append(toks)
        present = set(toks) & q_set
        for term in present:
            doc_freq[term] += 1

    n_docs = len(rows)
    avgdl = sum(len(d) for d in doc_tokens) / max(n_docs, 1)
    scores: dict[int, float] = {}
    for idx, toks in enumerate(doc_tokens):
        if not toks:
            continue
        dl = len(toks)
        tf_map: dict[str, int] = {}
        for tok in toks:
            if tok in q_set:
                tf_map[tok] = tf_map.get(tok, 0) + 1
        if not tf_map:
            continue
        score = 0.0
        for term, tf in tf_map.items():
            df = doc_freq.get(term, 0)
            idf = math.log(1.0 + (n_docs - df + 0.5) / (df + 0.5))
            denom = tf + k1 * (1.0 - b + b * (dl / max(avgdl, 1.0)))
            score += idf * ((tf * (k1 + 1.0)) / max(denom, 1e-9))
        if score > 0:
            scores[idx] = score
    return scores


@dataclass(frozen=True)
class RagHit:
    """One retrieval result row."""

    source_type: str
    source_id: str
    title: str
    content: str
    score: float
    mode: str  # "semantic" | "keyword" (backward-compatible API contract)
    ranking: str = "semantic"  # "hybrid-rrf" | "semantic" | "bm25"


@dataclass(frozen=True)
class CodebaseHit:
    """One @codebase retrieval result, aggregated back to file level."""

    file_id: str
    path: str
    filename: str
    snippet: str
    score: float
    mode: str


def _extract_keywords(query: str) -> list[str]:
    """Pull search keywords: latin words (>=2 chars) and CJK 2-grams.

    CJK text has no word boundaries, so a run like "密码强度校验" is split
    into overlapping bigrams ("密码", "码强", "强度", ...) — good enough for
    substring scoring without pulling in a tokenizer dependency.
    """
    seen: dict[str, None] = {}
    for token in _KEYWORD_RE.findall(query or ""):
        if token[0].isascii():
            seen.setdefault(token.lower(), None)
        else:
            for i in range(len(token) - 1):
                seen.setdefault(token[i : i + 2], None)
    return list(seen)[:12]


def _cosine(a: list[float], b: list[float]) -> float:
    """Cosine similarity between two equal-length vectors (0.0 on mismatch)."""
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (na * nb)


def _decode_embedding(raw: str | None) -> list[float] | None:
    if not raw:
        return None
    try:
        vec = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if isinstance(vec, list) and vec and all(isinstance(v, (int, float)) for v in vec):
        return [float(v) for v in vec]
    return None


async def index_record(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID | None,
    source_type: str,
    source_id: str,
    title: str,
    content: str,
) -> None:
    """Upsert one record into the RAG index (best-effort, never raises).

    Embedding is attempted on every upsert; when it is unavailable the row is
    still stored (title/content) so keyword retrieval keeps working.
    """
    source_id = str(source_id)
    title = (title or "").strip()[:255]
    content = (content or "").strip()[:MAX_RAG_CHARS]
    try:
        row = (
            await db.execute(
                select(RagChunk).where(
                    RagChunk.source_type == source_type,
                    RagChunk.source_id == source_id,
                )
            )
        ).scalar_one_or_none()

        # Unchanged content and still enabled → skip (avoids re-embedding cost).
        if (
            row is not None
            and row.enabled
            and row.title == title
            and row.content == content
            and (row.embedding is not None)
        ):
            return

        embedding_json: str | None = None
        embedding_model: str | None = None
        vectors = await llm.embed_texts([f"{title}\n{content}"], db=db, user_id=owner_id)
        if vectors:
            embedding_json = json.dumps([round(v, 6) for v in vectors[0]])
            embedding_model = (settings.LLM_EMBEDDING_MODEL or "").strip()[:128] or None

        if row is None:
            db.add(
                RagChunk(
                    owner_id=owner_id,
                    source_type=source_type,
                    source_id=source_id,
                    title=title,
                    content=content,
                    embedding=embedding_json,
                    embedding_model=embedding_model,
                    enabled=True,
                )
            )
        else:
            row.owner_id = owner_id
            row.title = title
            row.content = content
            row.embedding = embedding_json
            row.embedding_model = embedding_model
            row.enabled = True
            row.updated_at = utcnow()
        await db.commit()
    except Exception:  # pragma: no cover - indexing must never break the pipeline
        logger.warning("RAG index upsert failed for %s/%s", source_type, source_id, exc_info=True)
        try:
            await db.rollback()
        except Exception:
            pass


async def set_record_enabled(
    db: AsyncSession,
    *,
    source_type: str,
    source_id: str,
    enabled: bool,
) -> None:
    """Mirror a source's enabled flag into the RAG index (best-effort)."""
    try:
        row = (
            await db.execute(
                select(RagChunk).where(
                    RagChunk.source_type == source_type,
                    RagChunk.source_id == str(source_id),
                )
            )
        ).scalar_one_or_none()
        if row is None or row.enabled == enabled:
            return
        row.enabled = enabled
        row.updated_at = utcnow()
        await db.commit()
    except Exception:  # pragma: no cover
        logger.warning("RAG enable-toggle failed for %s/%s", source_type, source_id, exc_info=True)


async def delete_record(
    db: AsyncSession,
    *,
    source_type: str,
    source_id: str,
) -> None:
    """Drop one record from the RAG index (best-effort)."""
    try:
        row = (
            await db.execute(
                select(RagChunk).where(
                    RagChunk.source_type == source_type,
                    RagChunk.source_id == str(source_id),
                )
            )
        ).scalar_one_or_none()
        if row is not None:
            await db.delete(row)
            await db.commit()
    except Exception:  # pragma: no cover
        logger.warning("RAG delete failed for %s/%s", source_type, source_id, exc_info=True)


async def search_similar(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID | None,
    query: str,
    limit: int | None = None,
    source_types: list[str] | None = None,
    exclude_source_ids: list[str] | None = None,
    hybrid: bool = False,
) -> list[RagHit]:
    """Retrieve the most similar indexed records for ``query``.

    When ``hybrid=True`` (used by ``@codebase`` retrieval) and embeddings exist,
    fuses Semantic Cosine ranking and Okapi BM25 lexical ranking via Reciprocal
    Rank Fusion (RRF, k=60) so exact code symbols AND semantic concepts both
    surface cleanly. When embeddings are unavailable, runs Okapi BM25.
    """
    limit = limit or settings.RAG_SIMILAR_LIMIT
    query = (query or "").strip()
    if not query:
        return []

    filters = [RagChunk.enabled.is_(True)]
    if owner_id is not None:
        filters.append(RagChunk.owner_id == owner_id)
    if source_types:
        filters.append(RagChunk.source_type.in_(source_types))
    if exclude_source_ids:
        filters.append(RagChunk.source_id.notin_([str(s) for s in exclude_source_ids]))

    try:
        rows = list(
            (
                await db.execute(
                    select(RagChunk)
                    .where(*filters)
                    .order_by(RagChunk.created_at.desc())
                    .limit(MAX_SCAN_ROWS)
                )
            )
            .scalars()
            .all()
        )
    except Exception:  # pragma: no cover - retrieval must never break generation
        logger.warning("RAG scan query failed", exc_info=True)
        return []
    if not rows:
        return []

    # --- Semantic / Hybrid (Semantic + BM25 RRF) path ----------------------
    query_vectors = await llm.embed_texts([query], db=db, user_id=owner_id)
    query_vec = query_vectors[0] if query_vectors else None
    semantic_rows = [(row, _decode_embedding(row.embedding)) for row in rows]
    has_embeddings = query_vec is not None and any(vec is not None for _, vec in semantic_rows)

    if has_embeddings and query_vec is not None:
        sem_scores: dict[int, float] = {}
        for idx, (_row, vec) in enumerate(semantic_rows):
            if vec is None:
                continue
            sc = _cosine(query_vec, vec)
            if sc >= settings.RAG_COSINE_MIN:
                sem_scores[idx] = sc

        if not hybrid:
            scored = [
                RagHit(
                    source_type=rows[idx].source_type,
                    source_id=rows[idx].source_id,
                    title=rows[idx].title,
                    content=rows[idx].content,
                    score=round(sc, 4),
                    mode="semantic",
                )
                for idx, sc in sorted(sem_scores.items(), key=lambda kv: kv[1], reverse=True)
            ]
            return scored[:limit]

        # Hybrid RRF fusion: combine Semantic Cosine rank + Okapi BM25 rank
        bm25_map = _bm25_scores(query, rows)
        sem_ranked = [idx for idx, _ in sorted(sem_scores.items(), key=lambda kv: kv[1], reverse=True)]
        bm25_ranked = [idx for idx, _ in sorted(bm25_map.items(), key=lambda kv: kv[1], reverse=True)]
        sem_rank = {idx: r + 1 for r, idx in enumerate(sem_ranked)}
        bm25_rank = {idx: r + 1 for r, idx in enumerate(bm25_ranked)}
        rrf_k = 60.0
        candidates = set(sem_rank) | set(bm25_rank)
        fused: list[tuple[float, int]] = []
        for idx in candidates:
            rrf = (1.0 / (rrf_k + sem_rank[idx]) if idx in sem_rank else 0.0) + (
                1.0 / (rrf_k + bm25_rank[idx]) if idx in bm25_rank else 0.0
            )
            fused.append((rrf, idx))
        fused.sort(key=lambda item: item[0], reverse=True)
        max_rrf = fused[0][0] if fused else 1.0
        out: list[RagHit] = []
        for rrf, idx in fused[:limit]:
            in_sem = idx in sem_rank
            in_bm25 = idx in bm25_rank
            # Keep public `mode` backward-compatible ("semantic" / "keyword") while exposing `ranking`
            mode = "semantic" if in_sem else "keyword"
            ranking = "hybrid-rrf" if (in_sem and in_bm25) else ("semantic" if in_sem else "bm25")
            out.append(
                RagHit(
                    source_type=rows[idx].source_type,
                    source_id=rows[idx].source_id,
                    title=rows[idx].title,
                    content=rows[idx].content,
                    score=round(rrf / max(max_rrf, 1e-9), 4),
                    mode=mode,
                    ranking=ranking,
                )
            )
        return out

    # --- Okapi BM25 lexical path (no embeddings available) -----------------
    bm25_map = _bm25_scores(query, rows)
    if not bm25_map:
        return []
    ranked_bm25 = sorted(bm25_map.items(), key=lambda kv: kv[1], reverse=True)
    max_bm25 = ranked_bm25[0][1] if ranked_bm25 else 1.0
    kw_scored = [
        RagHit(
            source_type=rows[idx].source_type,
            source_id=rows[idx].source_id,
            title=rows[idx].title,
            content=rows[idx].content,
            score=round(sc / max(max_bm25, 1e-9), 4),
            mode="keyword",
            ranking="bm25",
        )
        for idx, sc in ranked_bm25[:limit]
    ]
    return kw_scored


_SOURCE_LABELS = {
    "requirement": "需求",
    "task": "任务",
    "knowledge": "知识",
    "tdd_failure": "失败教训",
    CODEBASE_SOURCE_TYPE: "代码文件",
}


async def build_rag_context(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID | None,
    query: str,
    source_types: list[str] | None = None,
    exclude_source_ids: list[str] | None = None,
    limit: int | None = None,
) -> str:
    """Render retrieved similar history as a prompt context block.

    Returns an empty string when nothing relevant is found, so callers can
    concatenate the value straight onto the knowledge context.
    """
    hits = await search_similar(
        db,
        owner_id=owner_id,
        query=query,
        source_types=source_types,
        exclude_source_ids=exclude_source_ids,
        limit=limit,
    )
    if not hits:
        return ""
    lines = ["[RAG · 历史相似案例检索（相似度排序，仅作参考借鉴，不是本次输入的一部分）]"]
    for hit in hits:
        label = _SOURCE_LABELS.get(hit.source_type, hit.source_type)
        body = hit.content.replace("\n", " ")[:240]
        lines.append(f"- ({label}·{hit.mode}) {hit.title[:120]}：{body}")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# v0.26.0 @codebase retrieval (Cursor parity): index workspace files into the
# same rag_chunks store and retrieve them for chat context injection.
# ---------------------------------------------------------------------------


def _chunk_file_content(content: str) -> list[str]:
    """Split file content into line-boundary chunks (~700 chars each)."""
    lines = (content or "").replace("\r\n", "\n").split("\n")
    chunks: list[str] = []
    current: list[str] = []
    size = 0
    for line in lines:
        line_len = len(line) + 1
        if current and size + line_len > _CODEBASE_CHUNK_CHARS:
            chunks.append("\n".join(current))
            current, size = [], 0
        current.append(line)
        size += line_len
    if current:
        chunks.append("\n".join(current))
    return [chunk for chunk in chunks if chunk.strip()]


def _file_rel_path(file: WorkspaceFile) -> str:
    return f"{file.path}/{file.filename}" if file.path else file.filename


async def index_workspace_files(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID | None,
    files: list[WorkspaceFile],
) -> int:
    """(Re)index workspace files into the RAG store for @codebase retrieval.

    Every file is split into line-boundary chunks; all chunks are embedded in
    a single batched call when a provider is reachable, otherwise rows are
    stored keyword-only. Best-effort: never raises, returns chunk count.
    """
    if not files:
        return 0
    try:
        # Drop stale chunks first (chunk count changes between saves).
        for file in files:
            prefix = f"{file.id}:"
            stale = list(
                (
                    await db.execute(
                        select(RagChunk).where(
                            RagChunk.source_type == CODEBASE_SOURCE_TYPE,
                            RagChunk.owner_id == owner_id,
                            RagChunk.source_id.like(f"{prefix}%"),
                        )
                    )
                ).scalars().all()
            )
            for row in stale:
                await db.delete(row)

        plan: list[tuple[WorkspaceFile, int, str]] = []
        for file in files:
            for idx, chunk in enumerate(_chunk_file_content(file.content or "")):
                plan.append((file, idx, chunk))
        if not plan:
            await db.commit()
            return 0

        vectors = await llm.embed_texts(
            [f"{_file_rel_path(file)}\n{chunk}" for file, _, chunk in plan],
            db=db,
            user_id=owner_id,
        )
        embedding_model = (settings.LLM_EMBEDDING_MODEL or "").strip()[:128] or None

        for pos, (file, idx, chunk) in enumerate(plan):
            embedding_json = None
            if vectors and pos < len(vectors) and vectors[pos]:
                embedding_json = json.dumps([round(v, 6) for v in vectors[pos]])
            db.add(
                RagChunk(
                    owner_id=owner_id,
                    source_type=CODEBASE_SOURCE_TYPE,
                    source_id=f"{file.id}:{idx}",
                    title=f"{_file_rel_path(file)} #{idx + 1}",
                    content=chunk[:MAX_RAG_CHARS],
                    embedding=embedding_json,
                    embedding_model=embedding_model,
                    enabled=True,
                )
            )
        await db.commit()
        return len(plan)
    except Exception:  # pragma: no cover - indexing must never break the pipeline
        logger.warning("Workspace codebase indexing failed", exc_info=True)
        try:
            await db.rollback()
        except Exception:
            pass
        return 0


async def index_workspace_file(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID | None,
    file: WorkspaceFile,
) -> int:
    """Convenience wrapper: index a single workspace file."""
    return await index_workspace_files(db, owner_id=owner_id, files=[file])


async def delete_workspace_file_index(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID | None,
    file_id: uuid.UUID,
) -> None:
    """Drop all indexed chunks of one workspace file (best-effort)."""
    prefix = f"{file_id}:"
    try:
        stale = list(
            (
                await db.execute(
                    select(RagChunk).where(
                        RagChunk.source_type == CODEBASE_SOURCE_TYPE,
                        RagChunk.owner_id == owner_id,
                        RagChunk.source_id.like(f"{prefix}%"),
                    )
                )
            ).scalars().all()
        )
        for row in stale:
            await db.delete(row)
        if stale:
            await db.commit()
    except Exception:  # pragma: no cover
        logger.warning("Workspace codebase index delete failed for %s", file_id, exc_info=True)
        try:
            await db.rollback()
        except Exception:
            pass


async def reindex_workspace_files(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID | None,
    limit: int = MAX_CODEBASE_FILES,
) -> tuple[int, int]:
    """Rebuild the full @codebase index for one owner. Returns (files, chunks)."""
    files = list(
        (
            await db.execute(
                select(WorkspaceFile)
                .where(WorkspaceFile.owner_id == owner_id)
                .order_by(WorkspaceFile.updated_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    chunks = await index_workspace_files(db, owner_id=owner_id, files=files)
    return len(files), chunks


async def search_codebase(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID | None,
    query: str,
    limit: int | None = None,
) -> list[CodebaseHit]:
    """Retrieve the most relevant workspace file chunks for ``query``."""
    hits = await search_similar(
        db,
        owner_id=owner_id,
        query=query,
        source_types=[CODEBASE_SOURCE_TYPE],
        limit=limit,
        hybrid=True,
    )
    results: list[CodebaseHit] = []
    for hit in hits:
        file_id, _, _chunk_no = hit.source_id.rpartition(":")
        rel = hit.title.rpartition(" #")[0] or hit.title
        if "/" in rel:
            path, filename = rel.rsplit("/", 1)
        else:
            path, filename = "", rel
        results.append(
            CodebaseHit(
                file_id=file_id,
                path=path,
                filename=filename,
                snippet=hit.content,
                score=hit.score,
                mode=hit.mode,
            )
        )
    return results


async def build_codebase_context(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID | None,
    query: str,
    limit: int | None = None,
) -> str:
    """Render @codebase retrieval results as a chat prompt context block.

    Returns an empty string when nothing relevant is indexed, so the caller
    can treat the value as optional.
    """
    hits = await search_similar(
        db,
        owner_id=owner_id,
        query=query,
        source_types=[CODEBASE_SOURCE_TYPE],
        limit=limit,
        hybrid=True,
    )
    if not hits:
        return ""
    lines = [
        "[代码库检索 @codebase（工作区文件按相关性排序的片段；回答需引用文件路径，"
        "片段之外的内容不要臆造）]"
    ]
    for hit in hits:
        lines.append(f"--- 文件 {hit.title}（{hit.mode} 相似度 {hit.score}） ---")
        lines.append(hit.content[:_CODEBASE_CONTEXT_SNIPPET_CHARS])
    return "\n\n".join(lines)
