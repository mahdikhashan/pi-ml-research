"""A research's citation list: the works you intend to cite, kept in `<research>/citations.json`, and built as
BibTeX, APA or a Markdown list. Entries are filled from what the app knows about a paper (its library record or
the literature corpus) or from what the caller states. Nothing is guessed: an unknown field is left out."""
from __future__ import annotations

import json
import re
import threading
import unicodedata
from datetime import datetime, timezone

from . import library
from .research import Workspace

FORMATS = ("bibtex", "apa", "markdown")
FIELDS = ("title", "authors", "year", "venue", "arxiv", "doi", "url", "note", "paper_id")
_CONFERENCES = ("neurips", "nips", "icml", "iclr", "cvpr", "iccv", "eccv", "aaai", "ijcai", "acl", "emnlp", "naacl", "eacl",
                "coling", "colt", "uai", "aistats", "kdd", "sigir", "corl", "colm", "aamas", "ecai", "conference", "proceedings", "workshop")
_STOP = {"a", "an", "the", "on", "of", "for", "to", "in", "and", "with", "towards", "toward", "is", "are"}
_lock = threading.Lock()


def _file(ws: Workspace):
    return ws.dir / "citations.json"


def load(ws: Workspace) -> list[dict]:
    f = _file(ws)
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else []


def _save(ws: Workspace, rows: list[dict]) -> None:
    f = _file(ws)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(rows, indent=1, ensure_ascii=False), encoding="utf-8")
    tmp.replace(f)


