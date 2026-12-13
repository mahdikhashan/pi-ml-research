"""The global paper library: every extracted paper once, shared by all researches.
Corpus papers (NeurIPS 2026) are read from the downloaded corpus instead."""
from __future__ import annotations

import json
import os
import threading
from functools import lru_cache

import numpy as np

from .catalog import Catalog
from .paths import library_dir, safe_name
from .schema import Paper
from .sources import neurips_corpus

PAPER_FIELDS = {  # vector field -> text builder
    "paper": lambda p: f"{p.title}. {p.summary or p.abstract or ''}",
    "problem": lambda p: p.problem_statement or p.summary or p.title,
    "method_text": lambda p: p.methodology or p.summary or p.title,
}


def paper_path(pid: str):
    return library_dir() / "papers" / f"{safe_name(pid)}.json"


def has_paper(pid: str) -> bool:
    return paper_path(pid).exists()


@lru_cache(maxsize=20_000)
def _read(path: str, mtime_ns: int, size: int) -> Paper:
    """A record, parsed once per version of its file."""
    with open(path, encoding="utf-8") as f:
        return Paper.model_validate_json(f.read())


def record_stamp(pid: str) -> int:
    """Changes whenever the paper's record does (0: no record in the library)."""
    try:
        return os.stat(paper_path(pid)).st_mtime_ns
    except FileNotFoundError:
        return 0


def get_paper(pid: str) -> Paper | None:
    p = paper_path(pid)
    try:
        st = os.stat(p)
    except FileNotFoundError:
        st = None
    if st:
        return _read(str(p), st.st_mtime_ns, st.st_size).model_copy()
    if pid.startswith("p") and pid[1:].isdigit() and neurips_corpus.is_downloaded():
        return neurips_corpus.papers().get(pid)
    return None


_catalogs: dict[str, Catalog] = {}  # by library folder (tests switch data folders)
_catalogs_lock = threading.Lock()


def catalog() -> Catalog:
    folder = library_dir()
    with _catalogs_lock:
        if str(folder) not in _catalogs:
            _catalogs[str(folder)] = Catalog(folder, _read)
        return _catalogs[str(folder)]


def citing(pid: str) -> set[str]:
    """Ids of the library papers whose bibliography includes `pid`."""
    return catalog().citing(pid)


def search(query: str) -> list[str]:
    """Ids of the library papers matching `query`, best first."""
    return catalog().search(query)


def save_paper(paper: Paper) -> None:
    paper_path(paper.id).write_text(paper.model_dump_json(indent=2, by_alias=True), encoding="utf-8")
    catalog().written(paper_path(paper.id), paper)
    (library_dir() / "p" / f"{safe_name(paper.id)}.md").write_text(render_paper_md(paper), encoding="utf-8")


def delete_paper(pid: str) -> None:
    paper_path(pid).unlink(missing_ok=True)
    catalog().removed(paper_path(pid))
    (library_dir() / "p" / f"{safe_name(pid)}.md").unlink(missing_ok=True)
    (library_dir() / "emb" / f"{safe_name(pid)}.npz").unlink(missing_ok=True)


def all_library_ids() -> list[str]:
    ids = []
    for f in sorted((library_dir() / "papers").glob("*.json")):
        try:
            ids.append(json.loads(f.read_text())["id"])
        except Exception:
            continue
    return ids


def save_embeddings(pid: str, vecs: dict[str, np.ndarray]) -> None:
    np.savez(library_dir() / "emb" / f"{safe_name(pid)}.npz", **vecs)


def load_embeddings(pid: str) -> dict[str, np.ndarray] | None:
    f = library_dir() / "emb" / f"{safe_name(pid)}.npz"
    if not f.exists():
        return None
    with np.load(f, allow_pickle=False) as z:
        return {k: z[k] for k in z.files}


def render_paper_md(p: Paper) -> str:
    """Agent-readable Markdown mirror of a paper record (generated; never edit by hand)."""
    L = [f"# {p.title}", "", f"- id: `{p.id}`", f"- authors: {', '.join(p.authors[:12])}",
         f"- year: {p.year or ''}  venue: {p.venue or ''}", f"- type: {p.paper_type}"
         + (f" (+ {', '.join(p.secondary_types)})" if p.secondary_types else ""),
         f"- tasks: {', '.join(p.tasks)}", f"- keywords: {', '.join(p.keywords)}"]
    for k, v in p.urls.items():
        L.append(f"- {k}: {v}")
    for field in ("summary", "problem_statement", "methodology", "results", "contributions",
                  "limitations_assumptions", "practical_relevance", "explain_to_a_technical_audience"):
        v = getattr(p, field)
        if v:
            L += ["", f"## {field.replace('_', ' ').capitalize()}", "", v]
    if p.methods:
        L += ["", "## Methods", "", "| key | role | source | description |", "|---|---|---|---|"]
        for m in p.methods:
            src = (m.source.ref_id or m.source.citation or "") if m.source else ""
            L.append(f"| `{m.key}` | {m.role} | {src} | {m.description.replace('|', '/')} |")
    if p.datasets:
        L += ["", "## Datasets", "", "| key | role | description |", "|---|---|---|"]
        for d in p.datasets:
            L.append(f"| `{d.key}` | {d.role} | {d.description.replace('|', '/')} |")
    if p.metrics:
        L += ["", "## Headline results", "", "| method | dataset | metric | value | SOTA claim |", "|---|---|---|---|---|"]
        for r in p.metrics:
            L.append(f"| {r.method_key} | {r.dataset_key} | {r.metric} | {r.value} | {'yes' if r.is_sota_claim else ''} |")
    for title, notes in (("Limitations", p.limitations), ("Future work", p.future_work), ("Assumptions", p.assumptions)):
        if notes:
            L += ["", f"## {title}", ""] + [f"- {n.text}" + (f' — "{n.evidence[0].quote}"' if n.evidence else "") for n in notes]
    return "\n".join(L) + "\n"
