"""Changes to a research's index since its snapshot was written, in SQLite: saving after one paper then costs
that paper, not the whole index."""
from __future__ import annotations

import sqlite3
from contextlib import closing
from pathlib import Path


def _open(folder: Path) -> sqlite3.Connection:
    db = sqlite3.connect(folder / "journal.sqlite", timeout=30)
    db.execute("CREATE TABLE IF NOT EXISTS journal (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL, data BLOB NOT NULL)")
    return db


def append(folder: Path, entries: list[tuple[str, str, bytes]]) -> None:
    """All of them or none."""
    if entries:
        with closing(_open(folder)) as db, db:
            db.executemany("INSERT INTO journal (kind, key, data) VALUES (?, ?, ?)", entries)


def read(folder: Path) -> list[tuple[str, str, bytes]]:
    if not (folder / "journal.sqlite").exists():
        return []
    with closing(_open(folder)) as db:
        return db.execute("SELECT kind, key, data FROM journal ORDER BY seq").fetchall()


def length(folder: Path) -> int:
    if not (folder / "journal.sqlite").exists():
        return 0
    with closing(_open(folder)) as db:
        return db.execute("SELECT count(*) FROM journal").fetchone()[0]


def clear(folder: Path) -> None:
    if (folder / "journal.sqlite").exists():
        with closing(_open(folder)) as db, db:
            db.execute("DELETE FROM journal")