def _title_key(t: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", t.lower()).strip()


def _ascii(s: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", s) if c.isascii() and c.isalnum()).lower()


def _split_name(name: str) -> tuple[str, str]:
    """(surname, given names) from "Given Surname" or "Surname, Given"."""
    name = name.strip()
    if "," in name:
        last, _, first = name.partition(",")
        return last.strip(), first.strip()
    parts = name.split()
    return (parts[-1], " ".join(parts[:-1])) if parts else ("", "")


def _make_key(entry: dict, taken: set[str]) -> str:
    author = _ascii(_split_name(entry["authors"][0])[0]) if entry.get("authors") else ""
    word = next((_ascii(w) for w in entry["title"].split() if _ascii(w) and _ascii(w) not in _STOP), "work")
    base = f"{author}{entry.get('year') or ''}{word}" or "work"
    key, n = base, 0
    while key in taken:
        n += 1
        key = f"{base}{chr(ord('a') + n - 1) if n <= 26 else n}"
    return key


def _from_corpus(paper_id: str) -> dict | None:
    """A literature-corpus record, read from the processed Parquet (no need to open the vector store)."""
    try:
        import polars as pl

        from .retrieval.config import processed_path

        if not processed_path().exists():
            return None
        rows = pl.scan_parquet(processed_path()).filter(pl.col("paper_id") == paper_id).collect().to_dicts()
    except Exception:  # noqa: BLE001 - no corpus, or unreadable: the caller can state the fields
        return None
    if not rows:
        return None
    r = rows[0]
    return {"title": r["title"], "authors": r.get("authors") or [], "year": r.get("year"), "venue": (r.get("venue") or "").upper() or None}


def lookup(paper_id: str) -> dict | None:
    """What the app knows about a paper, as citation fields."""
    p = library.get_paper(paper_id)
    if p is None:
        return _from_corpus(paper_id)
    out = {"title": p.title, "authors": p.authors, "year": p.year, "venue": p.venue}
    if paper_id.startswith("arxiv:"):
        out["arxiv"] = paper_id.removeprefix("arxiv:")
    if p.urls:
        out["url"] = p.urls.get("arxiv") or p.urls.get("openreview") or next(iter(p.urls.values()))
    return out


def lookup_many(ids: list[str]) -> dict[str, dict]:
    """title, year and arXiv id of each known paper (library first, then one pass over the literature corpus)."""
    out: dict[str, dict] = {}
    rest: list[str] = []
    for pid in dict.fromkeys(ids):
        p = library.get_paper(pid)
        if p:
            out[pid] = {"id": pid, "title": p.title, "year": p.year}
        else:
            rest.append(pid)
    if rest:
        try:
            import polars as pl

            from .retrieval.config import processed_path

            if processed_path().exists():
                for r in pl.scan_parquet(processed_path()).filter(pl.col("paper_id").is_in(rest)).select("paper_id", "title", "year").collect().to_dicts():
                    out[r["paper_id"]] = {"id": r["paper_id"], "title": r["title"], "year": r["year"]}
        except Exception:  # noqa: BLE001 - an unreadable corpus only means those ids stay unknown
            pass
    return out


def add(ws: Workspace, data: dict, added_by: str = "you") -> tuple[dict, bool]:
    """Add a work; returns (entry, added). The same work (arXiv id, DOI or title) is not listed twice."""
    given = {k: v for k, v in data.items() if k in FIELDS and v not in (None, "", [])}
    if given.get("paper_id", "").startswith("arxiv:"):
        given.setdefault("arxiv", given["paper_id"].removeprefix("arxiv:"))
    known = lookup(given["paper_id"]) if given.get("paper_id") else None
    entry = {k: v for k, v in (known or {}).items() if v not in (None, "", [])} | given  # what the caller states wins
    if not entry.get("title"):
        raise ValueError("no title: give the paper_id of a paper in the research or the corpus, or its title (with authors and year)")
    if isinstance(entry.get("authors"), str):
        entry["authors"] = [a.strip() for a in re.split(r";| and |,(?![^,]*$)", entry["authors"]) if a.strip()]
    with _lock:
        rows = load(ws)
        for r in rows:
            if (entry.get("arxiv") and r.get("arxiv") == entry["arxiv"]) or (entry.get("doi") and r.get("doi") == entry["doi"]) \
                    or _title_key(r["title"]) == _title_key(entry["title"]):
                return r, False
        entry["key"] = _make_key(entry, {r["key"] for r in rows})
        entry["added_by"] = added_by
        entry["added_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        rows.append(entry)
        _save(ws, rows)
    return entry, True


def remove(ws: Workspace, ref: str) -> dict:
    """Remove by citation key or paper id."""
    with _lock:
        rows = load(ws)
        hit = next((r for r in rows if r["key"] == ref or r.get("paper_id") == ref), None)
        if hit is None:
            raise KeyError(f"no citation {ref!r}; keys: {', '.join(r['key'] for r in rows) or '(the list is empty)'}")
        rows.remove(hit)
        _save(ws, rows)
    return hit


def _tex(s: str) -> str:
    return re.sub(r"(?<!\\)([&%#_])", r"\\\1", s)


def _bibtex(e: dict) -> str:
    venue = e.get("venue")
    conf = bool(venue) and any(c in venue.lower() for c in _CONFERENCES)
    kind = "inproceedings" if conf else "article" if venue else "misc"
    fields = [("title", "{" + _tex(e["title"]) + "}"),
              ("author", " and ".join(f"{last}, {first}" if first else last for last, first in map(_split_name, e.get("authors") or [])) or None),
              ("booktitle" if conf else "journal", _tex(venue) if venue else None),
              ("year", e.get("year")), ("eprint", e.get("arxiv")), ("archivePrefix", "arXiv" if e.get("arxiv") else None),
              ("doi", e.get("doi")), ("url", e.get("url"))]
    body = ",\n".join(f"  {k} = {{{v}}}" for k, v in fields if v)
    return f"@{kind}{{{e['key']},\n{body}\n}}"


def _link(e: dict) -> str | None:
    if e.get("doi"):
        return f"https://doi.org/{e['doi']}"
    return f"https://arxiv.org/abs/{e['arxiv']}" if e.get("arxiv") else e.get("url")


def _apa(e: dict) -> str:
    names = [f"{last}, {' '.join(g[0] + '.' for g in first.split())}".rstrip(", ") for last, first in map(_split_name, e.get("authors") or [])]
    who = (", ".join(names[:-1]) + ", & " + names[-1]) if len(names) > 1 else (names[0] if names else "")
    year = f"({e.get('year') or 'n.d.'})."
    parts = [who, year, e["title"].rstrip(".") + "."] if who else [e["title"].rstrip(".") + ".", year]
    if e.get("venue"):
        parts.append(e["venue"] + ".")
    if _link(e):
        parts.append(_link(e))
    return " ".join(parts)


def _markdown(e: dict) -> str:
    who = ", ".join(e.get("authors") or [])
    title = f"[{e['title']}]({_link(e)})" if _link(e) else e["title"]
    tail = " · ".join(str(x) for x in (e.get("venue"), e.get("year")) if x)
    return "- " + " — ".join(x for x in (title, who, tail) if x)


def build(ws: Workspace, fmt: str = "bibtex", keys: list[str] | None = None) -> str:
    if fmt not in FORMATS:
        raise ValueError(f"format must be one of {', '.join(FORMATS)}")
    rows = load(ws)
    if keys:
        missing = set(keys) - {r["key"] for r in rows}
        if missing:
            raise KeyError(f"no citation {', '.join(sorted(missing))}")
        rows = [r for r in rows if r["key"] in keys]
    if fmt == "bibtex":
        return "\n\n".join(_bibtex(r) for r in rows)
    if fmt == "apa":
        return "\n\n".join(sorted((_apa(r) for r in rows), key=str.lower))
    return "\n".join(_markdown(r) for r in rows)
