"""Local OpenPapers output: `<root>/metadata/<venue>/<venue>_<year>.json`, where root is OPENPAPERS_DATA or
SCRAPER_DATA_ROOT (OpenPapers' own setting). It works for every venue, and is the only source for AAAI and ECAI."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

from ..http import SourceError
from .common import paper


def root() -> Path | None:
    p = os.environ.get("OPENPAPERS_DATA") or os.environ.get("SCRAPER_DATA_ROOT")
    return Path(p).expanduser() if p else None


def _file(venue, year: int) -> Path | None:
    base = root()
    if base is None:
        return None
    for rel in (f"metadata/{venue.key}/{venue.key}_{year}.json", f"{venue.key}/{venue.key}_{year}.json", f"{venue.key}_{year}.json"):
        if (base / rel).is_file():
            return base / rel
    return None


def years(venue) -> list[int]:
    base = root()
    if base is None:
        return []
    out = []
    for d in (base / "metadata" / venue.key, base / venue.key, base):
        if d.is_dir():
            out += [int(m.group(1)) for f in d.glob(f"{venue.key}_*.json") if (m := re.fullmatch(rf"{venue.key}_(\d{{4}})\.json", f.name))]
    return sorted(set(out))


def has(venue, year: int) -> bool:
    return _file(venue, year) is not None


def load(venue, year: int) -> list[dict]:
    f = _file(venue, year)
    if f is None:
        raise SourceError(f"No local OpenPapers data for {venue.name} {year}.")
    try:
        records = json.loads(f.read_text())
    except (OSError, ValueError) as e:
        raise SourceError(f"Could not read {f}: {e}") from None
    out = []
    for r in records if isinstance(records, list) else []:
        extra = r.get("bibtex_extra") or {}
        doi = extra.get("doi") or (re.search(r"doi\s*=\s*[{\"]([^}\"]+)", r.get("bibtex") or "") or [None, None])[1]
        native = str(r.get("id") or r.get("source_id") or r.get("url") or r.get("title"))
        out.append(paper(venue, int(r.get("year") or year), native.replace(":", "_"), r.get("title") or "", r.get("authors") or [],
                         abstract=r.get("abstract"), doi=doi, url=r.get("url"), pdf_url=r.get("pdf_url")))
    return [p for p in out if p["title"]]
