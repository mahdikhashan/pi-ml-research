"""Ingest one paper into a research (LangGraph).

    fetch -> extract -> resolve_lineage -> embed -> audit -> merge
       \\________________ (already in library) ______/

- extract: the extractor agent; the only stage that sees the paper text.
- audit: the auditor decides entity identity against this research's index; it never sees the
  paper. Clear matches/non-matches are decided by vector similarity; only ambiguous ones reach
  the LLM.
- merge: deterministic. Ledger append, Rust index update, live delta to the UI.
"""
from __future__ import annotations

import re
import json
from pathlib import Path
from typing import Any, Callable, Literal, TypedDict

import numpy as np
from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel

from .. import library
from ..embed import embed
from ..library import PAPER_FIELDS
from ..llm.base import LLMBackend, ToolAccess
from ..llm.pi import default_backend
from ..paths import library_dir, sha256_bytes, slugify
from ..research import Workspace, dataset_node, method_node, now
from ..schema import Extraction, Paper, Provenance, Reference
from ..settings import load_settings
from ..sources import arxiv, pdf, semantic_scholar, web

Progress = Callable[[str, dict | None], None]


class IngestState(TypedDict, total=False):
    input: str
    research: str
    paper_id: str
    meta: dict
    body: str
    references: list[dict]
    references_text: str
    input_sha: str
    extraction: dict
    provenance: dict
    paper: dict
    cached: bool
    links: dict
    abstract_only: bool


class AuditDecision(BaseModel):
    new_id: str
    action: Literal["link", "create"]
    target_id: str | None = None
    reason: str


class AuditDecisions(BaseModel):
    decisions: list[AuditDecision]


def _ctx(config) -> tuple[Workspace, LLMBackend, Progress, dict]:
    c = config["configurable"]
    return c["workspace"], c.get("backend") or default_backend(), c.get("progress") or (lambda s, d=None: None), c


# ---- nodes ---------------------------------------------------------------------------------------


def _names(author: str) -> list[str]:
    """A PDF's author field as separate people: "Ann Lee, Bo Tang" is two, "Lee, Ann" is one."""
    parts = [p.strip() for p in re.split(r"[;,&]|\band\b", author) if p.strip()]
    return parts if parts and all(" " in p for p in parts) else [author] if author else []


def _from_pdf(data: bytes, url: str) -> IngestState:
    """A paper that arrived as a PDF (a file or a link): its details come from Semantic Scholar by title, else the PDF."""
    sha = sha256_bytes(data)
    (library_dir() / "pdf" / f"{sha}.pdf").write_bytes(data)
    t = pdf.pdf_text(data)
    title = t["title"] if len(t["title"]) > 10 else pdf.guess_title(t["body"])
    match = semantic_scholar.match_title(title)
    ext = (match or {}).get("externalIds") or {}
    aid = ext.get("ArXiv")
    pid = f"arxiv:{aid}" if aid else f"local:{sha[:16]}"
    if library.has_paper(pid):
        return {"paper_id": pid, "cached": True}
    meta = {"title": (match or {}).get("title") or title,
            "authors": [a.get("name", "") for a in (match or {}).get("authors") or []] or _names(t["author"]),
            "year": (match or {}).get("year"), "abstract": (match or {}).get("abstract"),
            "venue": (match or {}).get("venue"), "urls": {"pdf": url}}
    refs = semantic_scholar.references(arxiv_id=aid) if aid else (
        semantic_scholar.references(s2_id=match["paperId"]) if match and match.get("paperId") else [])
    return {"paper_id": pid, "meta": meta, "body": t["body"], "references_text": t["references_text"] if not refs else "",
            "references": [r.model_dump() for r in refs], "input_sha": sha, "cached": False}


