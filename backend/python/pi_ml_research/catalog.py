"""An SQLite catalog of the library's records: who cites whom, and full-text search over titles, authors and
abstracts. The JSON records stay the source of truth: the catalog is built from them, follows every write, and
can be deleted at any time."""
from __future__ import annotations

import os
import re
import sqlite3
import threading
from pathlib import Path

VERSION = 1  # bump when the tables change: the catalog is then built again

_SCHEMA = """
CREATE TABLE papers (file TEXT PRIMARY KEY, id TEXT NOT NULL, mtime INTEGER NOT NULL, rid INTEGER NOT NULL);
CREATE INDEX papers_id ON papers(id);
CREATE TABLE refs (id TEXT NOT NULL, cited TEXT NOT NULL);
CREATE INDEX refs_cited ON refs(cited);
CREATE INDEX refs_id ON refs(id);
CREATE VIRTUAL TABLE text USING fts5(title, authors, body, id UNINDEXED, tokenize='unicode61 remove_diacritics 2');
"""


class Catalog:
    def __init__(self, library: Path, read):
        """`read(path, mtime_ns, size)` parses a record."""
        self.folder = library / "papers"
        self.read = read
        self.lock = threading.RLock()
        self.dir_mtime = 0
        self.db = self._open(library / "catalog.sqlite")

    def _open(self, path: Path) -> sqlite3.Connection:
        db = sqlite3.connect(path, check_same_thread=False, timeout=30)
        if db.execute("PRAGMA user_version").fetchone()[0] != VERSION:
            db.close()
            path.unlink(missing_ok=True)
            db = sqlite3.connect(path, check_same_thread=False, timeout=30)
            db.executescript(_SCHEMA + f"PRAGMA user_version = {VERSION};")
        db.execute("PRAGMA journal_mode = WAL")
        db.execute("PRAGMA synchronous = NORMAL")  # it can be rebuilt, so speed over durability
        return db

    def _drop(self, name: str) -> None:
        for rid, pid in self.db.execute("SELECT rid, id FROM papers WHERE file = ?", (name,)).fetchall():
            self.db.execute("DELETE FROM text WHERE rowid = ?", (rid,))
            self.db.execute("DELETE FROM refs WHERE id = ?", (pid,))
        self.db.execute("DELETE FROM papers WHERE file = ?", (name,))

    def _put(self, name: str, mtime: int, paper) -> None:
        self._drop(name)
        rid = self.db.execute("INSERT INTO text (title, authors, body, id) VALUES (?, ?, ?, ?)", (
            paper.title, " ".join(paper.authors), " ".join(filter(None, [paper.abstract or paper.summary, " ".join(paper.keywords)])),
            paper.id)).lastrowid
        self.db.execute("INSERT INTO papers (file, id, mtime, rid) VALUES (?, ?, ?, ?)", (name, paper.id, mtime, rid))
        self.db.executemany("INSERT INTO refs (id, cited) VALUES (?, ?)",
                            [(paper.id, c) for c in {r.ref_id for r in paper.references if r.ref_id}])

    def refresh(self) -> None:
        """Take in records added, changed or removed since last time (another process may write them)."""
        with self.lock:
            mtime = os.stat(self.folder).st_mtime_ns
            if mtime == self.dir_mtime:
                return
            known = dict(self.db.execute("SELECT file, mtime FROM papers"))
            found = set()
            with self.db, os.scandir(self.folder) as entries:
                for e in entries:
                    if not e.name.endswith(".json"):
                        continue
                    found.add(e.name)
                    st = e.stat()
                    if known.get(e.name) != st.st_mtime_ns:
                        try:
                            self._put(e.name, st.st_mtime_ns, self.read(e.path, st.st_mtime_ns, st.st_size))
                        except Exception:  # noqa: BLE001 - an unreadable record is left out
                            continue
                for name in known.keys() - found:
                    self._drop(name)
            self.dir_mtime = mtime

    def written(self, path: Path, paper) -> None:
        with self.lock, self.db:
            self._put(path.name, os.stat(path).st_mtime_ns, paper)

    def removed(self, path: Path) -> None:
        with self.lock, self.db:
            self._drop(path.name)

    def citing(self, pid: str) -> set[str]:
        self.refresh()
        with self.lock:
            return {r[0] for r in self.db.execute("SELECT id FROM refs WHERE cited = ?", (pid,))}

    def search(self, query: str) -> list[str]:
        """Ids of the records matching every word of `query` (the last one as a prefix), best first."""
        words = re.findall(r"\w+", query)
        if not words:
            return []
        match = " ".join(f'"{w}"' for w in words) + "*"
        self.refresh()
        with self.lock:
            rows = self.db.execute("SELECT id FROM text WHERE text MATCH ? ORDER BY bm25(text, 8.0, 4.0, 1.0)", (match,))
            return [r[0] for r in rows]
