"""The retrieval tools, written once. The HTTP API (`/api/retrieval/{tool}`), the MCP server, the chat agent's
tools (agent/src/tools/research.ts) and the CLI all call `run(tool, args)`, so every surface uses the same
retrieval service and index.

Names carry a `corpus_` prefix: `search_papers` already means "search this research's papers" in the app and
in the neurips-2026 server. `mode` ("research" or "review") only changes defaults: research explores (diverse
results, weakly related terms as extra queries); review is precise (no related-term expansion, deeper
candidates, similar-paper results can leave out papers the manuscript already cites).
"""
from __future__ import annotations

from datetime import datetime
from typing import Any

from .corpus import title_key
from .query import Filters, SearchPlan, SemanticQuery, YearRange, analyze, plan_for
from .search import NotIndexed, Options, PaperHit, SearchResponse, get_retriever

MODES = {
    "research": dict(diversity=0.75, expand_related=True, candidates=100),
    "review": dict(diversity=None, expand_related=False, candidates=150),
}


def _opts(a: dict) -> tuple[Options, bool]:
    m = MODES.get(a.get("mode") or "research", MODES["research"])
    o = Options(k=int(a.get("k") or 10), candidates=int(a.get("candidates") or m["candidates"]), rerank=a.get("rerank", True),
                hybrid=a.get("hybrid", True), diversity=a["diversity"] if a.get("diversity") is not None else m["diversity"],
                weights=a.get("weights") or {}, multi_vector=a.get("multi_vector", True))
    return o, bool(a.get("expand_related") if a.get("expand_related") is not None else m["expand_related"])


def _constraints(plan: SearchPlan, a: dict) -> SearchPlan:
    """Explicit arguments (from the agent, which has already understood the request) win over what the rules inferred."""
    f = plan.filters
    if a.get("year_from") is not None or a.get("year_to") is not None:
        f.year = YearRange(gte=a.get("year_from"), lte=a.get("year_to"))
    if a.get("venues"):
        f.venue = [v.lower() for v in a["venues"]]
    for key in ("methods", "datasets", "architectures"):
        if a.get(f"require_{key}"):
            setattr(f, key, list(a[f"require_{key}"]))
    return plan


def _plan(a: dict, expand_related: bool) -> SearchPlan:
    plan = analyze(a["query"], expand_related=expand_related)
    for fld, key in (("method", "method"), ("problem", "problem"), ("experimental", "dataset"), ("contribution", "contribution")):
        if a.get(key):
            plan.semantic_queries.append(SemanticQuery(field=fld, query=a[key] if isinstance(a[key], str) else ", ".join(a[key]), weight=1.0))
    return _constraints(plan, a)


def _out(resp: SearchResponse, a: dict) -> dict:
    n = a.get("abstract_chars", 700)
    hits = []
    for h in resp.hits:
        d = h.model_dump(exclude_none=True, exclude_defaults=False)
        if n is not None and len(d["abstract"]) > n:
            d["abstract"] = d["abstract"][:n].rsplit(" ", 1)[0] + "…"
        d = {k: v for k, v in d.items() if v not in ([], {}, "")}
        hits.append(d)
    return {"plan": resp.plan.model_dump(exclude_defaults=True), "count": len(hits), "papers": hits, "notes": resp.notes,
            "timings_ms": resp.timings_ms, "index": resp.index}


# ---- the tools ---------------------------------------------------------------------------------------------


def search_papers(a: dict) -> dict:
    """Natural-language research question -> papers (all dimensions, hybrid, reranked)."""
    o, rel = _opts(a)
    return _out(get_retriever().search(_plan(a, rel), o), a)


def _single(field: str, a: dict, text_key: str, extra: dict[str, str] | None = None) -> dict:
    o, rel = _opts(a)
    plan = plan_for(field, a[text_key], expand_related=rel)  # type: ignore[arg-type]
    for fld, key in (extra or {}).items():
        if a.get(key):
            plan.semantic_queries.append(SemanticQuery(field=fld, query=a[key], weight=1.0))  # type: ignore[arg-type]
    return _out(get_retriever().search(_constraints(plan, a), o), a)


def search_by_method(a: dict) -> dict:
    """Papers that introduce, apply, extend or evaluate a method/algorithm (terminology-normalised)."""
    return _single("method", {**a, "query": a["method"]}, "query", {"problem": "problem"})


def search_by_problem(a: dict) -> dict:
    return _single("problem", {**a, "query": a["problem"]}, "query", {"method": "method"})


def search_by_dataset(a: dict) -> dict:
    ds = a["dataset"] if isinstance(a["dataset"], str) else " and ".join(a["dataset"])
    return _single("experimental", {**a, "query": ds}, "query", {"problem": "problem", "method": "method"})


def search_by_architecture(a: dict) -> dict:
    return _single("method", {**a, "query": a["architecture"]}, "query", {"problem": "application"})


def search_by_contribution(a: dict) -> dict:
    return _single("contribution", {**a, "query": a["contribution"]}, "query")


def _from_library(a: dict) -> tuple[dict, str | None]:
    """`paper_id` is often a paper of the researcher's own (arxiv:…, local:…), not a corpus id. Take its title and abstract
    from the app's paper library, and treat its reference list as already cited."""
    pid = a.get("paper_id")
    if not pid or a.get("title") or a.get("text") or a.get("abstract"):
        return a, None
    from .. import library

    p = library.get_paper(pid)
    if p is None:
        return a, None
    refs = [r.title for r in p.references]
    note = f"{pid} read from your library; left out itself and the {len(refs)} papers it cites"
    return {**a, "paper_id": None, "title": p.title, "text": p.abstract or p.summary or p.problem_statement or "",
            "cited_titles": [*(a.get("cited_titles") or []), p.title, *refs]}, note


