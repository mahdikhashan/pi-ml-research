"""Retrieval benchmark: query sets, metrics (Recall@10/50, Precision@10, MRR, nDCG@10) and a comparison of
retrieval configurations (abstract-only vs multi-vector, dense-only vs hybrid, with and without reranking).

A benchmark is JSON lines: {"id", "category", "kind": "search" | "similar", "query", "relevant": [paper_id, ...]}.
`make_silver` builds one from the corpus itself, with *weak* labels (a paper is relevant if its title or abstract
mentions a dictionary term in any of its spellings, or, for known-item queries, if it is the paper the query
sentence was taken from). It is reproducible and needs no model, but it is not human-judged: use it to compare
configurations against each other, not to quote absolute quality. Put hand-labelled queries in the same format
to get the real number.
"""
from __future__ import annotations

import json
import math
import random
import time
from dataclasses import dataclass
from pathlib import Path

import polars as pl

from .enrich import extract_rules
from .query import SearchPlan, analyze
from .search import Options, Retriever
from .terminology import Term, dictionary

CONFIGS: dict[str, Options] = {
    "abstract_dense": Options(k=50, hybrid=False, rerank=False, multi_vector=False),
    "multi_vector_dense": Options(k=50, hybrid=False, rerank=False),
    "hybrid": Options(k=50, hybrid=True, rerank=False),
    "hybrid_rerank": Options(k=50, hybrid=True, rerank=True, rerank_depth=50),
}


# ---- metrics -----------------------------------------------------------------------------------------------


def recall_at(ranked: list[str], rel: set[str], k: int) -> float:
    return len(set(ranked[:k]) & rel) / len(rel) if rel else 0.0


def precision_at(ranked: list[str], rel: set[str], k: int) -> float:
    return len([p for p in ranked[:k] if p in rel]) / k


def mrr(ranked: list[str], rel: set[str]) -> float:
    return next((1.0 / i for i, p in enumerate(ranked, 1) if p in rel), 0.0)


def ndcg_at(ranked: list[str], rel: set[str], k: int) -> float:
    dcg = sum(1.0 / math.log2(i + 1) for i, p in enumerate(ranked[:k], 1) if p in rel)
    ideal = sum(1.0 / math.log2(i + 1) for i in range(1, min(len(rel), k) + 1))
    return dcg / ideal if ideal else 0.0


def metrics(ranked: list[str], rel: set[str]) -> dict[str, float]:
    return {"recall@10": recall_at(ranked, rel, 10), "recall@50": recall_at(ranked, rel, 50), "precision@10": precision_at(ranked, rel, 10),
            "mrr": mrr(ranked, rel), "ndcg@10": ndcg_at(ranked, rel, 10)}


# ---- silver benchmark --------------------------------------------------------------------------------------


def _forms(t: Term) -> list[str]:
    return [t.canonical_term, *t.aliases]


def _mentions(text: str, t: Term) -> bool:
    return any(m.term.canonical_term == t.canonical_term for m in dictionary().find(text))


