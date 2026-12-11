"""The jobs list on disk (SQLite, ``jobs.sqlite`` in the data folder), so it is still there after the app is
closed and reopened. ``Jobs`` saves a job on every change and loads the recent ones at start.

One row per job: its id, research and start time as columns for pruning and filtering, and the whole job as
JSON, so a new job field needs no migration.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time

from .paths import data_dir

KEEP = 500  # the newest jobs kept; older ones are dropped at start

_lock = threading.Lock()
_conn: sqlite3.Connection | None = None
_path: str | None = None


def _db() -> sqlite3.Connection:
    global _conn, _path
    path = str(data_dir() / "jobs.sqlite")
    if _conn is None or _path != path:  # the data folder can differ between tests and runs
        _conn = sqlite3.connect(path, check_same_thread=False)
        _conn.execute("PRAGMA journal_mode=WAL")
        _conn.execute("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, research TEXT, started REAL, data TEXT NOT NULL)")
        _conn.execute("CREATE INDEX IF NOT EXISTS jobs_started ON jobs (started)")
        _path = path
    return _conn


def save(job: dict) -> None:
    """Insert or update one job. Never raises: a full disk must not stop the job itself."""
    try:
        with _lock:
            db = _db()
            db.execute("INSERT OR REPLACE INTO jobs (id, research, started, data) VALUES (?, ?, ?, ?)",
                       (job["id"], job.get("research"), job.get("started") or 0, json.dumps(job, default=str)))
            db.commit()
    except (sqlite3.Error, OSError):
        pass


def load() -> list[dict]:
    """The recent jobs, oldest first. Jobs still queued or running were cut off when the app closed:
    they come back as failed with a retry-able message."""
    try:
        with _lock:
            db = _db()
            db.execute("DELETE FROM jobs WHERE id NOT IN (SELECT id FROM jobs ORDER BY started DESC LIMIT ?)", (KEEP,))
            db.commit()
            rows = db.execute("SELECT data FROM jobs ORDER BY started").fetchall()
    except (sqlite3.Error, OSError):
        return []
    out = []
    for (data,) in rows:
        try:
            job = json.loads(data)
        except ValueError:
            continue
        if job.get("status") in ("queued", "running"):
            job.update(status="error", step=None, finished=job.get("finished") or time.time(),
                       error="Interrupted: the app was closed while this job was running. Retry to run it again.")
            job["detail"] = None
            save(job)
        out.append(job)
    return out


def delete_research(slug: str) -> None:
    try:
        with _lock:
            db = _db()
            db.execute("DELETE FROM jobs WHERE research = ?", (slug,))
            db.commit()
    except (sqlite3.Error, OSError):
        pass
