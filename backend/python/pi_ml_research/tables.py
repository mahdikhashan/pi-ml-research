"""Tables saved from the chat: a table in a reply (columns and rows of text) kept with the research so it can be
reopened in the Files page. Stored in `<research>/tables.json`, beside highlights; they are not part of the
ledger, so saving or deleting one is not a step."""
from __future__ import annotations

import json
import threading
import uuid
from datetime import datetime, timezone

from .research import Workspace

MAX_COLUMNS = 50
MAX_ROWS = 2000
MAX_CELL = 5000
_lock = threading.Lock()


def _file(ws: Workspace):
    return ws.dir / "tables.json"


def load(ws: Workspace) -> list[dict]:
    f = _file(ws)
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else []


def _save(ws: Workspace, rows: list[dict]) -> None:
    tmp = _file(ws).with_suffix(".tmp")
    tmp.write_text(json.dumps(rows, indent=1, ensure_ascii=False), encoding="utf-8")
    tmp.replace(_file(ws))


def add(ws: Workspace, title: str, columns: list[str], rows: list[list[str]], author: str = "you") -> dict:
    if not columns or len(columns) > MAX_COLUMNS:
        raise ValueError(f"a table has 1 to {MAX_COLUMNS} columns")
    if len(rows) > MAX_ROWS:
        raise ValueError(f"a table has at most {MAX_ROWS} rows")
    # every row as wide as the header: short rows are padded, long ones cut
    fixed = [[str(c)[:MAX_CELL] for c in (list(r) + [""] * len(columns))[: len(columns)]] for r in rows]
    table = {"id": uuid.uuid4().hex[:10], "title": title.strip()[:120] or "Table", "columns": [str(c)[:MAX_CELL] for c in columns],
             "rows": fixed, "author": author, "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    with _lock:
        _save(ws, [*load(ws), table])
    return table


def rename(ws: Workspace, table_id: str, title: str) -> dict:
    with _lock:
        rows = load(ws)
        for t in rows:
            if t["id"] == table_id:
                t["title"] = title.strip()[:120] or t["title"]
                _save(ws, rows)
                return t
    raise KeyError(f"no table {table_id}")


def remove(ws: Workspace, table_id: str) -> dict:
    with _lock:
        rows = load(ws)
        left = [t for t in rows if t["id"] != table_id]
        if len(left) == len(rows):
            raise KeyError(f"no table {table_id}")
        _save(ws, left)
    return {"removed": table_id}
