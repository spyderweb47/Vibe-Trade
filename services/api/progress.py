"""
Request-progress store.

Long-running skills (predict_analysis takes 60-120s) look frozen to the
user because /chat is synchronous — one request goes in, one response
comes back much later. The frontend trace message just sits on "running"
with no indication of what's actually happening.

This module lets any skill processor publish stage updates keyed by a
request_id. The frontend generates the id before POSTing to /chat and
polls /chat/progress/{id} every second or so while the main request is
in flight, updating the trace UI with current stage + detail.

No external dependencies — in-memory dict, auto-expires entries after
10 minutes. Fine for single-process backend; if this ever needs to
scale horizontally, move to Redis.

Lifecycle:
    # Chat handler
    req_id = request.request_id
    progress.start(req_id, "predict_analysis")
    ...
    # Deep inside the orchestrator
    progress.update(req_id, stage="stage2", detail="Generating 12 personas...",
                    pct=0.35, eta_seconds=45)
    ...
    progress.finish(req_id)
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Dict, List, Optional


@dataclass
class ProgressEvent:
    """One stage update."""
    timestamp: float           # unix seconds
    stage: str                 # short slug, e.g. "stage2", "stage3.5"
    detail: str                # human-readable progress text
    pct: Optional[float] = None          # 0.0 - 1.0 if the skill can estimate
    eta_seconds: Optional[int] = None    # rough time-remaining guess


@dataclass
class ProgressState:
    """Everything we know about one in-flight request."""
    request_id: str
    skill: str                           # which skill this request is running
    started_at: float                    # unix seconds — used for auto-expiry
    current_stage: str = ""              # most recent stage slug
    current_detail: str = ""             # most recent detail text
    pct: Optional[float] = None
    eta_seconds: Optional[int] = None
    finished: bool = False
    events: List[ProgressEvent] = field(default_factory=list)
    # Total stages expected for this skill. Used by the frontend to draw
    # a progress bar / step count ("stage 3 of 7"). Optional — falls
    # back to deriving from event count when unset.
    total_stages: Optional[int] = None


# ─── Module state ───────────────────────────────────────────────────────────

_STATE: Dict[str, ProgressState] = {}
_LOCK = threading.RLock()
_TTL_S: float = 600.0           # 10 minutes


def _gc_locked() -> None:
    """Remove entries older than _TTL_S. Caller must hold _LOCK."""
    now = time.time()
    expired = [rid for rid, s in _STATE.items() if now - s.started_at > _TTL_S]
    for rid in expired:
        _STATE.pop(rid, None)


# ─── Public API ─────────────────────────────────────────────────────────────


def start(request_id: str, skill: str, total_stages: Optional[int] = None) -> None:
    """Register a new in-flight request. Called at the top of the
    skill's dispatch path."""
    if not request_id:
        return
    with _LOCK:
        _gc_locked()
        _STATE[request_id] = ProgressState(
            request_id=request_id,
            skill=skill,
            started_at=time.time(),
            total_stages=total_stages,
        )


def update(
    request_id: str,
    stage: str,
    detail: str,
    pct: Optional[float] = None,
    eta_seconds: Optional[int] = None,
) -> None:
    """Publish a stage update. Safe to call even if start() wasn't —
    silently no-ops so a skill that doesn't know about the progress
    system (or a unit test with no request_id) doesn't crash."""
    if not request_id:
        return
    with _LOCK:
        state = _STATE.get(request_id)
        if state is None:
            # No start() was called — create a bare state so we don't
            # lose updates that happen to fire first.
            state = ProgressState(
                request_id=request_id,
                skill="<unknown>",
                started_at=time.time(),
            )
            _STATE[request_id] = state
        event = ProgressEvent(
            timestamp=time.time(),
            stage=stage,
            detail=detail,
            pct=pct,
            eta_seconds=eta_seconds,
        )
        state.events.append(event)
        # Cap event list at 200 so a runaway skill doesn't eat memory
        if len(state.events) > 200:
            state.events = state.events[-200:]
        state.current_stage = stage
        state.current_detail = detail
        if pct is not None:
            state.pct = pct
        if eta_seconds is not None:
            state.eta_seconds = eta_seconds


def finish(request_id: str) -> None:
    """Mark a request as complete. Entry stays in the store briefly so
    one final frontend poll still gets the closing state, then GC
    removes it via the TTL path."""
    if not request_id:
        return
    with _LOCK:
        state = _STATE.get(request_id)
        if state is not None:
            state.finished = True
            state.pct = 1.0


def get(request_id: str) -> Optional[ProgressState]:
    """Lookup current progress. Returns None if the request is unknown
    or expired."""
    if not request_id:
        return None
    with _LOCK:
        _gc_locked()
        return _STATE.get(request_id)


def cancel(request_id: str) -> None:
    """Remove an entry early — used when the user cancels or the request
    errors out."""
    if not request_id:
        return
    with _LOCK:
        _STATE.pop(request_id, None)
