"""Structured enrichment of paper records: research problem, methods, architectures, datasets, metrics,
tasks, experimental setup and contributions. Independent of indexing: it reads the processed corpus and
writes Parquet shards next to it; `index` joins them in.

Two extractors, both writing the same record:
- `llm`: LangChain-free structured extraction through the app's LLM backend (`LLMBackend.complete_json` with
  the `enricher` prompt and the `PaperFacts` schema). Async with a concurrency cap and a requests-per-minute
  limit, retries with backoff, resumable and incremental.
- `rules`: a deterministic extractor built on the terminology dictionary and a few sentence patterns. No model
  call, so it can run over the whole corpus in minutes; it only fills what it can ground in the text.

Unknown stays empty (null / empty list), never guessed. Each record carries its provenance: extractor, model,
schema version, time and (LLM only) the model's own confidence. Original metadata is never touched.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import polars as pl
from pydantic import BaseModel, Field

from .config import SCHEMA_VERSION, enriched_dir
from .terminology import dictionary


class PaperFacts(BaseModel):
    """What the extractor may state about a paper, from its title and abstract only."""

    research_problem: str | None = Field(None, description="The problem addressed, independent of the solution, one sentence.")
    domains: list[str] = Field(default_factory=list, description="Research areas, e.g. 'computer vision'.")
    tasks: list[str] = Field(default_factory=list, description="Tasks the paper works on, e.g. 'semantic segmentation'.")
    methods: list[str] = Field(default_factory=list, description="Methods and algorithms proposed, extended or used as the core.")
    architectures: list[str] = Field(default_factory=list, description="Model architectures, e.g. 'vision transformer'.")
    datasets: list[str] = Field(default_factory=list, description="Datasets or benchmarks named in the text.")
    metrics: list[str] = Field(default_factory=list, description="Evaluation metrics named in the text.")
    experimental_setup: str | None = Field(None, description="Datasets, tasks and baselines in one or two sentences, only if stated.")
    contributions: list[str] = Field(default_factory=list, description="What the paper claims to contribute, one short phrase each.")
    confidence: float | None = Field(None, ge=0, le=1, description="Your confidence in these fields given only the abstract.")


LIST_FIELDS = ("domains", "tasks", "methods", "architectures", "datasets", "metrics", "contributions")
COLUMNS = {
    "paper_id": pl.String, "content_hash": pl.String, "research_problem": pl.String, "domains": pl.List(pl.String),
    "tasks": pl.List(pl.String), "methods": pl.List(pl.String), "architectures": pl.List(pl.String),
    "datasets": pl.List(pl.String), "metrics": pl.List(pl.String), "experimental_setup": pl.String,
    "contributions": pl.List(pl.String), "confidence": pl.Float64, "extractor": pl.String, "model": pl.String,
    "schema_version": pl.String, "extracted_at": pl.String, "extensions": pl.String,
}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ---- rules extractor ---------------------------------------------------------------------------------------

_SENT = re.compile(r"(?<=[.!?])\s+(?=[A-Z(])")
_PROPOSE = re.compile(r"\b(we|this paper|this work|this article|our)\b[^.]{0,40}\b(propose|introduce|present|develop|design|devise|establish|show|prove|derive|build|release)", re.I)
_PROBLEM = re.compile(r"\b(we|this paper|this work)\b[^.]{0,30}\b(study|address|tackle|investigate|consider|focus on|explore|examine|analy[sz]e)|\bremains? (a )?(challenging|open|difficult)|\bchallenge\b|\bproblem of\b", re.I)
_SETUP = re.compile(r"\b(experiments?|experimental|evaluat\w+|trained on|tested on|results? on|outperform\w*|ablations?)\b", re.I)


def _trim(s: str, n: int = 320) -> str:
    return s if len(s) <= n else s[: n - 1].rsplit(" ", 1)[0] + "…"


def extract_rules(title: str, abstract: str) -> PaperFacts:
    d = dictionary()
    text = f"{title}. {abstract}"
    by_cat: dict[str, list[str]] = {}
    for m in d.find(text):
        by_cat.setdefault(m.term.category, []).append(m.term.canonical_term)
    sents = _SENT.split(abstract)
    contrib = [_trim(s.strip()) for s in sents if _PROPOSE.search(s)][:2]
    problem = next((_trim(s.strip()) for s in sents if _PROBLEM.search(s)), None)
    setup = " ".join(_trim(s.strip(), 240) for s in sents if _SETUP.search(s))[:480] or None
    return PaperFacts(
        research_problem=problem, tasks=by_cat.get("task", []), methods=by_cat.get("method", []),
        architectures=by_cat.get("architecture", []), datasets=by_cat.get("dataset", []),
        metrics=by_cat.get("metric", []), experimental_setup=setup, contributions=contrib,
    )


def _record(paper_id: str, chash: str, facts: PaperFacts, extractor: str, model: str, ext: dict | None = None) -> dict:
    r = facts.model_dump()
    r.update(paper_id=paper_id, content_hash=chash, extractor=extractor, model=model, schema_version=SCHEMA_VERSION,
             extracted_at=_now(), extensions=json.dumps(ext) if ext else None)
    return r


# ---- storage -----------------------------------------------------------------------------------------------


def shards(extractor: str | None = None, root: Path | None = None) -> list[Path]:
    root = root or enriched_dir()
    return sorted(root.glob(f"{extractor or '*'}/part-*.parquet"))


def load_enriched(extractor: str | None = None, root: Path | None = None) -> pl.DataFrame:
    """Latest record per paper id across all shards (schema evolution: columns are unioned, missing = null)."""
    files = shards(extractor, root)
    if not files:
        return pl.DataFrame(schema=COLUMNS)
    df = pl.concat([pl.read_parquet(f) for f in files], how="diagonal_relaxed")
    for c, t in COLUMNS.items():
        if c not in df.columns:
            df = df.with_columns(pl.lit(None, dtype=t).alias(c))
    return df.sort("extracted_at").unique("paper_id", keep="last")


def _done(extractor: str, model: str, root: Path | None) -> dict[str, str]:
    """paper_id -> content_hash for records that need no redo (same extractor, model and schema version)."""
    files = shards(extractor, root)
    if not files:
        return {}
    df = pl.concat([pl.read_parquet(f, columns=["paper_id", "content_hash", "model", "schema_version"]) for f in files], how="diagonal_relaxed")
    df = df.filter((pl.col("model") == model) & (pl.col("schema_version") == SCHEMA_VERSION))
    return dict(zip(df["paper_id"], df["content_hash"]))


def _write_shard(extractor: str, rows: list[dict], root: Path | None) -> Path:
    d = (root or enriched_dir()) / extractor
    d.mkdir(parents=True, exist_ok=True)
    p = d / f"part-{time.time_ns()}.parquet"
    pl.DataFrame(rows, schema=COLUMNS).write_parquet(p.with_suffix(".tmp"))
    p.with_suffix(".tmp").replace(p)
    return p


@dataclass
class EnrichReport:
    todo: int = 0
    done: int = 0
    failed: int = 0
    skipped: int = 0
    shards: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {"todo": self.todo, "done": self.done, "failed": self.failed, "skipped": self.skipped, "shards": len(self.shards)}


def _pending(papers: pl.DataFrame, extractor: str, model: str, root: Path | None, limit: int | None, redo: bool) -> tuple[list[dict], int]:
    done = {} if redo else _done(extractor, model, root)
    rows = papers.select("paper_id", "title", "abstract", "content_hash").iter_rows(named=True)
    todo = [r for r in rows if done.get(r["paper_id"]) != r["content_hash"]]
    skipped = papers.height - len(todo)
    return (todo[:limit] if limit else todo), skipped


def enrich_rules(papers: pl.DataFrame, *, batch: int = 5000, limit: int | None = None, redo: bool = False,
                 root: Path | None = None, progress: Callable[[str], None] = lambda m: None) -> EnrichReport:
    todo, skipped = _pending(papers, "rules", "rules-v1", root, limit, redo)
    rep = EnrichReport(todo=len(todo), skipped=skipped)
    for i in range(0, len(todo), batch):
        rows = [_record(r["paper_id"], r["content_hash"], extract_rules(r["title"], r["abstract"]), "rules", "rules-v1")
                for r in todo[i:i + batch]]
        rep.shards.append(str(_write_shard("rules", rows, root)))
        rep.done += len(rows)
        progress(f"rules: {rep.done}/{rep.todo}")
    return rep


# ---- LLM extractor -----------------------------------------------------------------------------------------


class _RateLimiter:
    def __init__(self, per_minute: float):
        self.gap = 60.0 / per_minute if per_minute > 0 else 0.0
        self._next = 0.0
        self._lock = asyncio.Lock()

    async def wait(self) -> None:
        async with self._lock:
            now = time.monotonic()
            at = max(now, self._next)
            self._next = at + self.gap
        if at > now:
            await asyncio.sleep(at - now)


def _prompt(title: str, abstract: str) -> str:
    return f"Title: {title}\n\nAbstract: {abstract}"


async def _enrich_llm(todo: list[dict], backend, model_ref, rep: EnrichReport, *, concurrency: int, rpm: float, retries: int,
                      flush_every: int, root: Path | None, progress: Callable[[str], None]) -> None:
    sem = asyncio.Semaphore(concurrency)
    limiter = _RateLimiter(rpm)
    buf: list[dict] = []
    fail_path = (root or enriched_dir()) / "failures.jsonl"
    flush_lock = asyncio.Lock()
    model_name = f"{model_ref.provider}/{model_ref.id}"

    async def flush(force: bool = False) -> None:
        async with flush_lock:
            if buf and (force or len(buf) >= flush_every):
                rows = buf[:]
                buf.clear()
                rep.shards.append(str(_write_shard("llm", rows, root)))  # the checkpoint: finished papers are never redone

    async def one(r: dict) -> None:
        async with sem:
            err = ""
            for attempt in range(retries + 1):
                await limiter.wait()
                try:
                    data, meta = await asyncio.to_thread(backend.complete_json, "enricher", _prompt(r["title"], r["abstract"]), PaperFacts, model_ref)
                    facts = PaperFacts.model_validate(data)
                    buf.append(_record(r["paper_id"], r["content_hash"], facts, "llm", model_name, {"backend": meta.backend, "cost_usd": meta.cost_usd}))
                    rep.done += 1
                    break
                except Exception as e:  # noqa: BLE001 - any failure is recorded and retried
                    err = f"{type(e).__name__}: {e}"[:400]
                    if attempt < retries:
                        await asyncio.sleep(min(60, 2 ** attempt * 2))
            else:
                rep.failed += 1
                fail_path.parent.mkdir(parents=True, exist_ok=True)
                with fail_path.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps({"paper_id": r["paper_id"], "error": err, "at": _now(), "model": model_name}) + "\n")
        progress(f"llm: {rep.done} done, {rep.failed} failed of {rep.todo}")
        await flush()

    await asyncio.gather(*(one(r) for r in todo))
    await flush(force=True)


def enrich_llm(papers: pl.DataFrame, *, backend=None, model_ref=None, concurrency: int = 4, rpm: float = 60, retries: int = 2,
               flush_every: int = 100, limit: int | None = None, redo: bool = False, root: Path | None = None,
               progress: Callable[[str], None] = lambda m: None) -> EnrichReport:
    from ..llm.pi import default_backend
    from ..settings import load_settings

    backend = backend or default_backend()
    model_ref = model_ref or load_settings().models.ref("enricher")
    model_name = f"{model_ref.provider}/{model_ref.id}"
    todo, skipped = _pending(papers, "llm", model_name, root, limit, redo)
    rep = EnrichReport(todo=len(todo), skipped=skipped)
    asyncio.run(_enrich_llm(todo, backend, model_ref, rep, concurrency=concurrency, rpm=rpm, retries=retries,
                            flush_every=flush_every, root=root, progress=progress))
    return rep
