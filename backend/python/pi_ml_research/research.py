"""A research: a workspace over a set of papers with its own ledger, index, analysis and chat.

State on disk (researches/<slug>/):
    research.json        metadata (name, origin: whole_graph | data | empty)
    ledger.jsonl         append-only events; the source of truth for graph mutations. Each event is a
                         step of the research's trajectory (a commit DAG with branches; trajectory.py)
    branches.json, HEAD, forks.json, annotations.jsonl   trajectory registry, see trajectory.py
    state.json           derived working state at the checked-out tip (papers in order, removed, aliases,
                         user questions and methods, per-paper overlay)
    analysis.json        questions + answers from the last analysis
    opportunities.jsonl  saved opportunities
    index/index.bin      Rust index snapshot (rebuilt from ledger + library when missing or stale)
    views/*.jsonl, q/*.md, llms.txt   agent-readable materialised views (written debounced)
"""
from __future__ import annotations

import json
import logging
import random
import threading
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import pi_ml_research_index
import numpy as np

from . import journal, library, trajectory
from .live import bus
from .paths import researches_dir, safe_name, slugify
from .schema import DATASET_ROLE_EDGE, METHOD_ROLE_EDGE, Answer, Opportunity, Paper, Question, Research
from .sources import neurips_corpus

log = logging.getLogger(__name__)
# Bump when what goes into the index changes (_paper_ops, the vectors), so saved ones are rebuilt.
INDEX_LAYOUT = 1
REBUILD_BATCH = 100_000  # operations handed to the index at once

MAPS = {"topic": "paper", "problem": "problem", "method": "method_text"}  # map name -> vector field
LINEAGE_KINDS = ["introduces", "uses", "extends", "compares", "originates_in", "evaluates_on", "cites"]


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def method_node(key: str) -> str:
    return f"m:{key}"


def dataset_node(key: str) -> str:
    return f"d:{key}"


def task_node(key: str) -> str:
    return f"t:{key}"


def question_node(qid: str) -> str:
    return f"q:{qid}"


