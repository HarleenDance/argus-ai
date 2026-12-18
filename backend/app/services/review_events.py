"""In-memory SSE pub/sub event bus with replay buffer and DB fallback."""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

from app.db.base import utcnow
from app.models.review import Review
from app.schemas.review import ReviewStatusType, ReviewStreamEvent

_PROGRESS_BY_STATUS: dict[str, int] = {
    "pending": 5,
    "parsing": 20,
    "llm_review": 50,
    "persisting": 80,
    "completed": 100,
    "failed": 100,
}


class ReviewEventBus:
    """Single-worker asyncio SSE event bus with atomic snapshot-and-subscribe."""

    def __init__(self, max_tracked_reviews: int = 500) -> None:
        self._max_tracked_reviews = max_tracked_reviews
        self._history: dict[UUID, list[ReviewStreamEvent]] = {}
        self._subscribers: dict[UUID, set[asyncio.Queue[ReviewStreamEvent]]] = {}
        self._terminal: set[UUID] = set()
        self._terminal_order: deque[UUID] = deque()

    def _evict_if_needed(self) -> None:
        remaining_checks = len(self._terminal_order)
        while (
            len(self._history) > self._max_tracked_reviews
            and self._terminal_order
            and remaining_checks > 0
        ):
            remaining_checks -= 1
            oldest = self._terminal_order.popleft()
            if self._subscribers.get(oldest):
                self._terminal_order.append(oldest)
                continue
            self._history.pop(oldest, None)
            self._terminal.discard(oldest)

    def publish_event(
        self,
        *,
        review_id: UUID,
        status: ReviewStatusType,
        step: str,
        step_status: str,
        progress: int,
        message: str,
        meta: dict[str, Any] | None = None,
        error: str | None = None,
    ) -> ReviewStreamEvent:
        """Synchronously record an event into replay buffer and fan out to live subscribers."""
        event = ReviewStreamEvent(
            review_id=review_id,
            status=status,
            step=step,
            step_status=step_status,
            progress=progress,
            message=message,
            meta=meta or {},
            error=error,
            timestamp=utcnow(),
        )
        history = self._history.setdefault(review_id, [])
        history.append(event)

        if status in ("completed", "failed") and review_id not in self._terminal:
            self._terminal.add(review_id)
            self._terminal_order.append(review_id)
            self._evict_if_needed()

        for queue in list(self._subscribers.get(review_id, ())):
            queue.put_nowait(event)

        return event

    def subscribe(
        self,
        review_id: UUID,
    ) -> tuple[list[ReviewStreamEvent], bool, asyncio.Queue[ReviewStreamEvent] | None]:
        """Atomically snapshot buffered events and subscribe to future events if non-terminal."""
        replay = list(self._history.get(review_id, ()))
        is_terminal = review_id in self._terminal
        if is_terminal and replay:
            return replay, True, None

        queue: asyncio.Queue[ReviewStreamEvent] = asyncio.Queue()
        self._subscribers.setdefault(review_id, set()).add(queue)
        return replay, is_terminal, queue

    def unsubscribe(self, review_id: UUID, queue: asyncio.Queue[ReviewStreamEvent]) -> None:
        """Remove a subscriber queue cleanly."""
        subs = self._subscribers.get(review_id)
        if subs is None:
            return
        subs.discard(queue)
        if not subs:
            self._subscribers.pop(review_id, None)
            self._evict_if_needed()

    def clear_review(self, review_id: UUID) -> None:
        """Clear in-memory buffer for a review (primarily for testing DB fallback)."""
        self._history.pop(review_id, None)
        self._terminal.discard(review_id)

    @staticmethod
    def format_sse(event: ReviewStreamEvent) -> str:
        """Serialize a ReviewStreamEvent into an SSE frame."""
        if event.status == "completed":
            event_name = "completed"
        elif event.status == "failed":
            event_name = "failed"
        else:
            event_name = "stage"
        return f"event: {event_name}\ndata: {event.model_dump_json()}\n\n"

    async def stream_events(
        self,
        review: Review,
        *,
        issues_count: int = 0,
        heartbeat_seconds: float = 15.0,
    ) -> AsyncIterator[str]:
        """Yield SSE frames from replay buffer / DB fallback and live updates."""
        replay, is_terminal, queue = self.subscribe(review.id)
        try:
            if not replay:
                if review.status == "completed":
                    synthesized = ReviewStreamEvent(
                        review_id=review.id,
                        status="completed",
                        step="completed",
                        step_status="completed",
                        progress=100,
                        message=review.summary or "Review completed",
                        meta={
                            "verdict": review.verdict,
                            "score": review.score,
                            "issues_count": issues_count,
                            "total_tokens": review.total_tokens,
                            "estimated_cost_usd": float(review.estimated_cost_usd),
                            "duration_ms": review.duration_ms,
                            "diff_truncated": review.diff_truncated,
                            "ignored_files": list(review.ignored_files or []),
                            "preprocessing_notes": list(review.preprocessing_notes or []),
                            "model_used": review.model_used,
                            "is_fallback": review.is_fallback,
                            "github_comment_posted": review.github_comment_posted,
                        },
                        error=None,
                        timestamp=review.completed_at or utcnow(),
                    )
                    yield self.format_sse(synthesized)
                    return

                if review.status == "failed":
                    synthesized = ReviewStreamEvent(
                        review_id=review.id,
                        status="failed",
                        step="failed",
                        step_status="failed",
                        progress=100,
                        message="Review execution failed",
                        meta={},
                        error=review.error_message or "Review execution failed",
                        timestamp=review.completed_at or utcnow(),
                    )
                    yield self.format_sse(synthesized)
                    return

                current_status: ReviewStatusType = review.status  # type: ignore[assignment]
                initial = ReviewStreamEvent(
                    review_id=review.id,
                    status=current_status,
                    step=current_status,
                    step_status="running",
                    progress=_PROGRESS_BY_STATUS.get(current_status, 5),
                    message=f"Review status: {current_status}",
                    meta={},
                    error=None,
                    timestamp=utcnow(),
                )
                yield self.format_sse(initial)
            else:
                last_status: str | None = None
                for event in replay:
                    yield self.format_sse(event)
                    last_status = event.status
                if is_terminal or last_status in ("completed", "failed"):
                    return

            if queue is None:
                return

            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=heartbeat_seconds)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    continue
                yield self.format_sse(event)
                if event.status in ("completed", "failed"):
                    break
        finally:
            if queue is not None:
                self.unsubscribe(review.id, queue)


review_event_bus = ReviewEventBus()