def make_silver(papers: pl.DataFrame, n_per_category: int = 12, seed: int = 0, min_relevant: int = 5, max_relevant: int = 300) -> list[dict]:
    """`papers`: the indexed papers (title, abstract, paper_id). Relevance sets only contain these papers."""
    rng = random.Random(seed)
    d = dictionary()
    rows = list(papers.select("paper_id", "title", "abstract").iter_rows(named=True))
    title_hits: dict[str, set[str]] = {}
    abs_hits: dict[str, set[str]] = {}
    paper_terms: dict[str, set[str]] = {}
    for r in rows:
        for m in d.find(r["title"]):
            title_hits.setdefault(m.term.canonical_term, set()).add(r["paper_id"])
            paper_terms.setdefault(r["paper_id"], set()).add(m.term.canonical_term)
        for m in d.find(r["abstract"]):
            abs_hits.setdefault(m.term.canonical_term, set()).add(r["paper_id"])
    by_name = {t.canonical_term: t for t in d.terms.values()}
    out: list[dict] = []

    def add(cat: str, kind: str, query: str, rel: set[str], **extra):
        out.append({"id": f"{cat}-{len([o for o in out if o['category'] == cat]) + 1}", "category": cat, "kind": kind, "query": query,
                    "relevant": sorted(rel), **extra})

    def terms(cats: tuple[str, ...], source: dict[str, set[str]]):
        c = [n for n, ps in source.items() if by_name[n].category in cats and min_relevant <= len(ps) <= max_relevant]
        rng.shuffle(c)
        return c[:n_per_category]

    for n in terms(("method",), title_hits):
        add("method", "search", f"Find papers using {n.lower()}", title_hits[n])
    for n in terms(("method", "architecture", "task"), title_hits):
        t = by_name[n]
        if t.aliases:  # ask with an alias; the relevant set is every spelling
            add("method_synonym", "search", f"papers on {rng.choice(t.aliases)}", title_hits[n])
    for n in terms(("task",), title_hits):
        add("problem", "search", f"Find papers addressing {n.lower()}", title_hits[n])
    for n in terms(("architecture",), title_hits):
        add("architecture", "search", f"Find research papers using {n.lower()}", title_hits[n])
    for n in terms(("dataset",), abs_hits):
        add("dataset", "search", f"Find papers evaluating models on {n}", abs_hits[n])
    # competing methods: two methods of one family whose abstracts mention both
    ms = [n for n, ps in abs_hits.items() if by_name[n].category == "method" and len(ps) >= 20]
    pairs = [(a, b) for i, a in enumerate(ms) for b in ms[i + 1:] if min_relevant <= len(abs_hits[a] & abs_hits[b]) <= max_relevant]
    rng.shuffle(pairs)
    for a, b in pairs[:n_per_category]:
        add("competing_methods", "search", f"Compare {a.lower()} and {b.lower()}", abs_hits[a] & abs_hits[b])
    # known item: the research-problem sentence of one paper, as a research question
    sample = rng.sample(rows, min(len(rows), n_per_category * 8))
    for r in sample:
        f = extract_rules(r["title"], r["abstract"])
        if f.research_problem and len(f.research_problem) > 60 and sum(1 for o in out if o["category"] == "research_question") < n_per_category:
            add("research_question", "search", f.research_problem, {r["paper_id"]})
    # paper-to-paper: abstract of A; relevant = other papers whose titles mention every dictionary term in A's title
    cand = [(p, t) for p, t in paper_terms.items() if len(t) >= 2]
    rng.shuffle(cand)
    by_id = {r["paper_id"]: r for r in rows}
    for pid, ts in cand:
        rel = set.intersection(*(title_hits[t] for t in ts)) - {pid}
        if min_relevant <= len(rel) <= max_relevant and sum(1 for o in out if o["category"] == "paper_similarity") < n_per_category:
            add("paper_similarity", "similar", f"{by_id[pid]['title']}\n{by_id[pid]['abstract']}", rel, exclude=[pid])
    return out


def save(bench: list[dict], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(b, ensure_ascii=False) + "\n" for b in bench), encoding="utf-8")


def load(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


# ---- runner ------------------------------------------------------------------------------------------------


@dataclass
class RunResult:
    config: str
    per_category: dict[str, dict[str, float]]
    overall: dict[str, float]
    queries: int
    seconds: float
    n_per_category: dict[str, int]


def _plan_for(q: dict, opts: Options) -> SearchPlan:
    plan = analyze(q["query"])
    if not opts.multi_vector:  # the single-vector baseline sees only the whole-question abstract query
        plan.semantic_queries = plan.semantic_queries[:1]
        plan.preferences = []
    return plan


def run(bench: list[dict], retriever: Retriever, configs: dict[str, Options] | None = None, *, progress=lambda m: None) -> list[RunResult]:
    configs = configs or CONFIGS
    results = []
    for name, opts in configs.items():
        t0 = time.time()
        per: dict[str, list[dict[str, float]]] = {}
        for i, q in enumerate(bench, 1):
            if q.get("kind") == "similar":
                resp = retriever.similar(text=q["query"], opts=opts, exclude_ids=q.get("exclude"))
            else:
                resp = retriever.search(_plan_for(q, opts), opts)
            ranked = [h.paper_id for h in resp.hits]
            per.setdefault(q["category"], []).append(metrics(ranked, set(q["relevant"])))
            if i % 20 == 0:
                progress(f"{name}: {i}/{len(bench)}")
        keys = ["recall@10", "recall@50", "precision@10", "mrr", "ndcg@10"]
        avg = lambda ms: {k: round(sum(m[k] for m in ms) / len(ms), 4) for k in keys}  # noqa: E731
        allm = [m for ms in per.values() for m in ms]
        results.append(RunResult(name, {c: avg(ms) for c, ms in per.items()}, avg(allm), len(allm), round(time.time() - t0, 1),
                                 {c: len(ms) for c, ms in per.items()}))
    return results


def report(results: list[RunResult]) -> str:
    keys = ["recall@10", "recall@50", "precision@10", "mrr", "ndcg@10"]
    lines = ["| config | " + " | ".join(keys) + " | s |", "|---|" + "---|" * (len(keys) + 1)]
    for r in results:
        lines.append(f"| {r.config} | " + " | ".join(f"{r.overall[k]:.3f}" for k in keys) + f" | {r.seconds} |")
    cats = sorted({c for r in results for c in r.per_category})
    lines += ["", "nDCG@10 by category:", "", "| category (n) | " + " | ".join(r.config for r in results) + " |", "|---|" + "---|" * len(results)]
    for c in cats:
        n = next((r.n_per_category.get(c) for r in results if c in r.n_per_category), 0)
        lines.append(f"| {c} ({n}) | " + " | ".join(f"{r.per_category.get(c, {}).get('ndcg@10', float('nan')):.3f}" for r in results) + " |")
    return "\n".join(lines)