def fetch(state: IngestState, config) -> IngestState:
    ws, _, progress, _ = _ctx(config)
    raw = state["input"].strip()
    progress("fetch", {"input": raw})
    if library.has_paper(raw):  # any id already in the library (arxiv:, s2:, local:)
        return {"paper_id": raw, "cached": True}
    aid = arxiv.parse_arxiv_id(raw)
    pdf_path = Path(raw).expanduser()
    if not aid and raw.lower().endswith(".pdf") and pdf_path.exists():
        return _from_pdf(pdf_path.read_bytes(), f"file://{pdf_path}")
    if not aid and raw.lower().startswith(("http://", "https://")):
        data, url = web.fetch_pdf(raw)
        return _from_pdf(data, url)

    if not aid:  # a Semantic Scholar id (e.g. a cited paper from the graph) or a title
        match = semantic_scholar.paper_by_id(raw[3:]) if raw.startswith("s2:") else semantic_scholar.match_title(raw)
        if match and not match.get("paperId"):
            match["paperId"] = raw[3:]
        if not match:
            raise ValueError(f"Could not find a paper for {raw!r}. Use an arXiv id, URL or a PDF path.")
        aid = ((match.get("externalIds") or {}).get("ArXiv"))
        if not aid:
            pid = f"s2:{match['paperId']}"
            if library.has_paper(pid):
                return {"paper_id": pid, "cached": True}
            refs = semantic_scholar.references(s2_id=match["paperId"])
            return {"paper_id": pid, "abstract_only": True, "cached": False, "references": [r.model_dump() for r in refs],
                    "meta": {"title": match.get("title"), "authors": [a.get("name", "") for a in match.get("authors") or []],
                             "year": match.get("year"), "venue": match.get("venue"), "abstract": match.get("abstract"),
                             "urls": {"semantic_scholar": f"https://www.semanticscholar.org/paper/{match['paperId']}"}},
                    "body": match.get("abstract") or ""}
    pid = f"arxiv:{aid}"
    if library.has_paper(pid):
        return {"paper_id": pid, "cached": True}
    meta = arxiv.fetch_metadata(aid)
    progress("fetch", {"title": meta["title"]})
    data, sha = arxiv.download_pdf(aid)
    t = pdf.pdf_text(data)
    (library_dir() / "text" / f"{sha}.txt").write_text(t["body"])
    refs = semantic_scholar.references(arxiv_id=aid)
    return {"paper_id": pid, "meta": meta, "body": t["body"], "references": [r.model_dump() for r in refs],
            "references_text": "" if refs else t["references_text"], "input_sha": sha, "cached": False}


def extract(state: IngestState, config) -> IngestState:
    ws, backend, progress, _ = _ctx(config)
    meta = state["meta"]
    progress("extract", {"title": meta.get("title")})
    parts = [f"# {meta.get('title')}", f"Authors: {', '.join(meta.get('authors') or [])}", f"Year: {meta.get('year') or ''}"]
    if meta.get("abstract"):
        parts += ["", "## Abstract", meta["abstract"]]
    digest = ws.entity_digest()
    if digest:
        parts += ["", "## Existing keys in this research (reuse when the thing is the same)", digest]
    refs = [Reference.model_validate(r) for r in state.get("references") or []]
    if refs:
        parts += ["", "## Reference list (use these labels in `source.ref`)"]
        parts += [f"{r.ref}: {r.title} ({r.year or 'n.d.'}) — {', '.join(r.authors[:3])}" for r in refs[:400]]
    elif state.get("references_text"):
        parts += ["", "## Bibliography as printed (no labels available: fill `source.title`/`year`/`citation`)",
                  state["references_text"][:30000]]
    if state.get("abstract_only"):
        parts += ["", "## Note", "Only the abstract is available. Extract conservatively; leave fields empty rather than guess."]
    parts += ["", "## Paper text", state.get("body") or ""]
    data, cm = backend.complete_json("extractor", "\n".join(parts), Extraction, load_settings().models.ref("extractor"))
    ex = Extraction.model_validate(data)
    prov = Provenance(backend=cm.backend, model=cm.model, extracted_at=now(), input_sha256=state.get("input_sha"),
                      cost_usd=cm.cost_usd).model_dump()
    return {"extraction": ex.model_dump(), "provenance": prov}


def resolve_lineage(state: IngestState, config) -> IngestState:
    _, _, progress, _ = _ctx(config)
    progress("resolve_lineage", None)
    refs = {r["ref"]: Reference.model_validate(r) for r in state.get("references") or []}
    ex = state["extraction"]
    lookups = 0
    for item in ex["methods"] + ex["datasets"]:
        src = item.get("source")
        if not src or item.get("role") == "introduced":
            continue
        r = refs.get((src.get("ref") or "").strip())
        if r and r.ref_id:
            src.update(ref_id=r.ref_id, title=src.get("title") or r.title, year=src.get("year") or r.year, resolved=True)
        elif src.get("title") and lookups < 15:
            lookups += 1
            m = semantic_scholar.match_title(src["title"])
            if m:
                ext = m.get("externalIds") or {}
                src.update(ref_id=f"arxiv:{ext['ArXiv']}" if ext.get("ArXiv") else f"s2:{m['paperId']}",
                           year=src.get("year") or m.get("year"), resolved=True)
    meta = state["meta"]
    paper = Paper(
        id=state["paper_id"], title=meta.get("title") or state["paper_id"], authors=meta.get("authors") or [],
        year=meta.get("year"), venue=meta.get("venue"), abstract=meta.get("abstract"), urls=meta.get("urls") or {},
        references=list(refs.values()), provenance=Provenance.model_validate(state["provenance"]),
        **{k: v for k, v in ex.items()},
    )
    for m in paper.methods:
        m.key = slugify(m.key or m.name, 64)
    for d in paper.datasets:
        d.key = slugify(d.key or d.name, 64)
    for r in paper.metrics:
        r.method_key, r.dataset_key = slugify(r.method_key, 64), slugify(r.dataset_key, 64)
    paper.tasks = [slugify(t, 48) for t in paper.tasks]
    return {"paper": paper.model_dump(by_alias=True)}


