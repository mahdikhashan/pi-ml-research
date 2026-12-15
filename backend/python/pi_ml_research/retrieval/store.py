"""Persistent Qdrant collection `research_papers`: one point per paper, one named dense vector per scientific
dimension (abstract, problem, method, experimental, contribution) plus a BM25 sparse vector, with the paper's
metadata as payload. Stable point ids make indexing an upsert; a small SQLite manifest records what has been
indexed (with a hash of what was embedded) so re-runs only touch new or changed papers and an interrupted run
resumes where it stopped.

Storage is Qdrant's embedded local mode under <data>/retrieval/qdrant (no server). Local mode allows one
process at a time: while the app's backend is running it holds the store, so build the index with the backend
stopped, or point PMR_QDRANT_URL at a Qdrant server to share it.
"""
from __future__ import annotations

import atexit
import contextlib
import json
import os
import shutil
import sqlite3
import threading
import warnings
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import polars as pl
from qdrant_client import QdrantClient, models

from ..paths import env
from . import models as emb, server
from .config import COLLECTION, DENSE_FIELDS, EMBED_MODEL, SCHEMA_VERSION, SPARSE, SPARSE_MODEL, point_id, qdrant_path, retrieval_dir
from .corpus import load as load_corpus
from .enrich import load_enriched
from .representations import representation_hash, representations

PAYLOAD_INDEXES = {"year": models.PayloadSchemaType.INTEGER, "venue": models.PayloadSchemaType.KEYWORD,
                   "methods": models.PayloadSchemaType.KEYWORD, "datasets": models.PayloadSchemaType.KEYWORD,
                   "architectures": models.PayloadSchemaType.KEYWORD, "tasks": models.PayloadSchemaType.KEYWORD}
_lock = threading.Lock()
_store: "Store | None" = None


