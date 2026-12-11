"""A small on-disk cache of parsed venue years, so a multi-MB listing is downloaded once a week, not per call."""
from __future__ import annotations

import json
import os
import re
import sys
import time
from pathlib import Path
from typing import Any

TTL_S = 7 * 24 * 3600


def cache_dir() -> Path:
    if os.environ.get("OPENPAPERS_CACHE"):
        base = Path(os.environ["OPENPAPERS_CACHE"])
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Caches" / "openpapers-mcp"
    else:
        base = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "openpapers-mcp"
    base.mkdir(parents=True, exist_ok=True)
    return base


def _path(key: str) -> Path:
    return cache_dir() / (re.sub(r"[^A-Za-z0-9._-]", "_", key) + ".json")


def load(key: str, ttl: int = TTL_S) -> Any | None:
    p = _path(key)
    try:
        if time.time() - p.stat().st_mtime > ttl:
            return None
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return None


def save(key: str, data: Any) -> None:
    try:
        p = _path(key)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(data))
        tmp.replace(p)
    except OSError:
        pass