def embed_node(state: IngestState, config) -> IngestState:
    _, _, progress, _ = _ctx(config)
    progress("embed", None)
    p = Paper.model_validate(state["paper"])
    texts = [fn(p) for fn in PAPER_FIELDS.values()]
    mt = [f"{m.name}: {m.description}" for m in p.methods]
    dt = [f"{d.name}: {d.description}" for d in p.datasets]
    vecs = embed(texts + mt + dt)
    out = {k: vecs[i] for i, k in enumerate(PAPER_FIELDS)}
    n = len(texts)
    out["methods"] = vecs[n:n + len(mt)] if mt else np.zeros((0, vecs.shape[1]), np.float32)
    out["datasets"] = vecs[n + len(mt):] if dt else np.zeros((0, vecs.shape[1]), np.float32)
    library.save_embeddings(p.id, out)
    library.save_paper(p)
    return {}


def audit(state: IngestState, config) -> IngestState:
    ws, backend, progress, c = _ctx(config)
    p = library.get_paper(state["paper_id"])
    emb = library.load_embeddings(p.id) or {}
    s = load_settings()
    links: dict[str, str] = {}
    ambiguous: list[dict] = []
    for kind, items, mk in (("method", p.methods, method_node), ("dataset", p.datasets, dataset_node)):
        mat = emb.get(f"{kind}s")
        for i, it in enumerate(items):
            nid = mk(it.key)
            if ws.canon(nid) != nid or ws.index.is_visible(nid) or mat is None or i >= len(mat):
                continue
            cands = [(cid, sc) for cid, sc in ws.index.knn("entity", mat[i].tolist(), 5, True, kind) if cid != nid]
            if not cands or cands[0][1] < s.entity_link_floor:
                continue
            if cands[0][1] >= s.entity_link_auto:
                links[nid] = cands[0][0]
                continue
            ambiguous.append({"new_id": nid, "kind": kind, "name": it.name, "description": it.description,
                              "candidates": [{"id": cid, "label": json.loads(ws.index.get_node(cid) or "{}").get("label"),
                                              "description": (json.loads(ws.index.get_node(cid) or "{}").get("attrs") or {}).get("description"),
                                              "similarity": round(sc, 3)} for cid, sc in cands]})
    if ambiguous:
        progress("audit", {"ambiguous": len(ambiguous)})
        tools = None
        if c.get("api_url"):
            tools = ToolAccess(["search_entities", "get_node"], research=ws.slug, api=c["api_url"])
        content = ("Decide identity for each new entity. Existing entities are shown with similarity scores.\n\n"
                   + json.dumps(ambiguous, indent=1))
        try:
            data, _ = backend.complete_json("auditor", content, AuditDecisions, s.models.ref("auditor"), tools)
            for d in AuditDecisions.model_validate(data).decisions:
                if d.action == "link" and d.target_id and ws.index.is_visible(d.target_id):
                    links[d.new_id] = d.target_id
        except Exception as e:  # an audit failure must not lose the paper: create instead of link
            progress("audit", {"warning": str(e)[:200]})
    return {"links": links}


def merge(state: IngestState, config) -> IngestState:
    ws, _, progress, _ = _ctx(config)
    progress("merge", None)
    p = library.get_paper(state["paper_id"])
    ws.add_paper(p, state.get("links") or {})
    return {}


def _route_after_fetch(state: IngestState) -> str:
    return "audit" if state.get("cached") else "extract"


def build_graph():
    g = StateGraph(IngestState)
    g.add_node("fetch", fetch)
    g.add_node("extract", extract)
    g.add_node("resolve_lineage", resolve_lineage)
    g.add_node("embed", embed_node)
    g.add_node("audit", audit)
    g.add_node("merge", merge)
    g.add_edge(START, "fetch")
    g.add_conditional_edges("fetch", _route_after_fetch, {"audit": "audit", "extract": "extract"})
    g.add_edge("extract", "resolve_lineage")
    g.add_edge("resolve_lineage", "embed")
    g.add_edge("embed", "audit")
    g.add_edge("audit", "merge")
    g.add_edge("merge", END)
    return g.compile()


_GRAPH = None


def ingest(ws: Workspace, source: str, progress: Progress | None = None, backend: LLMBackend | None = None,
           api_url: str | None = None) -> str:
    global _GRAPH
    if _GRAPH is None:
        _GRAPH = build_graph()
    out: dict[str, Any] = _GRAPH.invoke(
        {"input": source, "research": ws.slug},
        config={"configurable": {"workspace": ws, "progress": progress, "backend": backend, "api_url": api_url}},
    )
    return out["paper_id"]
