"""Questions the guided review asks the researcher (the chat's `quiz` tool).

The tool call itself is the card: the UI draws it from the tool event's input, keyed by the tool call id. The
researcher's answer is posted here under that id, and the agent's tool polls for it, so no tool call ever waits
longer than one request. Answers are kept in memory until they are read; an answer given for a call that nobody
waits for any more is dropped after an hour.
"""
from __future__ import annotations

import threading
import time

_lock = threading.Condition()
_answers: dict[str, dict] = {}
KEEP_S = 3600


def _sweep() -> None:
    cutoff = time.time() - KEEP_S
    for k in [k for k, v in _answers.items() if v["_at"] < cutoff]:
        del _answers[k]


def submit(call_id: str, answer: dict) -> None:
    with _lock:
        _sweep()
        _answers[call_id] = {**answer, "_at": time.time()}
        _lock.notify_all()


def wait(call_id: str, seconds: float) -> dict | None:
    """The answer for `call_id`, waiting up to `seconds` for it; None if there is none yet. Reading removes it."""
    deadline = time.time() + max(0.0, seconds)
    with _lock:
        while call_id not in _answers:
            left = deadline - time.time()
            if left <= 0:
                return None
            _lock.wait(left)
        a = _answers.pop(call_id)
    a.pop("_at", None)
    return a
