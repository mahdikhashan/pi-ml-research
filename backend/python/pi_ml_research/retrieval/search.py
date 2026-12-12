"""Hybrid retrieval over the `research_papers` collection.

    query -> plan (query.py) -> per-dimension dense searches + BM25 -> reciprocal rank fusion
          -> (metadata filters are pushed into every search) -> cross-encoder rerank -> dedupe / MMR -> hits

Every stage is optional and configurable (`Options`), and every hit carries which stages found it, so the
result can be audited. `retrieval_reason` is mechanical (which indexes matched, which terms) and is not a
statement the paper makes.
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Any

import numpy as np
from pydantic import BaseModel, Field
from qdrant_client import models as qm

from . import models as emb
from .config import COLLECTION, DENSE_FIELDS, EMBED_MODEL, RERANK_MODEL, SPARSE, point_id
from .corpus import title_key
from .enrich import extract_rules
from .query import Filters, SearchPlan, SemanticQuery, analyze
from .store import Store, get_store
from .terminology import dictionary

RRF_K = 60


@dataclass
class Options:
    k: int = 10  # final result count
    candidates: int = 100  # per-search candidate count
    hybrid: bool = True  # add the BM25 search
    rerank: bool = True  # cross-encoder over the top `rerank_depth` fused candidates
    rerank_depth: int = 30
    diversity: float | None = None  # MMR lambda in (0, 1]: 1 = pure relevance, lower = more diverse; None = off
    weights: dict[str, float] = field(default_factory=dict)  # multipliers per source: a field name or "bm25"
    dedupe: bool = True
    multi_vector: bool = True  # False: only the abstract vector (the single-vector baseline)


class PaperHit(BaseModel):
    paper_id: str
    title: str
    abstract: str
    year: int | None = None
    venue: str | None = None
    authors: list[str] = Field(default_factory=list)
    url: str | None = None  # the source gives none; stays empty rather than guessed
    methods: list[str] = Field(default_factory=list)
    architectures: list[str] = Field(default_factory=list)
    datasets: list[str] = Field(default_factory=list)
    tasks: list[str] = Field(default_factory=list)
    research_problem: str | None = None
    contributions: list[str] = Field(default_factory=list)
    retrieval_scores: dict[str, float] = Field(default_factory=dict)
    retrieval_reason: str = ""
    provenance: dict[str, Any] = Field(default_factory=dict)
    comparison: dict[str, list[str]] | None = None  # find_similar: shared / only-in-query / only-in-paper terms


class SearchResponse(BaseModel):
    plan: SearchPlan
    hits: list[PaperHit]
    notes: list[str] = Field(default_factory=list)
    timings_ms: dict[str, int] = Field(default_factory=dict)
    index: dict[str, Any] = Field(default_factory=dict)


class NotIndexed(RuntimeError):
    pass


def build_filter(f: Filters, exclude: list[str] | None = None) -> qm.Filter | None:
    must: list[Any] = []
    if f.year and (f.year.gte is not None or f.year.lte is not None):
        must.append(qm.FieldCondition(key="year", range=qm.Range(gte=f.year.gte, lte=f.year.lte)))
    if f.venue:
        must.append(qm.FieldCondition(key="venue", match=qm.MatchAny(any=[v.lower() for v in f.venue])))
    for key in ("methods", "datasets", "architectures"):
        vals = getattr(f, key)
        if vals:
            must.append(qm.FieldCondition(key=key, match=qm.MatchAny(any=vals)))
    must_not = [qm.HasIdCondition(has_id=[point_id(p) for p in exclude])] if exclude else []
    return qm.Filter(must=must or None, must_not=must_not or None) if (must or must_not) else None


def _doc(p: dict) -> str:
    return f"{p.get('title', '')}. {p.get('abstract', '')}"


class Retriever:
    def __init__(self, store: Store | None = None, embed_model: str = EMBED_MODEL, rerank_model: str = RERANK_MODEL):
        self.store = store or get_store()
        self.embed_model, self.rerank_model = embed_model, rerank_model
        self._coverage: tuple[float, dict[str, int]] = (0.0, {})
        self._lock = threading.RLock()  # embedded Qdrant is not built for concurrent callers; the API serves from a thread pool

    # ---- index state ---------------------------------------------------------------------------------------
    def coverage(self) -> dict[str, int]:
        at, cov = self._coverage
        if time.time() - at > 60:
            if not self.store.exists() or self.store.count() == 0:
                raise NotIndexed("the literature index is empty; build it with `pi-ml-research corpus build/index` (docs/retrieval.md)")
            cov = self.store.coverage()
            self._coverage = (time.time(), cov)
        return cov

    def _vector_for(self, fld: str, opts: Options, cov: dict[str, int]) -> str:
        if not opts.multi_vector or cov.get(fld, 0) == 0:
            return "abstract"
        return fld

    # ---- one search ----------------------------------------------------------------------------------------
    def _dense(self, name: str, vec: list[float], flt, limit: int):
        r = self.store.client.query_points(COLLECTION, query=vec, using=name, limit=limit, query_filter=flt, with_payload=True)
        return r.points

    def _sparse(self, text: str, flt, limit: int):
        idx, val = emb.sparse_queries([text])[0]
        if not idx:
            return []
        r = self.store.client.query_points(COLLECTION, query=qm.SparseVector(indices=idx, values=val), using=SPARSE, limit=limit, query_filter=flt, with_payload=True)
        return r.points

    def search(self, plan: SearchPlan | str, opts: Options | None = None, *, exclude: list[str] | None = None,
               vectors: dict[str, list[float]] | None = None) -> SearchResponse:
        with self._lock:
            return self._search(plan, opts, exclude=exclude, vectors=vectors)

    def _search(self, plan: SearchPlan | str, opts: Options | None = None, *, exclude: list[str] | None = None,
                vectors: dict[str, list[float]] | None = None) -> SearchResponse:
        """Run a plan. `vectors` (field -> vector) replaces embedding the plan's text for those fields (used when
        the query is an indexed paper, whose own vectors are reused)."""
        opts = opts or Options()
        plan = analyze(plan) if isinstance(plan, str) else plan
        cov = self.coverage()
        t0 = time.time()
        timings: dict[str, int] = {}
        flt = build_filter(plan.filters, exclude)
        notes = list(plan.notes)
        searches: list[tuple[str, float, list]] = []  # (source label, weight, scored points)

        queries = [(q, 1.0) for q in plan.semantic_queries] + [(q, 1.0) for q in plan.preferences]
        texts = [q.query for q, _ in queries if not (vectors and q.field in vectors)]
        qvecs = iter(emb.embed_queries(texts, self.embed_model)) if texts else iter(())
        for i, (q, _) in enumerate(queries):
            name = self._vector_for(q.field, opts, cov)
            if name != q.field and not any(f"'{q.field}'" in n for n in notes):
                notes.append(f"no '{q.field}' vectors in the index (not enriched); searched '{name}' instead")
            vec = vectors[q.field] if vectors and q.field in vectors else next(qvecs).tolist()
            label = f"{q.field}" + (f"#{i}" if q in plan.preferences else "")
            searches.append((label, q.weight * opts.weights.get(q.field, 1.0), self._dense(name, vec, flt, opts.candidates)))
        timings["dense"] = int((time.time() - t0) * 1000)
        if opts.hybrid and plan.lexical_query.strip():
            t1 = time.time()
            searches.append(("bm25", opts.weights.get("bm25", 1.0), self._sparse(plan.lexical_query, flt, opts.candidates)))
            timings["bm25"] = int((time.time() - t1) * 1000)

        # reciprocal rank fusion
        fused: dict[str, float] = {}
        seen: dict[str, dict] = {}
        prov: dict[str, dict[str, tuple[int, float]]] = {}
        for label, w, pts in searches:
            for rank, p in enumerate(pts, 1):
                pid = p.payload["paper_id"]
                fused[pid] = fused.get(pid, 0.0) + w / (RRF_K + rank)
                seen.setdefault(pid, p.payload)
                prov.setdefault(pid, {})[label] = (rank, float(p.score))
        order = sorted(fused, key=lambda x: -fused[x])
        if not order:
            return SearchResponse(plan=plan, hits=[], notes=notes + ["no paper matched the filters"], timings_ms=timings, index=self._index())

        depth = max(opts.rerank_depth, opts.k) if opts.rerank else max(opts.k * 3, opts.k)
        pool = order[:depth]
        rr: dict[str, float] = {}
        if opts.rerank:
            t2 = time.time()
            try:
                scores = emb.rerank(plan.semantic_queries[0].query if plan.semantic_queries else plan.query, [_doc(seen[p]) for p in pool], self.rerank_model)
                rr = dict(zip(pool, scores))
                pool.sort(key=lambda p: -rr[p])
            except Exception as e:  # noqa: BLE001 - the reranker model may be missing offline; fusion order is still valid
                notes.append(f"reranker unavailable ({type(e).__name__}); results are in fusion order")
            timings["rerank"] = int((time.time() - t2) * 1000)

        if opts.dedupe:
            kept, keys = [], set()
            for p in pool:
                key = title_key(seen[p]["title"])
                if key not in keys:
                    keys.add(key)
                    kept.append(p)
            pool = kept
        if opts.diversity is not None and 0 < opts.diversity < 1:
            pool = self._mmr(pool, rr or fused, opts.diversity, opts.k)
        final = pool[: opts.k]
        hits = [self._hit(p, seen[p], prov[p], fused[p], rr.get(p), plan) for p in final]
        timings["total"] = int((time.time() - t0) * 1000)
        return SearchResponse(plan=plan, hits=hits, notes=notes, timings_ms=timings, index=self._index())

    # ---- helpers -------------------------------------------------------------------------------------------
    def _index(self) -> dict:
        m = self.store.meta()
        return {"collection": COLLECTION, "embed_model": m.get("embed_model"), "papers": m.get("indexed"), "vectors": self._coverage[1],
                "reranker": self.rerank_model}

    def _mmr(self, pool: list[str], score: dict[str, float], lam: float, k: int) -> list[str]:
        recs = self.store.client.retrieve(COLLECTION, ids=[point_id(p) for p in pool], with_vectors=["abstract"], with_payload=["paper_id"])
        vec = {r.payload["paper_id"]: np.asarray(r.vector["abstract"], dtype=np.float32) for r in recs if r.vector}
        vals = np.array([score[p] for p in pool], dtype=np.float64)
        rel = {p: (v - vals.min()) / (vals.max() - vals.min() or 1.0) for p, v in zip(pool, vals)}
        chosen: list[str] = []
        rest = [p for p in pool if p in vec]
        while rest and len(chosen) < k:
            def val(p: str) -> float:
                sim = max((float(vec[p] @ vec[c] / (np.linalg.norm(vec[p]) * np.linalg.norm(vec[c]) or 1.0)) for c in chosen), default=0.0)
                return lam * rel[p] - (1 - lam) * sim
            best = max(rest, key=val)
            chosen.append(best)
            rest.remove(best)
        return chosen + [p for p in pool if p not in chosen]

    def _hit(self, pid: str, pl: dict, prov: dict[str, tuple[int, float]], rrf: float, rer: float | None, plan: SearchPlan) -> PaperHit:
        dense = [s for k, (_, s) in prov.items() if k != "bm25"]
        scores = {"rrf": round(rrf, 5)}
        if dense:
            scores["semantic"] = round(max(dense), 4)
        if "bm25" in prov:
            scores["bm25"] = round(prov["bm25"][1], 4)
        if rer is not None:
            scores["reranker"] = round(rer, 4)
        via = ", ".join(f"{k.split('#')[0]} {'vector' if k != 'bm25' else 'keywords'} (rank {r})" for k, (r, _) in sorted(prov.items(), key=lambda kv: kv[1][0]))
        text = _doc(pl)
        terms = [t.canonical_term for t in dictionary().expand(plan.query).matched if t.canonical_term.lower() in text.lower()
                 or any(a.lower() in text.lower() for a in t.aliases)]
        reason = f"Matched by {via}." + (f" Mentions: {', '.join(terms[:5])}." if terms else "")
        return PaperHit(
            paper_id=pid, title=pl["title"], abstract=pl["abstract"], year=pl.get("year"), venue=pl.get("venue"), authors=pl.get("authors") or [],
            methods=pl.get("methods") or [], architectures=pl.get("architectures") or [], datasets=pl.get("datasets") or [], tasks=pl.get("tasks") or [],
            research_problem=pl.get("research_problem"), contributions=pl.get("contributions") or [],
            retrieval_scores=scores, retrieval_reason=reason,
            provenance={"source": pl.get("source"), "embed_model": pl.get("embed_model"), "ranks": {k: r for k, (r, _) in prov.items()},
                        "enrichment": pl.get("enrichment"), "note": "retrieval_reason says how the paper was matched, not what the paper claims"},
        )

    # ---- paper-to-paper ------------------------------------------------------------------------------------
    def similar(self, **kw) -> SearchResponse:
        with self._lock:
            return self._similar(**kw)

    def _similar(self, *, paper_id: str | None = None, title: str | None = None, text: str | None = None, dims: list[str] | None = None,
                opts: Options | None = None, filters: Filters | None = None, exclude_ids: list[str] | None = None) -> SearchResponse:
        """Papers related to one paper, by research problem, method, contribution and abstract/domain similarity.
        The paper is either an indexed one (paper_id: its stored vectors are reused and it is left out) or a pasted
        title/abstract/content, which is only ever a query and is never added to the index."""
        opts = opts or Options()
        dims = [d for d in (dims or ["problem", "method", "contribution", "abstract"]) if d in DENSE_FIELDS]
        vectors: dict[str, list[float]] = {}
        exclude: list[str] | None = list(exclude_ids) if exclude_ids else None
        if paper_id:
            recs = self.store.client.retrieve(COLLECTION, ids=[point_id(paper_id)], with_vectors=True, with_payload=True)
            if not recs:
                raise KeyError(f"paper {paper_id} is not in your library or the index; pass its title and abstract as title/text")
            r = recs[0]
            vectors = {f: v for f, v in (r.vector or {}).items() if f in DENSE_FIELDS}
            title, abstract = r.payload["title"], r.payload["abstract"]
            exclude = [*(exclude or []), paper_id]
            facts = {k: r.payload.get(k) for k in ("research_problem", "methods", "architectures", "datasets", "tasks", "contributions")}
        else:
            title, abstract = _split_paper(title, text)
            f = extract_rules(title, abstract).model_dump()
            facts = f
        plan = analyze(f"{title}. {abstract}"[:800])
        plan.query = f"{title}. {abstract}"[:1200]
        plan.intent = "paper_similarity"
        plan.filters = filters or Filters()
        plan.notes = ["query paper is used as a query only; it is not inserted into the index"] + ([f"left out {paper_id} (the paper itself)"] if paper_id else [])
        plan.lexical_query = f"{title}. {abstract}"[:1500]
        sq = []
        for d in dims:
            if d == "abstract":
                sq.append(SemanticQuery(field="abstract", query=f"{title}. {abstract}"[:1500], weight=1.0))
            else:
                t = _facet_text(d, facts)
                if t or d in vectors:
                    sq.append(SemanticQuery(field=d, query=t or "", weight=1.0))
        plan.semantic_queries, plan.preferences = sq, []
        resp = self.search(plan, opts, exclude=exclude, vectors=vectors or None)
        base = {t.canonical_term for t in dictionary().expand(f"{title}. {abstract}").matched}
        for h in resp.hits:
            other = {t.canonical_term for t in dictionary().expand(_doc(h.model_dump())).matched}
            h.comparison = {"shared_terms": sorted(base & other), "only_in_query": sorted(base - other), "only_in_paper": sorted(other - base)}
        return resp


def _split_paper(title: str | None, text: str | None) -> tuple[str, str]:
    if title and text:
        return title.strip(), text.strip()
    blob = (text or title or "").strip()
    if not blob:
        raise ValueError("give a paper_id, or a title and/or abstract")
    first, _, rest = blob.partition("\n")
    if rest.strip() and len(first) < 220 and not first.rstrip().endswith("."):
        return first.strip(), rest.strip()
    return "", blob


def _facet_text(dim: str, facts: dict) -> str:
    from .representations import representations

    reps = representations({"title": "", "abstract": ""}, facts)
    return reps.get(dim, "")


_retriever: Retriever | None = None


def get_retriever() -> Retriever:
    global _retriever
    if _retriever is None:
        _retriever = Retriever()
    return _retriever
