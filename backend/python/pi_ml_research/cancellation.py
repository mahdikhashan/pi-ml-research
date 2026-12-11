"""The cancel switch of the job a thread is working for, so a long model call can be interrupted.

``jobs.Jobs`` sets it around each job; code that fans out to worker threads (``pipeline.analyze._pmap``)
copies the context so the workers see the same switch.
"""
from __future__ import annotations

import threading
from contextvars import ContextVar

current: ContextVar[threading.Event | None] = ContextVar("pmr_job_cancel", default=None)