class IndexMismatch(RuntimeError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _managed() -> bool:
    """Whether retrieval goes to the app's own Qdrant server."""
    return not env("QDRANT_URL") and server.installed()


def _state_dir() -> Path:
    """index.json and manifest.sqlite; the app's server has its own, so the embedded store's record stays true."""
    return server.server_dir() if _managed() else retrieval_dir()


class Store:
    def __init__(self, path: Path | None = None, url: str | None = None):
        url = url or env("QDRANT_URL")
        self.managed = not url and path is None and server.installed()
        if self.managed:
            url = server.ensure_running()
        self.path = path or qdrant_path()
        # a server answers an upsert only once it is stored, which can take longer than the client's default
        self.client = QdrantClient(url=url, timeout=120) if url else QdrantClient(path=str(self.path))
        self.local, self.url = not url, url
        state = path.parent if path else _state_dir()  # index.json and manifest.sqlite sit next to the store
        self.meta_path = state / "index.json"
        mf = state / "manifest.sqlite"
        self._db = sqlite3.connect(mf, check_same_thread=False)
        self._db.execute("create table if not exists indexed (paper_id text primary key, hash text not null)")

    # ---- collection ----------------------------------------------------------------------------------------
    def exists(self) -> bool:
        return self.client.collection_exists(COLLECTION)

    def meta(self) -> dict:
        return json.loads(self.meta_path.read_text()) if self.meta_path.exists() else {}

    def _save_meta(self, m: dict) -> None:
        self.meta_path.write_text(json.dumps(m, indent=1))

    def ensure(self, embed_model: str = EMBED_MODEL, recreate: bool = False) -> None:
        dim = emb.dense_dim(embed_model)
        if recreate and self.exists():
            self.client.delete_collection(COLLECTION)
            self._db.execute("delete from indexed")
            self._db.commit()
        if not self.exists():
            self._db.execute("delete from indexed")  # e.g. a switch to a new server: nothing there counts as done
            self._db.commit()
            self.client.create_collection(
                COLLECTION,
                vectors_config={f: models.VectorParams(size=dim, distance=models.Distance.COSINE) for f in DENSE_FIELDS},
                sparse_vectors_config={SPARSE: models.SparseVectorParams(modifier=models.Modifier.IDF)},
            )
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")  # "payload indexes have no effect in local mode"
                for name, schema in PAYLOAD_INDEXES.items():
                    self.client.create_payload_index(COLLECTION, name, schema)
            self._save_meta({"collection": COLLECTION, "embed_model": embed_model, "dim": dim, "sparse_model": SPARSE_MODEL,
                             "schema_version": SCHEMA_VERSION, "fields": list(DENSE_FIELDS), "created_at": _now()})
            return
        m = self.meta()
        if m.get("embed_model") != embed_model:
            raise IndexMismatch(f"the index was built with {m.get('embed_model')} but {embed_model} is configured; "
                                f"re-index with --recreate, or set PMR_EMBED_MODEL={m.get('embed_model')}")

    def count(self) -> int:
        return self.client.count(COLLECTION, exact=True).count if self.exists() else 0

    def coverage(self) -> dict[str, int]:
        """How many papers have a vector under each name (enrichment fills the non-abstract ones)."""
        return {f: self._covered(f) for f in DENSE_FIELDS}

    def _covered(self, f: str) -> int:
        # payload `fields` lists the vector names a point has; count points whose list contains `f`
        return self.client.count(COLLECTION, count_filter=models.Filter(must=[models.FieldCondition(key="fields", match=models.MatchValue(value=f))]), exact=True).count

    def status(self) -> dict:
        m = self.meta()
        return {"indexed": self.count() if self.exists() else 0, "embed_model": m.get("embed_model"), "sparse_model": m.get("sparse_model"),
                "schema_version": m.get("schema_version"), "created_at": m.get("created_at"), "updated_at": m.get("updated_at"),
                "vectors": self.coverage() if self.exists() else {}, "storage": "server" if not self.local else str(self.path)}

    def restore(self, snapshot: Path) -> None:
        """Load a Qdrant snapshot of the collection into the app's server, replacing what is there. A manifest.sqlite
        next to the snapshot is taken over too, so `corpus index` knows those papers are done."""
        if not self.managed:
            raise RuntimeError("restore loads into the app's own server: run `pi-ml-research corpus server install` "
                               "and unset PMR_QDRANT_URL")
        snapshot = snapshot.resolve()
        # Qdrant only reads files inside its snapshots folder; a hard link puts it there without a second copy
        staged = server.server_dir() / "snapshots" / f"restore-{snapshot.name}"
        staged.parent.mkdir(parents=True, exist_ok=True)
        staged.unlink(missing_ok=True)
        try:
            os.link(snapshot, staged)
        except OSError:  # another disk
            shutil.copy(snapshot, staged)
        try:  # loading a full corpus takes minutes
            QdrantClient(url=self.url, timeout=3600).recover_snapshot(COLLECTION, location=staged.as_uri(), wait=True)
        finally:
            staged.unlink(missing_ok=True)
        sample, _ = self.client.scroll(COLLECTION, limit=1, with_payload=True, with_vectors=False)
        if not sample:
            raise RuntimeError(f"{snapshot.name} holds no papers")
        model = sample[0].payload.get("embed_model") or EMBED_MODEL
        self._db.execute("delete from indexed")
        manifest = snapshot.with_name("manifest.sqlite")
        if manifest.exists():
            with contextlib.closing(sqlite3.connect(f"{manifest.as_uri()}?mode=ro", uri=True)) as src:
                self._db.executemany("insert into indexed values (?, ?)", src.execute("select paper_id, hash from indexed"))
        self._db.commit()
        self._save_meta({"collection": COLLECTION, "embed_model": model, "dim": emb.dense_dim(model), "sparse_model": SPARSE_MODEL,
                         "schema_version": SCHEMA_VERSION, "fields": list(DENSE_FIELDS), "updated_at": _now(), "indexed": self.count()})

    # ---- manifest ------------------------------------------------------------------------------------------
    def _manifest(self) -> dict[str, str]:
        return dict(self._db.execute("select paper_id, hash from indexed").fetchall())

    def _mark(self, rows: list[tuple[str, str]]) -> None:
        self._db.executemany("insert or replace into indexed values (?, ?)", rows)
        self._db.commit()

    # ---- indexing ------------------------------------------------------------------------------------------
    def index(self, papers: pl.DataFrame, enriched: pl.DataFrame | None = None, *, embed_model: str = EMBED_MODEL, batch: int = 128,
              limit: int | None = None, recreate: bool = False, progress: Callable[[str], None] = lambda m: None) -> "IndexReport":
        self.ensure(embed_model, recreate)
        facts: dict[str, dict] = {}
        if enriched is not None and enriched.height:
            facts = {r["paper_id"]: r for r in enriched.iter_rows(named=True)}
        done = self._manifest()
        rep = IndexReport()
        todo = []
        for p in papers.iter_rows(named=True):
            f = facts.get(p["paper_id"])
            reps = representations(p, f)
            h = representation_hash(reps, embed_model)
            if done.get(p["paper_id"]) == h:
                rep.skipped += 1
                continue
            todo.append((p, f, reps, h))
        if limit:
            todo = todo[:limit]
        rep.todo = len(todo)
        for i in range(0, len(todo), batch):
            chunk = todo[i:i + batch]
            vecs: dict[str, dict[int, list[float]]] = {}
            for field_name in DENSE_FIELDS:
                idx = [j for j, (_, _, reps, _) in enumerate(chunk) if field_name in reps]
                if idx:
                    arr = emb.embed_passages([chunk[j][2][field_name] for j in idx], embed_model)
                    vecs[field_name] = {j: arr[n].tolist() for n, j in enumerate(idx)}
            sp = emb.sparse_passages([chunk[j][2]["abstract"] for j in range(len(chunk))])
            points = []
            for j, (p, f, reps, h) in enumerate(chunk):
                vector = {fn: vecs[fn][j] for fn in vecs if j in vecs[fn]}
                vector[SPARSE] = models.SparseVector(indices=sp[j][0], values=sp[j][1])
                payload = {
                    "paper_id": p["paper_id"], "title": p["title"], "abstract": p["abstract"], "authors": p["authors"], "venue": p["venue"],
                    "year": p["year"], "source": p["source"], "content_hash": p["content_hash"], "fields": sorted(k for k in vector if k != SPARSE),
                    "embed_model": embed_model, "indexed_at": _now(),
                }
                if f:
                    for k in ("research_problem", "domains", "tasks", "methods", "architectures", "datasets", "metrics", "experimental_setup", "contributions"):
                        payload[k] = f.get(k)
                    payload["enrichment"] = {"extractor": f.get("extractor"), "model": f.get("model"), "schema_version": f.get("schema_version"),
                                             "extracted_at": f.get("extracted_at"), "confidence": f.get("confidence")}
                points.append(models.PointStruct(id=point_id(p["paper_id"]), vector=vector, payload=payload))
            self.client.upsert(COLLECTION, points=points, wait=True)
            self._mark([(c[0]["paper_id"], c[3]) for c in chunk])  # the checkpoint
            rep.indexed += len(chunk)
            progress(f"indexed {rep.indexed}/{rep.todo}")
        m = self.meta()
        m.update(updated_at=_now(), indexed=self.count())
        self._save_meta(m)
        return rep


@dataclass
class IndexReport:
    todo: int = 0
    indexed: int = 0
    skipped: int = 0
    extra: dict = field(default_factory=dict)

    def as_dict(self) -> dict:
        return {"todo": self.todo, "indexed": self.indexed, "skipped": self.skipped}


def get_store() -> Store:
    """The process-wide store (embedded Qdrant allows one client per path)."""
    global _store
    with _lock:
        if _store is not None and _store.managed:
            server.ensure_running()  # restart it if the process that started it has gone
        if _store is None:
            _store = Store()
            atexit.register(_close_at_exit, _store)  # close while imports still work (avoids a noisy shutdown traceback)
        return _store


def _close_at_exit(store: "Store") -> None:
    try:
        store.client.close()
    except Exception:  # noqa: BLE001 - shutting down; nothing to do
        pass


def index_corpus(*, enrich: str | None = "auto", sample: int | None = None, seed: int = 0, **kw) -> IndexReport:
    """Index the processed corpus, joined with the latest enrichment (`enrich`: 'llm' | 'rules' | 'auto' = llm,
    else rules, else none | None); `sample` indexes a random subset."""
    papers = load_corpus()
    if sample and sample < papers.height:  # a reproducible random subset, for trying the engine on a laptop
        papers = papers.sample(sample, seed=seed)
    enriched = None
    if enrich:
        order = ["llm", "rules"] if enrich == "auto" else [enrich]
        frames = [load_enriched(e) for e in order]
        frames = [f for f in frames if f.height]
        if frames:
            # an LLM record wins over a rules record for the same paper
            enriched = pl.concat(frames, how="diagonal_relaxed").unique("paper_id", keep="first", maintain_order=True)
    return get_store().index(papers, enriched, **kw)


def release() -> None:
    """Close the embedded store so another process (the CLI indexer) can open it; the next search reopens it."""
    global _store
    with _lock:
        if _store is not None:
            _store.client.close()
            _store._db.close()
            _store = None
    from . import search

    search._retriever = None


def quick_status() -> dict:
    """Index state without opening Qdrant when nothing is indexed (and without taking the local-mode lock)."""
    meta = _state_dir() / "index.json"
    if not meta.exists():
        return {"ready": False, "indexed": 0, "message": "no literature index yet; see docs/retrieval.md"}
    return {"ready": True, **get_store().status()}
