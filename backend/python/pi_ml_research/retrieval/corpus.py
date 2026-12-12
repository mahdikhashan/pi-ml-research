"""Load, normalize and deduplicate the paper records, and keep them as Parquet.

Input: JSON lines with at least `title` and `abstract`; `id`, `authors` (a string or a list), `venue`, `year`
are used when present (the OpenPapers crawl has all six). Original fields other than the normalised ones are
dropped from the processed file; the raw file is never modified. Unknown values stay null.
"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path

import polars as pl

from .config import SOURCE_NAME, processed_path

MIN_ABSTRACT = 40  # shorter "abstracts" are fragments; the record is dropped and counted


@dataclass
class BuildReport:
    read: int = 0
    dropped_incomplete: int = 0
    duplicate_ids: int = 0
    duplicate_content: int = 0
    kept: int = 0
    out: str = ""

    def as_dict(self) -> dict:
        return self.__dict__.copy()


def _ws(s: str | None) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def title_key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (title or "").lower()).strip()


def content_hash(title: str, abstract: str) -> str:
    return hashlib.sha1(f"{title}\n{abstract}".encode()).hexdigest()[:16]


def _split_authors(v) -> list[str]:
    if isinstance(v, list):
        return [_ws(str(a)) for a in v if _ws(str(a))]
    return [a for a in (_ws(x) for x in str(v or "").split(",")) if a]


def build(source: Path, out: Path | None = None, source_name: str = SOURCE_NAME) -> BuildReport:
    """Normalise `source` (JSONL) into `out` (default: <data>/retrieval/processed/papers.parquet)."""
    out = out or processed_path()
    rep = BuildReport(out=str(out))
    raw = pl.read_ndjson(source, infer_schema_length=5000, ignore_errors=True)
    rep.read = raw.height
    for col in ("id", "title", "abstract", "authors", "venue", "year"):
        if col not in raw.columns:
            raw = raw.with_columns(pl.lit(None).alias(col))
    rows, seen_ids, seen_content = [], set(), {}
    for r in raw.select("id", "title", "abstract", "authors", "venue", "year").iter_rows(named=True):
        title, abstract = _ws(r["title"]), _ws(r["abstract"])
        if not title or len(abstract) < MIN_ABSTRACT:
            rep.dropped_incomplete += 1
            continue
        pid = str(r["id"]).strip() if r["id"] else f"h:{content_hash(title, abstract)}"
        if pid in seen_ids:
            rep.duplicate_ids += 1
            continue
        key = (title_key(title), title_key(abstract)[:200])  # same paper listed twice under different ids
        if key in seen_content:
            rep.duplicate_content += 1
            continue
        seen_ids.add(pid)
        seen_content[key] = pid
        try:
            year = int(r["year"]) if r["year"] is not None else None
        except (TypeError, ValueError):
            year = None
        rows.append({
            "paper_id": pid, "title": title, "abstract": abstract, "authors": _split_authors(r["authors"]),
            "venue": (str(r["venue"]).strip().lower() if r["venue"] else None), "year": year,
            "source": source_name, "content_hash": content_hash(title, abstract),
        })
    df = pl.DataFrame(rows, schema={
        "paper_id": pl.String, "title": pl.String, "abstract": pl.String, "authors": pl.List(pl.String),
        "venue": pl.String, "year": pl.Int32, "source": pl.String, "content_hash": pl.String,
    })
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".tmp")
    df.write_parquet(tmp)
    tmp.replace(out)
    rep.kept = df.height
    return rep


def load(path: Path | None = None) -> pl.DataFrame:
    p = path or processed_path()
    if not p.exists():
        raise FileNotFoundError(f"no processed corpus at {p}; run `pi-ml-research corpus build <papers.jsonl>`")
    return pl.read_parquet(p)