def find_similar_papers(a: dict) -> dict:
    """Related work for one paper: a research or corpus paper (paper_id), or a pasted title/abstract/content (never added to the index).
    `cited_titles` lists what the manuscript already cites; those papers are left out (missing-citation discovery)."""
    if not any(a.get(k) for k in ("paper_id", "title", "text", "abstract")):
        raise ValueError('no paper given: call again with {"paper_id": "<id of the paper, e.g. from list_papers: arxiv:2407.01219>"}, '
                         'or with "title" and "text" (its abstract)')
    a, resolved = _from_library(a)
    o, _ = _opts(a)
    o.rerank = a.get("rerank", False)  # a whole abstract as the cross-encoder query ranked worse (docs/retrieval.md, Evaluate)
    cited = {title_key(t) for t in a.get("cited_titles") or []}
    if cited:
        o.k += len(cited)  # head-room, trimmed below
    f = Filters()
    if a.get("year_from") is not None or a.get("year_to") is not None:
        f.year = YearRange(gte=a.get("year_from"), lte=a.get("year_to"))
    if a.get("venues"):
        f.venue = [v.lower() for v in a["venues"]]
    resp = get_retriever().similar(paper_id=a.get("paper_id"), title=a.get("title"), text=a.get("text") or a.get("abstract"),
                                   dims=a.get("dims"), opts=o, filters=f)
    if cited:
        before = len(resp.hits)
        resp.hits = [h for h in resp.hits if title_key(h.title) not in cited][: int(a.get("k") or 10)]
        resp.notes.append(resolved or f"left out {before - len(resp.hits)} papers the manuscript already cites")
    return _out(resp, a)


def find_recent_work(a: dict) -> dict:
    """Relevant papers from the last `years` years (default 2), most relevant first."""
    now = datetime.now().year
    a = {**a, "year_from": a.get("year_from") or now - int(a.get("years") or 2)}
    return search_papers(a)


def find_foundational_work(a: dict) -> dict:
    """The earliest strongly relevant papers in this corpus for a topic. The corpus has no citation counts, so
    "foundational" means: among the most relevant papers, the oldest ones (the corpus starts around 2010)."""
    o, rel = _opts({**a, "k": 40, "diversity": None})
    resp = get_retriever().search(_plan(a, rel), o)
    hits = resp.hits
    if hits:
        scored = [h.retrieval_scores.get("reranker", h.retrieval_scores.get("rrf", 0.0)) for h in hits]
        cut = sorted(scored)[len(scored) // 2]
        strong = [h for h, s in zip(hits, scored) if s >= cut]
        strong.sort(key=lambda h: (h.year or 9999, -h.retrieval_scores.get("reranker", 0.0)))
        resp.hits = strong[: int(a.get("k") or 10)]
    resp.notes.append("foundational = earliest among the more relevant half of the top results; the corpus has no citation counts")
    return _out(resp, a)


def compare_methods(a: dict) -> dict:
    """Side by side evidence for 2+ methods: top papers each, years, tasks/datasets seen, and papers that surface for several
    methods (candidates for head-to-head comparisons). Mechanical: built from what is retrieved, not from reading the papers."""
    methods = a["methods"]
    if len(methods) < 2:
        raise ValueError("give at least two methods")
    per = int(a.get("k") or 5)
    ctx = a.get("context") or ""
    table, seen_by = {}, {}
    for m in methods:
        r = search_by_method({**a, "method": m, "k": per, "problem": ctx or None, "abstract_chars": 0})
        papers = r["papers"]
        table[m] = {
            "papers": [{k: p.get(k) for k in ("paper_id", "title", "year", "venue", "retrieval_scores")} for p in papers],
            "years": [min((p["year"] for p in papers if p.get("year")), default=None), max((p["year"] for p in papers if p.get("year")), default=None)],
            "tasks": sorted({t for p in papers for t in p.get("tasks", [])}),
            "datasets": sorted({d for p in papers for d in p.get("datasets", [])}),
        }
        for p in papers:
            seen_by.setdefault(p["paper_id"], {"title": p["title"], "methods": []})["methods"].append(m)
    both = [{"paper_id": k, **v} for k, v in seen_by.items() if len(v["methods"]) > 1]
    return {"methods": table, "papers_for_several_methods": both,
            "notes": ["tasks/datasets come from enrichment where it exists; empty means unknown, not absent"]}


TOOLS = {f.__name__: f for f in (search_papers, search_by_method, search_by_problem, search_by_dataset, search_by_architecture,
                                  search_by_contribution, find_similar_papers, find_foundational_work, find_recent_work, compare_methods)}
PUBLIC_NAMES = {n: f"corpus_{n}" for n in TOOLS}  # the names agents and MCP clients see


def run(tool: str, args: dict) -> dict:
    name = tool[len("corpus_"):] if tool.startswith("corpus_") else tool
    if name not in TOOLS:
        raise KeyError(f"unknown retrieval tool {tool!r}; known: {sorted(PUBLIC_NAMES.values())}")
    return TOOLS[name](args)