class Workspace:
    def __init__(self, slug: str):
        self.slug = slug
        self.dir: Path = researches_dir() / slug
        self.lock = threading.RLock()
        self.meta = Research.model_validate_json((self.dir / "research.json").read_text())
        st = self._read_json("state.json", {})
        self.papers: list[str] = st.get("papers", [])
        self.removed: set[str] = set(st.get("removed", []))
        self.aliases: dict[str, str] = st.get("aliases", {})
        self.overlay: dict[str, dict] = st.get("overlay", {})
        self.methods: dict[str, dict] = st.get("methods", {})  # user methods (method_added steps), by key
        self.datasets: dict[str, dict] = st.get("datasets", {})  # user datasets (dataset_added steps), by key
        self.evals: dict[str, dict] = st.get("evals", {})  # user evals (eval_added steps), by key
        self.index_rev: int = st.get("index_rev", -1)
        an = self._read_json("analysis.json", {})
        self.questions: dict[str, Question] = {q["id"]: Question.model_validate(q) for q in an.get("questions", [])}
        self.answers: dict[str, Answer] = {a["question_id"]: Answer.model_validate(a) for a in an.get("answers", [])}
        for q in st.get("user_questions", []):
            uq = Question.model_validate(q)
            self.questions[uq.id] = uq
        self.analysis_meta: dict = an.get("meta", {})
        self.opportunities: list[Opportunity] = []
        op = self.dir / "opportunities.jsonl"
        if op.exists():
            self.opportunities = [Opportunity.model_validate_json(line) for line in op.read_text().splitlines() if line.strip()]
        self._views_timer: threading.Timer | None = None
        self.traj = trajectory.Trajectory(self)
        self.index = self._open_index()

    # ---- creation ---------------------------------------------------------------------------

    @staticmethod
    def create(name: str, origin: str, data_source: str | None = None, description: str = "") -> "Workspace":
        base = slugify(name)
        slug, i = base, 2
        while (researches_dir() / slug).exists():
            slug, i = f"{base}-{i}", i + 1
        d = researches_dir() / slug
        for sub in ("views", "q", "index", "chat", "attachments"):
            (d / sub).mkdir(parents=True, exist_ok=True)
        meta = Research(slug=slug, name=name, origin=origin, data_source=data_source, created_at=now(), description=description)
        (d / "research.json").write_text(meta.model_dump_json(indent=2))
        root = trajectory.step_line("research_created", meta.model_dump(), branch="main", parents=[],
                                    author=trajectory.current_author(), title=f"Created research {name}")
        (d / "ledger.jsonl").write_text(json.dumps(root) + "\n")
        (d / "state.json").write_text(json.dumps({"papers": [], "removed": [], "aliases": {}, "overlay": {}}))
        return get_workspace(slug)  # one shared instance per research

    # ---- persistence ------------------------------------------------------------------------

    def _read_json(self, name: str, default):
        p = self.dir / name
        return json.loads(p.read_text()) if p.exists() else default

    def _ledger(self, event: dict, **kw) -> dict:
        """Record an event as a step on the checked-out branch (see trajectory.py)."""
        return self.traj.append(event, **kw)

    def user_questions(self) -> dict[str, Question]:
        return {qid: q for qid, q in self.questions.items() if q.origin == "user"}

    def state(self) -> dict:
        """The derived state in the trajectory's shape (what a fold of the steps gives), without opportunities."""
        return {"papers": list(self.papers), "removed": sorted(self.removed), "aliases": dict(self.aliases),
                "questions": {qid: {"id": q.id, "question": q.question, "label": q.label, "paper_ids": list(q.paper_ids),
                                    "origin": "user"} for qid, q in self.user_questions().items()},
                "methods": json.loads(json.dumps(self.methods)), "datasets": json.loads(json.dumps(self.datasets)),
                "evals": json.loads(json.dumps(self.evals))}

    def save_state(self) -> None:
        with self.lock:
            st = {"papers": self.papers, "removed": sorted(self.removed), "aliases": self.aliases,
                  "user_questions": [q.model_dump() for q in self.user_questions().values()],
                  "methods": self.methods, "datasets": self.datasets, "evals": self.evals,
                  "overlay": self.overlay, "index_rev": self.index.rev}
            tmp = self.dir / "state.json.tmp"
            tmp.write_text(json.dumps(st))
            tmp.replace(self.dir / "state.json")
            self._save_index()
            self.index_rev = self.index.rev

    def save_analysis(self) -> None:
        with self.lock:
            data = {"meta": self.analysis_meta,
                    "questions": [q.model_dump() for q in self.questions.values() if q.origin == "analysis"],
                    "answers": [a.model_dump() for qid, a in self.answers.items() if not qid.startswith("nq")]}
            (self.dir / "analysis.json").write_text(json.dumps(data))

    # ---- index --------------------------------------------------------------------------------

    def _corpus_files(self) -> list[int]:
        """For a corpus research: which corpus files the index could have been built from."""
        if self.meta.data_source != neurips_corpus.NAME:
            return []
        files = [neurips_corpus.corpus_dir() / f for f in (*neurips_corpus.FILES, "embeddings.npz")]
        return [f.stat().st_mtime_ns if f.exists() else 0 for f in files]

    def _open_index(self):
        """The saved index if it still describes this research, else one rebuilt from the records and saved.
        Saved means a snapshot plus the changes journalled since it was written."""
        snap = self.dir / "index" / "index.bin"
        self._indexed: dict[str, int] = {}  # paper id -> version of its record that was indexed
        self._pending: list[tuple] = []  # changes since the last save
        self._snapshot_due = False
        if snap.exists() and (snap.parent / "meta.json").exists():  # without it, saved by an older version
            try:
                meta = json.loads((snap.parent / "meta.json").read_text(encoding="utf-8"))
                if meta["layout"] == INDEX_LAYOUT and meta.get("corpus") == self._corpus_files():
                    idx = pi_ml_research_index.Index.load(str(snap))
                    records = meta["records"]
                    for kind, key, data in journal.read(snap.parent):
                        if kind == "ops":
                            idx.apply(data.decode())
                        elif kind == "vector":
                            field, pid = key.split("\0", 1)
                            idx.set_vector(field, pid, np.frombuffer(data, dtype=np.float32).tolist())
                        else:
                            records[key] = int(data)
                    if idx.rev == self.index_rev and all(library.record_stamp(p) == t for p, t in records.items()):
                        self._indexed = records
                        return idx
            except (OSError, KeyError, ValueError) as e:
                log.warning("index of %s could not be loaded, rebuilding: %s", self.slug, e)
        self.index = self.rebuild_index()
        self.save_state()
        return self.index

    def _save_index(self) -> None:
        """Journal what changed; write the whole index when it was rebuilt or the journal has grown long."""
        folder = self.dir / "index"
        nodes = self.index.size()[0]
        if not self._snapshot_due and (folder / "index.bin").exists() and journal.length(folder) < max(200, nodes // 20):
            journal.append(folder, self._pending)
        else:
            self.index.save(str(folder / "index.bin"))
            (folder / "meta.json").write_text(json.dumps({"layout": INDEX_LAYOUT, "corpus": self._corpus_files(), "records": self._indexed}))
            journal.clear(folder)
            self._snapshot_due = False
        self._pending = []

    def _vector(self, field: str, key: str, vec: np.ndarray) -> None:
        self.index.set_vector(field, key, vec.tolist())
        if not self._snapshot_due:
            self._pending.append(("vector", f"{field}\0{key}", np.asarray(vec, dtype=np.float32).tobytes()))

    def rebuild_index(self):
        """Rebuild the Rust index from the ledger-derived state and the library. The revision keeps
        increasing across rebuilds (checkout, merge), so clients always see a new one."""
        old = getattr(self, "index", None)
        last_rev = max(old.rev if old is not None else -1, self.index_rev)
        self.index = pi_ml_research_index.Index()
        corpus = self.meta.data_source == neurips_corpus.NAME
        if corpus and neurips_corpus.is_downloaded():
            self._load_corpus_into_index()
        batch: list[dict] = []
        members = set(self.papers)
        self._indexed = {}
        self._snapshot_due, self._pending = True, []  # a rebuilt index is written whole, not journalled
        for pid in self.papers:
            if corpus and pid in neurips_corpus.papers():
                continue
            p = library.get_paper(pid)
            if p is None:
                continue
            self._indexed[pid] = library.record_stamp(pid)
            batch += self._paper_ops(p, members)
            self._set_paper_vectors(p)
            self._set_entity_vectors(p)
            if len(batch) >= REBUILD_BATCH:  # keeps the memory of a very large rebuild bounded
                self.index.apply(json.dumps(self._stamp(batch)))
                batch = []
        batch += self._question_ops()
        for m in self.methods.values():
            batch += self._user_method_ops(m)
        for d in self.datasets.values():
            batch += self._user_dataset_ops(d)
        for e in self.evals.values():
            batch += self._user_eval_ops(e)
        batch += [{"op": "remove_node", "id": i} for i in self.removed]
        self.index.apply(json.dumps(self._stamp(batch)))
        self._snapshot_due = True
        if last_rev >= self.index.rev:
            self.index.rev = last_rev + 1
        return self.index

    # ---- node timestamps & history ------------------------------------------------------------

    def _timestamp_map(self) -> dict[str, dict]:
        """Per-node timestamps derived from the checked-out branch's ledger history:
        `added_at` / `added_by` / `added_step` (the first step that introduced the node) and
        `updated_at` (the latest step touching it). Deterministic across checkouts and rebuilds."""
        key = (len(self.traj.steps), self.traj.tip)
        cached = getattr(self, "_ts_cache", None)
        if cached and cached[0] == key:
            return cached[1]
        anc = self.traj.ancestors(self.traj.tip)
        out: dict[str, dict] = {}
        fold = trajectory._Fold()

        def touch(nid: str | None, step: dict, introduce: bool = False) -> None:
            if not nid or not isinstance(nid, str):
                return
            rec = out.setdefault(nid, {})
            at = step.get("at") or ""
            if at and (not rec.get("updated_at") or at >= rec["updated_at"]):
                rec["updated_at"] = at
            if introduce and "added_at" not in rec:
                rec["added_at"] = at or None
                rec["added_by"] = step.get("author")
                rec["added_step"] = step["id"]

        for s in self.traj.steps:
            if s["id"] not in anc:
                continue
            kind, p = s["kind"], s.get("payload") or {}
            if kind == "paper_added":
                touch(p.get("id"), s, introduce=True)
            elif kind == "corpus_loaded":
                # Papers the corpus introduced at this step (not every paper the research holds now).
                before = set(fold.members)
                fold.apply(s)
                for pid in fold.members - before:
                    touch(pid, s, introduce=True)
            elif kind == "question_asked" and p.get("question_id"):
                touch(f"q:{p['question_id']}", s, introduce=True)
                for pid in p.get("paper_ids") or []:
                    touch(pid, s)
            elif kind == "method_added" and p.get("key"):
                touch(f"m:{p['key']}", s, introduce=True)
            elif kind == "dataset_added" and p.get("key"):
                touch(f"d:{p['key']}", s, introduce=True)
            elif kind == "eval_added" and p.get("key"):
                touch(f"t:{p['key']}", s, introduce=True)
            elif kind in ("node_removed", "node_restored"):
                touch(p.get("id"), s)
            elif kind == "entity_linked":
                touch(p.get("alias"), s)
                touch(p.get("target"), s)
            if kind in ("paper_added", "node_removed", "node_restored", "question_asked", "method_added", "dataset_added", "eval_added", "fork"):
                fold.apply(s)
        analysis_at = (self.analysis_meta or {}).get("at")
        if analysis_at:
            for qid, q in self.questions.items():
                if q.origin == "analysis":
                    rec = out.setdefault(question_node(qid), {})
                    rec.setdefault("added_at", analysis_at)
                    rec.setdefault("updated_at", analysis_at)
                    rec.setdefault("added_by", "pipeline")
        self._ts_cache = (key, out)
        return out

    def _stamp(self, ops: list[dict]) -> list[dict]:
        """Merge ledger-derived `added_at` / `added_by` / `added_step` / `updated_at` into upsert attrs."""
        ts = self._timestamp_map()
        for op in ops:
            if op.get("op") == "upsert_node":
                extra = ts.get(op["id"])
                if extra:
                    attrs = dict(op.get("attrs") or {})
                    for k, v in extra.items():
                        if v is not None and k not in attrs:
                            attrs[k] = v
                    op["attrs"] = attrs
        return ops

    def node_history(self, node_id: str, limit: int = 20) -> list[dict]:
        """The trajectory steps (newest first) that introduced, changed, removed or restored a node."""
        anc = self.traj.ancestors(self.traj.tip)
        fold = trajectory._Fold()
        hits: list[dict] = []
        for s in self.traj.steps:
            kind, p = s["kind"], s.get("payload") or {}
            ids = {p.get("id"), f"q:{p['question_id']}" if p.get("question_id") else None,
                   f"m:{p['key']}" if p.get("key") and kind == "method_added" else None,
                   f"d:{p['key']}" if p.get("key") and kind == "dataset_added" else None,
                   f"t:{p['key']}" if p.get("key") and kind == "eval_added" else None, p.get("alias"), p.get("target")}
            if kind == "corpus_loaded":
                before = set(fold.members)
                fold.apply(s)
                ids |= fold.members - before
            if node_id in ids and s["id"] in anc:
                hits.append({"step_id": s["id"], "at": s["at"], "author": s["author"], "kind": s["kind"],
                             "branch": s["branch"], "title": s.get("title") or s["kind"]})
            if kind in ("paper_added", "node_removed", "node_restored", "question_asked", "method_added", "dataset_added", "eval_added", "fork"):
                fold.apply(s)
        return list(reversed(hits))[:limit]

    def _label_of(self, nid: str) -> str:
        n = self.index.get_node(nid)
        if n:
            return json.loads(n)["label"]
        if nid.startswith("q:"):
            q = self.all_questions().get(nid[2:])
            return q.label if q else nid
        p = library.get_paper(nid) if not nid.startswith(("m:", "d:", "t:", "q:")) else None
        return p.title if p else nid

    def recent_changes(self, limit: int = 30, kind: str | None = None) -> list[dict]:
        """Recent trajectory changes on the checked-out branch, newest first, with resolved node labels.
        `kind` filters to a group: papers | methods | questions | opportunities | analysis."""
        groups = {
            "papers": {"paper_added", "node_removed", "node_restored", "corpus_loaded"},
            "methods": {"method_added", "dataset_added", "eval_added", "entity_linked"},
            "questions": {"question_asked"},
            "opportunities": {"opportunity_saved"},
            "analysis": {"analysis_completed"},
        }
        want = groups.get(kind) if kind else None
        anc = self.traj.ancestors(self.traj.tip)
        out: list[dict] = []
        for s in reversed(self.traj.steps):
            if s["id"] not in anc:
                continue
            skind, p = s["kind"], s.get("payload") or {}
            if want and skind not in want:
                continue
            if kind == "papers" and skind in ("node_removed", "node_restored") and str(p.get("id", "")).startswith(("m:", "d:", "t:", "q:")):
                continue
            base = {"step_id": s["id"], "at": s["at"], "author": s["author"], "kind": skind,
                    "branch": s["branch"], "title": s.get("title") or skind.replace("_", " ")}
            ids: list[str] = []
            if skind in ("paper_added", "node_removed", "node_restored"):
                ids = [p["id"]] if p.get("id") else []
            elif skind == "question_asked":
                ids = ([f"q:{p['question_id']}"] if p.get("question_id") else []) + list(p.get("paper_ids") or [])
            elif skind == "method_added":
                ids = ([f"m:{p['key']}"] if p.get("key") else []) + list(p.get("builds_on") or [])
            elif skind == "dataset_added":
                ids = ([f"d:{p['key']}"] if p.get("key") else []) + list(p.get("used_by") or [])
            elif skind == "eval_added":
                ids = ([f"t:{p['key']}"] if p.get("key") else []) + list(p.get("datasets") or []) + list(p.get("evaluates") or [])
            elif skind == "entity_linked":
                ids = [x for x in (p.get("alias"), p.get("target")) if x]
            elif skind == "opportunity_saved":
                opp = next((o for o in self.opportunities if o.id == p.get("id")), None)
                base["opportunity"] = {"id": p.get("id"), "title": opp.title if opp else p.get("id")}
            elif skind == "corpus_loaded":
                base["count"] = p.get("papers")
            elif skind == "analysis_completed":
                base["nodes"] = [{"id": question_node(q.id), "kind": "question", "label": q.label}
                                 for q in self.questions.values() if q.origin == "analysis"][:10]
                out.append(base)
                if len(out) >= limit:
                    break
                continue
            if skind != "analysis_completed":
                base["nodes"] = [{"id": nid, "kind": (json.loads(self.index.get_node(nid))["kind"] if self.index.get_node(nid)
                                                    else nid.split(":", 1)[0] if ":" in nid else "paper"),
                                  "label": self._label_of(nid)} for nid in ids if isinstance(nid, str) and nid][:12]
            out.append(base)
            if len(out) >= limit:
                break
        return out

    def _load_corpus_into_index(self) -> None:
        cps = neurips_corpus.papers()
        ops: list[dict] = []
        for p in cps.values():
            ops.append({"op": "upsert_node", "id": p.id, "kind": "paper", "label": p.title,
                        "attrs": {"year": p.year, "paper_type": p.paper_type, "origin": "corpus"}})
            ops.append({"op": "set_text", "id": p.id, "text": self._paper_text(p)})
        self.index.apply(json.dumps(self._stamp(ops)))
        emb = corpus_embeddings()
        if emb:
            ids = emb["ids"]
            for field in ("paper", "problem", "method_text"):
                mat = emb.get(field)
                if mat is None:
                    continue
                for i, pid in enumerate(ids):
                    self.index.set_vector(field, pid, mat[i].tolist())

    @staticmethod
    def _paper_text(p: Paper) -> str:
        return " ".join(filter(None, [p.title, p.title, " ".join(p.keywords), p.summary, p.problem_statement,
                                      p.methodology, " ".join(m.name for m in p.methods),
                                      " ".join(d.name for d in p.datasets)]))

    def canon(self, node_id: str) -> str:
        seen = set()
        while node_id in self.aliases and node_id not in seen:
            seen.add(node_id)
            node_id = self.aliases[node_id]
        return node_id

    def _paper_ops(self, p: Paper, members: set[str] | None = None) -> list[dict]:
        ops: list[dict] = [
            {"op": "upsert_node", "id": p.id, "kind": "paper", "label": p.title,
             "attrs": {"year": p.year, "paper_type": p.paper_type, "origin": p.origin}},
            {"op": "set_text", "id": p.id, "text": self._paper_text(p)},
        ]
        for m in p.methods:
            nid = self.canon(method_node(m.key))
            ops += [{"op": "upsert_node", "id": nid, "kind": "method", "label": m.name,
                     "attrs": {"description": m.description[:400]}},
                    {"op": "set_text", "id": nid, "text": f"{m.name} {' '.join(m.aliases)} {m.description}"},
                    {"op": "add_edge", "src": p.id, "dst": nid, "kind": METHOD_ROLE_EDGE[m.role]}]
            if m.role == "introduced":
                ops.append({"op": "add_edge", "src": nid, "dst": p.id, "kind": "originates_in"})
            elif m.source and m.source.ref_id and m.source.ref_id != p.id:
                ops += [{"op": "upsert_node", "id": m.source.ref_id, "kind": "ref", "label": m.source.title or m.source.ref_id,
                         "attrs": {"year": m.source.year}},
                        {"op": "add_edge", "src": nid, "dst": m.source.ref_id, "kind": "originates_in"}]
        for d in p.datasets:
            nid = self.canon(dataset_node(d.key))
            ops += [{"op": "upsert_node", "id": nid, "kind": "dataset", "label": d.name,
                     "attrs": {"description": d.description[:400]}},
                    {"op": "set_text", "id": nid, "text": f"{d.name} {d.description}"},
                    {"op": "add_edge", "src": p.id, "dst": nid, "kind": DATASET_ROLE_EDGE[d.role]}]
            if d.role == "introduced":
                ops.append({"op": "add_edge", "src": nid, "dst": p.id, "kind": "originates_in"})
            elif d.source and d.source.ref_id and d.source.ref_id != p.id:
                ops += [{"op": "upsert_node", "id": d.source.ref_id, "kind": "ref", "label": d.source.title or d.source.ref_id,
                         "attrs": {"year": d.source.year}},
                        {"op": "add_edge", "src": nid, "dst": d.source.ref_id, "kind": "originates_in"}]
        for t in p.tasks:
            ops += [{"op": "upsert_node", "id": task_node(t), "kind": "task", "label": t.replace("-", " ")},
                    {"op": "add_edge", "src": p.id, "dst": task_node(t), "kind": "addresses"}]
        # citations among papers of this research, both directions
        if members is None:
            members = set(self.papers) | {p.id}
        for r in p.references:
            if r.ref_id and r.ref_id in members and r.ref_id != p.id:
                ops.append({"op": "add_edge", "src": p.id, "dst": r.ref_id, "kind": "cites"})
        for other in sorted(library.citing(p.id) & members):
            if other != p.id and not other.startswith("p"):
                ops.append({"op": "add_edge", "src": other, "dst": p.id, "kind": "cites"})
        return ops

    def _set_paper_vectors(self, p: Paper) -> None:
        emb = library.load_embeddings(p.id)
        if not emb:
            return
        for field in MAPS.values():
            if field in emb:
                self._vector(field, p.id, emb[field])

    def _set_entity_vectors(self, p: Paper) -> None:
        emb = library.load_embeddings(p.id)
        if not emb:
            return
        for kind, items, mk in (("method", p.methods, method_node), ("dataset", p.datasets, dataset_node)):
            mat = emb.get(f"{kind}s")
            if mat is None:
                continue
            for i, it in enumerate(items):
                if i < len(mat):
                    self._vector("entity", self.canon(mk(it.key)), mat[i])

    def _question_ops(self) -> list[dict]:
        ops = []
        members = set(self.papers)  # after a checkout, analysis questions may name papers this state lacks
        for q in self.all_questions().values():
            nid = question_node(q.id)
            ops.append({"op": "upsert_node", "id": nid, "kind": "question", "label": q.label,
                        "attrs": {"n_papers": q.n_papers, "status": q.status, "origin": q.origin}})
            ops += [{"op": "add_edge", "src": pid, "dst": nid, "kind": "asks"} for pid in q.paper_ids if pid in members]
        return ops

    @staticmethod
    def _user_method_ops(m: dict) -> list[dict]:
        """A researcher's own method: a node (origin "user", visible on its own) with `extends` (basis
        method) or `cites` (basis citation) edges to what it builds on."""
        nid = method_node(m["key"])
        ops = [{"op": "upsert_node", "id": nid, "kind": "method", "label": m.get("name") or m["key"],
                "attrs": {"description": (m.get("description") or "")[:400], "formalization": m.get("formalization"),
                          "origin": "user", "basis": m.get("basis") or "method"}},
               {"op": "set_text", "id": nid, "text": f"{m.get('name', '')} {m.get('description') or ''}"}]
        kind = "cites" if m.get("basis") == "citation" else "extends"
        ops += [{"op": "add_edge", "src": nid, "dst": b, "kind": kind} for b in m.get("builds_on") or [] if b != nid]
        return ops

    @staticmethod
    def _user_dataset_ops(d: dict) -> list[dict]:
        """A researcher's own dataset: a node (origin "user") that the methods/papers in `used_by` evaluate on."""
        nid = dataset_node(d["key"])
        ops = [{"op": "upsert_node", "id": nid, "kind": "dataset", "label": d.get("name") or d["key"],
                "attrs": {"description": (d.get("description") or "")[:400], "origin": "user"}},
               {"op": "set_text", "id": nid, "text": f"{d.get('name', '')} {d.get('description') or ''}"}]
        ops += [{"op": "add_edge", "src": u, "dst": nid, "kind": "evaluates_on"} for u in d.get("used_by") or [] if u != nid]
        return ops

    @staticmethod
    def _user_eval_ops(e: dict) -> list[dict]:
        """A researcher's own evaluation: a task node (origin "user") that runs on datasets and scores methods."""
        nid = task_node(e["key"])
        ops = [{"op": "upsert_node", "id": nid, "kind": "task", "label": e.get("name") or e["key"],
                "attrs": {"description": (e.get("description") or "")[:400], "metric": e.get("metric"), "origin": "user",
                          "is_eval": True}},
               {"op": "set_text", "id": nid, "text": f"{e.get('name', '')} {e.get('metric') or ''} {e.get('description') or ''}"}]
        ops += [{"op": "add_edge", "src": nid, "dst": d, "kind": "evaluates_on"} for d in e.get("datasets") or []]
        ops += [{"op": "add_edge", "src": m, "dst": nid, "kind": "addresses"} for m in e.get("evaluates") or [] if m != nid]
        return ops

    # ---- trajectory -----------------------------------------------------------------------------

    def apply_state(self, st: dict) -> bool:
        """Replace the derived state with `st` (a fold of trajectory steps) and rebuild the index.
        Used by checkout, merge and fork. Skips the rebuild when nothing changes."""
        with self.lock:
            mine = self.state()
            if all(st.get(k) == v for k, v in mine.items()):
                return False
            self.papers = list(st["papers"])
            self.removed = set(st["removed"])
            self.aliases = dict(st["aliases"])
            self.questions = {qid: q for qid, q in self.questions.items() if q.origin != "user"}
            for qid, q in st["questions"].items():
                self.questions[qid] = Question(id=qid, question=q.get("question", ""), label=q.get("label", ""),
                                               paper_ids=q.get("paper_ids") or [], origin="user")
            self.methods = json.loads(json.dumps(st["methods"]))
            self.datasets = json.loads(json.dumps(st.get("datasets", {})))
            self.evals = json.loads(json.dumps(st.get("evals", {})))
            self.rebuild_index()
            for pid in self.papers:
                if not self.overlay.get(pid, {}).get("maps") and library.has_paper(pid):
                    self.place(pid)
            self.save_state()
        self.schedule_views()
        bus.publish({"type": "records", "research": self.slug, "reload": True})
        return True

    def add_user_question(self, q: Question, updated: bool = False) -> dict:
        with self.lock:
            self.questions[q.id] = q
            step = self._ledger({"type": "question_asked", "question_id": q.id, "question": q.question,
                                 "label": q.label, "paper_ids": q.paper_ids, **({"updated": True} if updated else {})})
            nid = question_node(q.id)
            self.apply(self._stamp([{"op": "upsert_node", "id": nid, "kind": "question", "label": q.label,
                                     "attrs": {"n_papers": len(q.paper_ids), "status": None, "origin": "user"}},
                                    *[{"op": "add_edge", "src": pid, "dst": nid, "kind": "asks"} for pid in q.paper_ids],
                                    {"op": "restore_node", "id": nid}]))
            self.save_state()
        self.schedule_views()
        bus.publish({"type": "records", "research": self.slug, "questions": True})
        return step

    def add_user_method(self, m: dict) -> dict:
        with self.lock:
            self.methods[m["key"]] = m
            step = self._ledger({"type": "method_added", **m})
            self.apply(self._stamp(self._user_method_ops(m)) + [{"op": "restore_node", "id": method_node(m["key"])}])
            self.save_state()
        self.schedule_views()
        return step

    def add_user_dataset(self, d: dict) -> dict:
        with self.lock:
            self.datasets[d["key"]] = d
            step = self._ledger({"type": "dataset_added", **d})
            self.apply(self._stamp(self._user_dataset_ops(d)) + [{"op": "restore_node", "id": dataset_node(d["key"])}])
            self.save_state()
        self.schedule_views()
        return step

    def add_user_eval(self, e: dict) -> dict:
        with self.lock:
            self.evals[e["key"]] = e
            step = self._ledger({"type": "eval_added", **e})
            self.apply(self._stamp(self._user_eval_ops(e)) + [{"op": "restore_node", "id": task_node(e["key"])}])
            self.save_state()
        self.schedule_views()
        return step

    # ---- mutations ----------------------------------------------------------------------------

    def apply(self, ops: list[dict]) -> dict:
        payload = json.dumps(ops)
        delta = json.loads(self.index.apply(payload))
        self._pending.append(("ops", "", payload.encode()))
        if delta["added_nodes"] or delta["removed_nodes"] or delta["added_edges"] or delta["removed_edges"] or delta["changed_nodes"]:
            bus.publish({"type": "delta", "research": self.slug, "delta": delta})
        return delta

    def add_paper(self, p: Paper, links: dict[str, str] | None = None) -> dict:
        """Merge stage: deterministic ledger append + index update + live delta."""
        with self.lock:
            for alias, target in (links or {}).items():
                if alias != target:
                    self.aliases[alias] = target
                    self._ledger({"type": "entity_linked", "alias": alias, "target": target})
            new = p.id not in self.papers
            if new:
                self.papers.append(p.id)
                self._ledger({"type": "paper_added", "id": p.id})
            elif p.id in self.removed:
                self._ledger({"type": "node_restored", "id": p.id})
            self.removed.discard(p.id)
            self._indexed[p.id] = library.record_stamp(p.id)
            self._pending.append(("record", p.id, str(self._indexed[p.id]).encode()))
            self._set_paper_vectors(p)
            self._set_entity_vectors(p)
            delta = self.apply(self._stamp(self._paper_ops(p)) + [{"op": "restore_node", "id": p.id}])
            self.place(p.id)
            self.save_state()
        self.schedule_views()
        bus.publish({"type": "records", "research": self.slug, "papers": [p.id]})
        return delta

    def remove_node(self, node_id: str) -> dict:
        with self.lock:
            self.removed.add(node_id)
            self._ledger({"type": "node_removed", "id": node_id})
            delta = self.apply([{"op": "remove_node", "id": node_id}])
            self.save_state()
        self.schedule_views()
        return delta

    def restore_node(self, node_id: str) -> dict:
        with self.lock:
            self.removed.discard(node_id)
            self._ledger({"type": "node_restored", "id": node_id})
            delta = self.apply([{"op": "restore_node", "id": node_id}])
            self.save_state()
        self.schedule_views()
        return delta

    def set_questions(self, questions: list[Question], answers: dict[str, Answer], meta: dict) -> None:
        with self.lock:
            old = [qid for qid, q in self.questions.items() if q.origin == "analysis"]
            ops = [{"op": "remove_node", "id": question_node(q)} for q in old]
            self.questions = {qid: q for qid, q in self.questions.items() if q.origin != "analysis"}
            for q in questions:
                self.questions[q.id] = q
            self.answers.update(answers)
            self.analysis_meta = meta
            for pid, ov in self.overlay.items():
                ov["question_ids"] = [x for x in ov.get("question_ids", []) if x.startswith("nq")]
            for q in questions:
                for pid in q.paper_ids:
                    self.overlay.setdefault(pid, {}).setdefault("question_ids", []).append(q.id)
            ops += self._question_ops()
            ops += [{"op": "restore_node", "id": question_node(q.id)} for q in questions]
            self.apply(ops)
            self.save_analysis()
            self.save_state()
            status = trajectory.analysis_status([a.status for qid, a in self.answers.items() if not qid.startswith("nq")])
            self._ledger({"type": "analysis_completed", "questions": len(questions)}, status=status)
        self.schedule_views()
        bus.publish({"type": "records", "research": self.slug, "questions": True})

    def set_maps(self, positions: dict[str, dict[str, list[float]]], categories: dict[str, dict] | None = None) -> None:
        with self.lock:
            for pid, maps in positions.items():
                self.overlay.setdefault(pid, {}).setdefault("maps", {}).update(maps)
            for pid, cat in (categories or {}).items():
                self.overlay.setdefault(pid, {}).update(cat)
            self.save_state()
        bus.publish({"type": "records", "research": self.slug, "maps": True})

    def add_opportunity(self, o: Opportunity) -> Opportunity:
        with self.lock:
            if not o.id:
                o.id = f"op{len(self.opportunities) + 1}-{int(time.time())}"
            o.created_at = o.created_at or now()
            self.opportunities.append(o)
            with (self.dir / "opportunities.jsonl").open("a") as f:
                f.write(o.model_dump_json(by_alias=True) + "\n")
            self._ledger({"type": "opportunity_saved", "id": o.id})
        bus.publish({"type": "records", "research": self.slug, "opportunities": True})
        return o

    def replace_opportunities(self, ops: list[Opportunity]) -> None:
        with self.lock:
            keep = [o for o in self.opportunities if o.from_.get("saved_by") == "chat"]
            self.opportunities = keep
            (self.dir / "opportunities.jsonl").write_text("".join(o.model_dump_json(by_alias=True) + "\n" for o in keep))
        for o in ops:
            self.add_opportunity(o)

    # ---- map placement --------------------------------------------------------------------------

    def place(self, pid: str) -> None:
        """Place a new paper on each map at the similarity-weighted mean of its neighbours, so it
        appears immediately; the next analysis refits the layout."""
        ov = self.overlay.setdefault(pid, {})
        maps = ov.setdefault("maps", {})
        rng = random.Random(pid)
        for name, field in MAPS.items():
            nbrs = [(i, s) for i, s in self.index.knn_id(field, pid, 12, True, "paper") if self.pos(i, name)]
            if nbrs:
                w = np.array([max(s, 0.0) ** 4 + 1e-6 for _, s in nbrs[:6]])
                xy = np.array([self.pos(i, name) for i, _ in nbrs[:6]])
                c = (w[:, None] * xy).sum(0) / w.sum()
                spread = float(np.std(xy)) if len(xy) > 1 else 0.5
                maps[name] = [float(c[0] + rng.uniform(-0.15, 0.15) * spread), float(c[1] + rng.uniform(-0.15, 0.15) * spread)]
            else:
                maps[name] = [rng.uniform(-1, 1), rng.uniform(-1, 1)]
        if not ov.get("category"):
            nbrs = [i for i, _ in self.index.knn_id("paper", pid, 8, True, "paper")]
            cats = Counter(c for c in (self.record_category(i) for i in nbrs) if c)
            if cats:
                ov["category"] = cats.most_common(1)[0][0]

    def pos(self, pid: str, name: str) -> list[float] | None:
        ov = self.overlay.get(pid)
        if ov and name in ov.get("maps", {}):
            return ov["maps"][name]
        if name == "topic" and self.meta.data_source == neurips_corpus.NAME:
            cp = neurips_corpus.papers().get(pid) if neurips_corpus.is_downloaded() else None
            if cp and cp.map_x is not None:
                return [cp.map_x, cp.map_y]
        return None

    def record_category(self, pid: str) -> str | None:
        ov = self.overlay.get(pid, {})
        if ov.get("category"):
            return ov["category"]
        p = library.get_paper(pid) if pid.startswith("p") else None
        return p.category if p else None

    # ---- reads --------------------------------------------------------------------------------

    def all_questions(self) -> dict[str, Question]:
        out = {}
        if self.meta.data_source == neurips_corpus.NAME and neurips_corpus.is_downloaded():
            out.update(neurips_corpus.questions())
        out.update(self.questions)
        return out

    def answer(self, qid: str) -> Answer | None:
        if qid in self.answers:
            return self.answers[qid]
        if qid.startswith("nq") and neurips_corpus.is_downloaded():
            return neurips_corpus.answers().get(qid)
        return None

    def visible_papers(self) -> list[str]:
        return self.index.node_ids("paper", True)

    def record(self, pid: str) -> Paper | None:
        p = library.get_paper(pid)
        if p is None:
            return None
        ov = self.overlay.get(pid, {})
        upd = {}
        if ov.get("maps"):
            upd["maps"] = {**p.maps, **ov["maps"]}
            if "topic" in ov["maps"]:
                upd["map_x"], upd["map_y"] = ov["maps"]["topic"]
        for k in ("category", "group", "category_id", "group_id"):
            if ov.get(k) is not None:
                upd[k] = ov[k]
        if "question_ids" in ov:
            upd["question_ids"] = sorted(set(p.question_ids) | set(ov["question_ids"]))
        return p.model_copy(update=upd) if upd else p

    def page(self, q: str | None, offset: int, limit: int, sort: str | None = None) -> tuple[list[str], int]:
        """(ids, total) of one page of the visible papers, all of them or those matching `q`, best match first."""
        visible = self.visible_papers()
        if q and q.strip():
            members = set(visible)
            visible = [i for i in library.search(q) if i in members]
        if sort == "added":  # most recently added first
            ts = self._timestamp_map()
            visible = sorted(visible, key=lambda i: ts.get(i, {}).get("added_at") or "", reverse=True)
        return visible[offset:offset + limit], len(visible)

    def overview(self, limit: int = 60) -> dict:
        """Clusters of papers (cached until the graph changes)."""
        key = (self.index.rev, limit)
        cached = getattr(self, "_overview", None)
        if not cached or cached[0] != key:
            out = json.loads(self.index.overview(limit))
            for n in out["nodes"]:
                n["label"] = f'{n["label"]} · {n["attrs"]["cluster"]:,} papers'
            self._overview = (key, out)
        return self._overview[1]

    def paper_rows(self, only: list[str] | None = None, ids: list[str] | None = None) -> list[dict]:
        """Rows for the visible papers (or for `ids`, e.g. the papers of a snapshot)."""
        rows = []
        ts = self._timestamp_map()
        ids = self.visible_papers() if ids is None else ids
        if only is not None:
            want = set(only)
            ids = [i for i in ids if i in want]
        for pid in ids:
            p = self.record(pid)
            if p is None:
                continue
            maps = dict(p.maps)
            for name in MAPS:
                if name not in maps:
                    xy = self.pos(pid, name)
                    if xy:
                        maps[name] = xy
            rows.append({
                "id": p.id, "title": p.title, "authors": p.authors[:4], "year": p.year, "paper_type": p.paper_type,
                "category": p.category or "Unsorted", "group": p.group, "origin": p.origin, "maps": maps,
                "summary": p.summary, "keywords": p.keywords[:6], "question_ids": p.question_ids,
                "n_methods": len(p.methods), "n_datasets": len(p.datasets),
                "added_at": ts.get(pid, {}).get("added_at"), "updated_at": ts.get(pid, {}).get("updated_at"),
            })
        return rows

    def question_rows(self) -> list[dict]:
        vis = set(self.visible_papers())
        ts = self._timestamp_map()
        rows = []
        for q in self.all_questions().values():
            pids = [p for p in q.paper_ids if p in vis]
            if not pids and q.origin != "user":
                continue
            xs = [self.pos(p, "problem") or self.pos(p, "topic") for p in pids]
            xs = [x for x in xs if x]
            c = np.mean(np.array(xs), axis=0).tolist() if xs else [q.map_x or 0, q.map_y or 0]
            if q.origin == "corpus" and q.map_x is not None:
                c = [q.map_x, q.map_y]
            rows.append({**q.model_dump(exclude={"paper_ids"}), "paper_ids": pids, "n_papers": len(pids),
                         "map": c, "answered": q.id in self.answers or bool(self.answer(q.id)),
                         "added_at": ts.get(question_node(q.id), {}).get("added_at")})
        rows.sort(key=lambda r: -r["n_papers"])
        return rows

    def entity_digest(self, limit: int = 400) -> str:
        """Compact list of existing method/dataset keys for the extractor."""
        lines = []
        for kind in ("method", "dataset"):
            ids = self.index.node_ids(kind, True)[:limit]
            if ids:
                lines.append(f"{kind}s: " + ", ".join(i.split(":", 1)[1] for i in ids))
        return "\n".join(lines)

    # ---- views (agent-readable mirrors) --------------------------------------------------------

    def schedule_views(self, delay: float = 2.5) -> None:
        if self._views_timer:
            self._views_timer.cancel()
        self._views_timer = threading.Timer(delay, self.write_views)
        self._views_timer.daemon = True
        self._views_timer.start()

    def write_views(self) -> None:
        with self.lock:
            vd = self.dir / "views"
            vd.mkdir(exist_ok=True)
            vis = self.visible_papers()
            extracted = [pid for pid in vis if library.has_paper(pid)]
            with (vd / "papers.jsonl").open("w") as f:
                ts = self._timestamp_map()
                for pid in extracted:
                    r = self.record(pid)
                    if r:
                        extra = ts.get(pid, {})
                        f.write(json.dumps({**r.model_dump(by_alias=True), "added_at": extra.get("added_at"),
                                            "updated_at": extra.get("updated_at")}) + "\n")
            qs = [q for q in self.all_questions().values() if q.origin == "analysis"]
            (vd / "questions.jsonl").write_text("".join(q.model_dump_json() + "\n" for q in qs))
            (vd / "answers.jsonl").write_text("".join(a.model_dump_json() + "\n" for k, a in self.answers.items() if not k.startswith("nq")))
            snap = json.loads(self.index.snapshot())
            (vd / "edges.jsonl").write_text("".join(json.dumps(e) + "\n" for e in snap["edges"]))
            ents = [n for n in snap["nodes"] if n["kind"] in ("method", "dataset", "task")]
            (vd / "entities.jsonl").write_text("".join(json.dumps(n) + "\n" for n in ents))
            cats: dict[str, list[str]] = {}
            for pid in vis:
                c = self.record_category(pid)
                if c:
                    cats.setdefault(c, []).append(pid)
            (vd / "hierarchy.json").write_text(json.dumps({"paper_categories": [
                {"name": c, "n_papers": len(v)} for c, v in sorted(cats.items(), key=lambda x: -len(x[1]))]}, indent=1))
            (vd / "opportunities.jsonl").write_text("".join(o.model_dump_json(by_alias=True) + "\n" for o in self.opportunities))
            (vd / "changes.jsonl").write_text("".join(json.dumps(c) + "\n" for c in self.recent_changes(200)))
            qd = self.dir / "q"
            qd.mkdir(exist_ok=True)
            for q in qs:
                (qd / f"{safe_name(q.id)}.md").write_text(render_question_md(q, self.answers.get(q.id)))
            (self.dir / "llms.txt").write_text(self.llms_txt(extracted, qs))

    def llms_txt(self, pids: list[str], qs: list[Question]) -> str:
        L = [f"# {self.meta.name}", "", f"> Research workspace `{self.slug}` in the pi-ml-research. "
             f"{len(pids)} extracted papers, {len(qs)} research questions, {len(self.opportunities)} opportunities.",
             "", "Files: views/papers.jsonl (paper records with added_at/updated_at), views/questions.jsonl, views/answers.jsonl, "
             "views/entities.jsonl (methods, datasets, tasks, with ledger timestamps in attrs), views/edges.jsonl (graph), "
             "views/opportunities.jsonl, views/changes.jsonl (recent trajectory changes, newest first). "
             "Per-paper Markdown lives in the global library (library/p/<id>.md); per-question Markdown in q/<id>.md.",
             "", "## Papers", ""]
        for pid in pids:
            p = self.record(pid)
            if p:
                L.append(f"- `{p.id}` {p.title} ({p.year or ''}) — {p.paper_type}; {p.summary or ''}")
        if qs:
            L += ["", "## Research questions", ""]
            for q in qs:
                L.append(f"- `{q.id}` {q.label} ({len(q.paper_ids)} papers, {q.status or 'unanswered'}): {q.question}")
        return "\n".join(L) + "\n"


def render_question_md(q: Question, a: Answer | None) -> str:
    L = [f"# {q.label}", "", q.question, "", f"- id: `{q.id}`  papers: {', '.join(f'`{p}`' for p in q.paper_ids)}",
         f"- status: {q.status or 'unanswered'}"]
    if q.approaches:
        L += ["", "## Approaches", ""] + [f"- {x}" for x in q.approaches]
    if a:
        b = a.answer
        L += ["", "## Bottom line", "", b.bottom_line]
        if b.convergence:
            L += ["", "## Convergence", ""]
            for c in b.convergence:
                L.append(f"- {c.claim} — " + "; ".join(f"`{s.paper}`: \"{s.evidence}\"" for s in c.supports))
        if b.contested:
            L += ["", "## Contested", ""]
            for c in b.contested:
                L.append(f"- **{c.topic}** A: {c.side_a.position} ({', '.join(c.side_a.papers)}) / "
                         f"B: {c.side_b.position} ({', '.join(c.side_b.papers)}). Why: {c.why_they_differ}")
        if b.gaps:
            L += ["", "## Gaps", ""] + [f"- {g}" for g in b.gaps]
    return "\n".join(L) + "\n"


# ---- corpus embeddings --------------------------------------------------------------------------


def corpus_embeddings() -> dict | None:
    d = neurips_corpus.corpus_dir()
    f = d / "embeddings.npz"
    if not f.exists():
        return None
    with np.load(f, allow_pickle=False) as z:
        return {k: (z[k].tolist() if k == "ids" else z[k]) for k in z.files}


# ---- registry of open workspaces ----------------------------------------------------------------

_open: dict[str, Workspace] = {}
_open_lock = threading.Lock()


def get_workspace(slug: str) -> Workspace:
    with _open_lock:
        if slug not in _open:
            if not (researches_dir() / slug / "research.json").exists():
                raise KeyError(slug)
            _open[slug] = Workspace(slug)
        return _open[slug]


def list_researches() -> list[dict]:
    out = []
    for d in sorted(researches_dir().iterdir()):
        f = d / "research.json"
        if f.exists():
            meta = json.loads(f.read_text())
            st = json.loads((d / "state.json").read_text()) if (d / "state.json").exists() else {}
            meta["n_papers"] = len(set(st.get("papers", [])) - set(st.get("removed", [])))
            out.append(meta)
    out.sort(key=lambda r: r.get("created_at", ""), reverse=True)
    return out


def drop_workspace(slug: str) -> None:
    with _open_lock:
        _open.pop(slug, None)
