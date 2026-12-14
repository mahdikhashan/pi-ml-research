"""A research's trajectory: its ledger seen as a git-style commit DAG.

Every ledger line is a **step** (a commit). Lines written before trajectories existed carry no step
fields; on read they become a linear history on `main` with deterministic ids
(`"s_" + sha1(f"{slug}:{line_no}:{line}")[:12]`, `line_no` = 0-based line index, `line` = the line as
stored). Nothing is ever rewritten. New lines are whole steps:

    {"id", "parents", "branch", "author", "at", "type", "kind", "title", "refs", "payload", "status"}

with the event's own fields under `payload`.

Files next to the ledger (researches/<slug>/):
    branches.json     branch registry: name -> {name, kind, title, base, created_at, merged_into}
    HEAD              the checked-out branch (default: main)
    forks.json        researches forked from this one: [{research, name, step, at}]
    annotations.jsonl comments and likes: {"op": "add", ...Annotation} | {"op": "delete", "id"}

A branch's head is its newest step (or its base when it has none yet). The state at a step is the
fold, in ledger order, of every ancestor step: for a merge step both parents' histories, so a merge
is the union of both sides with the later step winning (the source's removals apply).
"""
from __future__ import annotations

import contextvars
import copy
import hashlib
import json
import uuid
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any

from . import library
from .live import bus
from .paths import slugify
from .settings import load_settings

if TYPE_CHECKING:
    from .research import Workspace

# Author of the steps made in the current context. The API sets it per request (the user's name, or
# the X-PMR-Author header, e.g. "chat"); background jobs leave it unset, which means "pipeline".
author_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("pmr_author", default=None)

STEP_FIELDS = ("id", "parents", "branch", "author", "at", "kind", "title", "payload", "refs", "status")
USER_KINDS = {"research_created", "node_removed", "node_restored"}  # author of migrated steps
BASIS = {"cites": "citation", "introduces": "method", "uses": "method", "extends": "method",
         "compares": "method", "originates_in": "method", "similar_to": "similarity",
         "evaluates_on": "dataset", "addresses": "task", "asks": "question"}
DIFF_CAP = 500
DATASET_FIELDS = ("key", "name", "description", "used_by")
EVAL_FIELDS = ("key", "name", "description", "metric", "datasets", "evaluates")


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def current_author() -> str:
    return author_var.get() or "pipeline"


def new_step_id() -> str:
    return "s_" + uuid.uuid4().hex[:12]


def migrated_id(slug: str, line_no: int, line: str) -> str:
    return "s_" + hashlib.sha1(f"{slug}:{line_no}:{line}".encode()).hexdigest()[:12]


def node_kind(node_id: str) -> str:
    if node_id.startswith("m:"):
        return "methods"
    if node_id.startswith("q:"):
        return "questions"
    if node_id.startswith(("d:", "t:")):
        return ""
    return "papers"


def refs_for(kind: str, p: dict) -> dict:
    refs: dict[str, list[str]] = {"papers": [], "methods": [], "questions": [], "opportunities": []}

    def add(nid: Any) -> None:
        if isinstance(nid, str) and nid:
            k = node_kind(nid)
            if k and nid not in refs[k]:
                refs[k].append(nid)

    if kind in ("paper_added", "node_removed", "node_restored"):
        add(p.get("id"))
    elif kind == "entity_linked":
        add(p.get("alias"))
        add(p.get("target"))
    elif kind == "opportunity_saved" and p.get("id"):
        refs["opportunities"].append(p["id"])
    elif kind == "question_asked":
        add(f"q:{p.get('question_id')}")
        for pid in p.get("paper_ids") or []:
            add(pid)
    elif kind == "method_added":
        add(f"m:{p.get('key')}")
        for nid in p.get("builds_on") or []:
            add(nid)
    elif kind in ("dataset_added", "eval_added"):
        # d:/t: nodes are not classified by node_kind(); list them under methods so the step's links show.
        refs["methods"].append(f"{'d' if kind == 'dataset_added' else 't'}:{p.get('key')}")
        for nid in [*(p.get("used_by") or []), *(p.get("datasets") or []), *(p.get("evaluates") or [])]:
            add(nid)
    return refs


def step_line(kind: str, payload: dict, *, branch: str, parents: list[str], author: str, title: str,
              status: str | None = None, at: str | None = None) -> dict:
    """A new ledger line (a full step)."""
    return {"id": new_step_id(), "parents": parents, "branch": branch, "author": author, "at": at or now(),
            "type": kind, "kind": kind, "title": title, "refs": refs_for(kind, payload), "payload": payload,
            "status": status}


# ---- state fold -------------------------------------------------------------------------------------


def empty_state() -> dict:
    return {"papers": [], "removed": [], "aliases": {}, "questions": {}, "methods": {}, "datasets": {}, "evals": {},
            "opportunities": []}


class _Fold:
    def __init__(self, st: dict | None = None) -> None:
        st = st or empty_state()
        self.papers: list[str] = list(st.get("papers", []))
        self.members = set(self.papers)
        self.removed = set(st.get("removed", []))
        self.aliases = dict(st.get("aliases", {}))
        self.questions = copy.deepcopy(st.get("questions", {}))
        self.methods = copy.deepcopy(st.get("methods", {}))
        self.datasets = copy.deepcopy(st.get("datasets", {}))
        self.evals = copy.deepcopy(st.get("evals", {}))
        self.opportunities = list(st.get("opportunities", []))

    def apply(self, step: dict) -> None:
        kind, p = step["kind"], step.get("payload") or {}
        if kind == "paper_added":
            pid = p.get("id")
            if pid and pid not in self.members:
                self.papers.append(pid)
                self.members.add(pid)
            self.removed.discard(pid)
        elif kind == "node_removed":
            self.removed.add(p.get("id"))
        elif kind == "node_restored":
            self.removed.discard(p.get("id"))
        elif kind == "entity_linked":
            if p.get("alias") and p.get("target"):
                self.aliases[p["alias"]] = p["target"]
        elif kind == "corpus_loaded":
            from .sources import neurips_corpus

            if neurips_corpus.is_downloaded():
                self.papers = list(neurips_corpus.papers().keys())
                self.members = set(self.papers)
        elif kind == "opportunity_saved":
            if p.get("id") and p["id"] not in self.opportunities:
                self.opportunities.append(p["id"])
        elif kind == "question_asked":
            qid = p.get("question_id")
            if qid:
                self.questions[qid] = {"id": qid, "question": p.get("question", ""), "label": p.get("label", ""),
                                       "paper_ids": list(p.get("paper_ids") or []), "origin": "user"}
        elif kind == "method_added":
            key = p.get("key")
            if key:
                self.methods[key] = {k: p.get(k) for k in ("key", "name", "description", "formalization", "builds_on", "basis")}
        elif kind == "dataset_added":
            key = p.get("key")
            if key:
                self.datasets[key] = {k: p.get(k) for k in DATASET_FIELDS}
        elif kind == "eval_added":
            key = p.get("key")
            if key:
                self.evals[key] = {k: p.get(k) for k in EVAL_FIELDS}
        elif kind == "fork":
            self.__init__(p.get("state"))

    def state(self) -> dict:
        return {"papers": list(self.papers), "removed": sorted(x for x in self.removed if x),
                "aliases": dict(self.aliases), "questions": copy.deepcopy(self.questions),
                "methods": copy.deepcopy(self.methods), "datasets": copy.deepcopy(self.datasets),
                "evals": copy.deepcopy(self.evals), "opportunities": list(self.opportunities)}


def _visible(st: dict) -> list[str]:
    rm = set(st["removed"])
    return [p for p in st["papers"] if p not in rm]


# ---- the trajectory of one research -------------------------------------------------------------------


class Trajectory:
    def __init__(self, ws: "Workspace") -> None:
        self.ws = ws
        self.slug = ws.slug
        self.dir = ws.dir
        self.lock = ws.lock
        self.steps: list[dict] = []
        self.by_id: dict[str, dict] = {}
        self.heads: dict[str, str] = {}
        self._states: dict[str, dict] = {}
        self._anc: dict[str, frozenset[str]] = {}
        self._labels: dict[str, str] = {}
        self.branches: dict[str, dict] = json.loads((self.dir / "branches.json").read_text()) \
            if (self.dir / "branches.json").exists() else {}
        hf = self.dir / "HEAD"
        self.head_name: str = (hf.read_text().strip() if hf.exists() else "") or "main"
        self.annotations: dict[str, dict] = {}
        self._load()
        self._load_annotations()

    # ---- reading ------------------------------------------------------------------------------------

    def _load(self) -> None:
        f = self.dir / "ledger.jsonl"
        if not f.exists():
            return
        user = load_settings().user_name
        for i, line in enumerate(f.read_text().splitlines()):
            if not line.strip():
                continue
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if not isinstance(ev, dict):
                continue
            if "parents" in ev and "payload" in ev and ev.get("id"):
                step = {k: ev.get(k) for k in STEP_FIELDS}
                step["kind"] = ev.get("kind") or ev.get("type") or "note"
                step["parents"] = list(ev.get("parents") or [])
                step["branch"] = ev.get("branch") or "main"
                step["refs"] = ev.get("refs") or refs_for(step["kind"], step["payload"] or {})
                step["title"] = ev.get("title") or ""
            else:  # an event from before trajectories: linear history on main
                kind = ev.get("type") or "note"
                payload = {k: v for k, v in ev.items() if k not in ("type", "at")}
                parent = self.heads.get("main")
                step = {"id": migrated_id(self.slug, i, line), "parents": [parent] if parent else [], "branch": "main",
                        "author": user if kind in USER_KINDS else "pipeline", "at": ev.get("at", ""), "kind": kind,
                        "title": "", "payload": payload, "refs": refs_for(kind, payload), "status": None, "migrated": True}
            self._add(step)

    def _add(self, step: dict) -> None:
        if step["id"] in self.by_id:  # never expected; keep the first
            return
        self.steps.append(step)
        self.by_id[step["id"]] = step
        self.heads[step["branch"]] = step["id"]

    def head(self, branch: str) -> str | None:
        if branch in self.heads:
            return self.heads[branch]
        b = self.branches.get(branch)
        return b.get("base") if b else None

    @property
    def tip(self) -> str | None:
        return self.head(self.head_name)

    def has_branch(self, name: str) -> bool:
        return name == "main" or name in self.branches

    def ancestors(self, sid: str | None) -> frozenset[str]:
        """The step and every step it descends from."""
        if not sid:
            return frozenset()
        if sid in self._anc:
            return self._anc[sid]
        seen: set[str] = set()
        stack = [sid]
        while stack:
            s = stack.pop()
            if s in seen or s not in self.by_id:
                continue
            seen.add(s)
            stack.extend(self.by_id[s]["parents"])
        out = frozenset(seen)
        if len(self._anc) > 256:
            self._anc.clear()
        self._anc[sid] = out
        return out

    def state_at(self, sid: str | None) -> dict:
        """Research state after a step: papers (in order), removed, aliases, user questions and
        methods, opportunity ids. A fold of the step's ancestors in ledger order."""
        if not sid:
            return empty_state()
        if sid not in self.by_id:
            raise KeyError(sid)
        if sid not in self._states:
            anc = self.ancestors(sid)
            fold = _Fold()
            for s in self.steps:
                if s["id"] in anc:
                    fold.apply(s)
            if len(self._states) > 64:
                self._states.clear()
            self._states[sid] = fold.state()
        return copy.deepcopy(self._states[sid])

    # ---- writing ------------------------------------------------------------------------------------

    def append(self, event: dict, *, branch: str | None = None, parents: list[str] | None = None,
               author: str | None = None, title: str | None = None, status: str | None = None) -> dict:
        """Append an event as a step on `branch` (default: the checked-out branch)."""
        with self.lock:
            ev = dict(event)
            kind = ev.pop("type", None) or "note"
            ev.pop("at", None)
            b = branch or self.head_name
            if parents is None:
                h = self.head(b)
                parents = [h] if h else []
            line = step_line(kind, ev, branch=b, parents=parents, author=author or current_author(),
                             title=title or self.make_title(kind, ev), status=status)
            with (self.dir / "ledger.jsonl").open("a") as f:
                f.write(json.dumps(line) + "\n")
            step = {k: line.get(k) for k in STEP_FIELDS}
            self._add(step)
        bus.publish({"type": "trajectory", "research": self.slug})
        return step

    def _save_branches(self) -> None:
        tmp = self.dir / "branches.json.tmp"
        tmp.write_text(json.dumps(self.branches, indent=1))
        tmp.replace(self.dir / "branches.json")

    def set_head(self, name: str) -> None:
        if not self.has_branch(name):
            raise KeyError(name)
        self.head_name = name
        (self.dir / "HEAD").write_text(name + "\n")

    def unique_branch_name(self, base: str) -> str:
        name, i = base, 2
        while self.has_branch(name):
            name, i = f"{base}-{i}", i + 1
        return name

    def create_branch(self, name: str, from_step: str | None = None, kind: str = "branch", title: str = "",
                      record_step: bool = True) -> dict:
        with self.lock:
            name = name.strip()
            if not name or name == "HEAD" or any(c.isspace() for c in name):
                raise ValueError("branch names cannot be empty or contain spaces")
            if self.has_branch(name):
                raise FileExistsError(name)
            base = from_step or self.tip
            if base and base not in self.by_id:
                raise KeyError(base)
            self.branches[name] = {"name": name, "kind": kind, "title": title or name, "base": base,
                                   "created_at": now(), "merged_into": None}
            self._save_branches()
            if record_step:
                self.append({"type": "branch_created", "name": name, "from": base}, branch=name,
                            parents=[base] if base else [], title=f"Created branch {name}")
            else:
                bus.publish({"type": "trajectory", "research": self.slug})
            return self.branch(name)

    def update_branch(self, name: str, title: str | None = None, archived: bool | None = None) -> dict:
        """Rename a branch's title, or archive (soft delete) and restore it. Its steps stay in the history."""
        with self.lock:
            if name == "main":
                raise ValueError("main cannot be edited or archived")
            if name not in self.branches:
                raise KeyError(name)
            if archived and name == self.head_name:
                raise ValueError(f"{name} is checked out: switch to another branch first")
            if title is not None:
                if not title.strip():
                    raise ValueError("the title is empty")
                self.branches[name]["title"] = title.strip()
            if archived is not None:
                self.branches[name]["archived"] = archived
            self._save_branches()
        bus.publish({"type": "trajectory", "research": self.slug})
        return self.branch(name)

    def merge(self, source: str, target: str = "main") -> dict:
        with self.lock:
            for b in (source, target):
                if not self.has_branch(b):
                    raise KeyError(b)
            if source == target:
                raise ValueError("cannot merge a branch into itself")
            sh, th = self.head(source), self.head(target)
            if not sh or sh in self.ancestors(th):
                raise ValueError(f"{source} has nothing to merge into {target}")
            step = self.append({"type": "merge", "source": source, "target": target, "source_head": sh},
                               branch=target, parents=[p for p in (th, sh) if p],
                               title=f"Merged {self.branch_title(source)} into {target}")
            if source in self.branches:
                self.branches[source]["merged_into"] = target
                self._save_branches()
            return step

    def add_fork(self, research: str, name: str, step: str) -> None:
        f = self.dir / "forks.json"
        forks = json.loads(f.read_text()) if f.exists() else []
        forks.append({"research": research, "name": name, "step": step, "at": now()})
        f.write_text(json.dumps(forks, indent=1))
        bus.publish({"type": "trajectory", "research": self.slug})

    def forks(self) -> list[dict]:
        f = self.dir / "forks.json"
        return json.loads(f.read_text()) if f.exists() else []

    # ---- annotations ------------------------------------------------------------------------------

    def _load_annotations(self) -> None:
        f = self.dir / "annotations.jsonl"
        if not f.exists():
            return
        for line in f.read_text().splitlines():
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if rec.get("op") == "delete":
                self.annotations.pop(rec.get("id"), None)
            elif rec.get("op") == "add" and rec.get("id"):
                self.annotations[rec["id"]] = {k: v for k, v in rec.items() if k != "op"}

    def _write_annotation(self, rec: dict) -> None:
        with (self.dir / "annotations.jsonl").open("a") as f:
            f.write(json.dumps(rec) + "\n")

    def list_annotations(self, target_type: str | None = None, target_id: str | None = None) -> list[dict]:
        return [a for a in self.annotations.values()
                if (not target_type or a["target"]["type"] == target_type)
                and (target_id is None or a["target"]["id"] == target_id)]

    def annotate(self, target: dict, kind: str, text: str | None = None, author: str | None = None) -> dict:
        author = author or current_author()
        with self.lock:
            if kind == "like":
                for a in self.annotations.values():
                    if a["kind"] == "like" and a["author"] == author and a["target"] == target:
                        return a
            a = {"id": "a_" + uuid.uuid4().hex[:12], "target": {"type": target["type"], "id": target["id"]},
                 "kind": kind, "text": text if kind == "comment" else None, "author": author, "at": now(),
                 "extensions": {}}
            self._write_annotation({"op": "add", **a})
            self.annotations[a["id"]] = a
        bus.publish({"type": "trajectory", "research": self.slug})
        return a

    def delete_annotation(self, aid: str) -> None:
        with self.lock:
            if aid not in self.annotations:
                raise KeyError(aid)
            self._write_annotation({"op": "delete", "id": aid, "at": now()})
            del self.annotations[aid]
        bus.publish({"type": "trajectory", "research": self.slug})

    def _stats(self) -> dict[tuple[str, str], dict]:
        out: dict[tuple[str, str], dict] = {}
        for a in self.annotations.values():
            s = out.setdefault((a["target"]["type"], a["target"]["id"]), {"likes": 0, "comments": 0})
            s["likes" if a["kind"] == "like" else "comments"] += 1
        return out

    # ---- titles and labels ---------------------------------------------------------------------------

    def label(self, node_id: str | None) -> str:
        if not node_id:
            return ""
        if node_id in self._labels:
            return self._labels[node_id]
        lab = None
        if node_id.startswith("q:"):
            q = self.ws.all_questions().get(node_id[2:])
            lab = q.label if q else None
        elif node_id.startswith("m:") and node_id[2:] in self.ws.methods:
            lab = self.ws.methods[node_id[2:]].get("name")
        elif node_id.startswith("d:") and node_id[2:] in self.ws.datasets:
            lab = self.ws.datasets[node_id[2:]].get("name")
        elif node_id.startswith("t:") and node_id[2:] in self.ws.evals:
            lab = self.ws.evals[node_id[2:]].get("name")
        if lab is None and node_kind(node_id) == "papers":
            try:
                p = library.get_paper(node_id)
            except Exception:  # noqa: BLE001 — a broken record must not break the history
                p = None
            lab = p.title if p else None
        if lab is None and getattr(self.ws, "index", None) is not None:
            n = self.ws.index.get_node(node_id)
            lab = json.loads(n).get("label") if n else None
        lab = lab or node_id
        self._labels[node_id] = lab
        return lab

    def branch_title(self, name: str) -> str:
        b = self.branches.get(name)
        return (b or {}).get("title") or name

    def make_title(self, kind: str, p: dict) -> str:
        if kind == "research_created":
            return f"Created research {p.get('name') or self.ws.meta.name}"
        if kind == "paper_added":
            return f"Added {self.label(p.get('id'))}"
        if kind == "node_removed":
            return f"Removed {self.label(p.get('id'))}"
        if kind == "node_restored":
            return f"Restored {self.label(p.get('id'))}"
        if kind == "entity_linked":
            return f"Linked {p.get('alias')} → {p.get('target')}"
        if kind == "analysis_completed":
            n = p.get("questions", 0)
            return f"Analysis: {n} question{'s' if n != 1 else ''}"
        if kind == "opportunity_saved":
            o = next((o for o in self.ws.opportunities if o.id == p.get("id")), None)
            return f"Saved opportunity {o.title if o else p.get('id')}"
        if kind == "corpus_loaded":
            return f"Loaded the {p.get('corpus')} corpus ({p.get('papers', 0):,} papers)"
        if kind == "question_asked":
            return f"{'Edited question' if p.get('updated') else 'Asked'}: {p.get('question') or p.get('label')}"
        verb = "Edited" if p.get("updated") else "Added"
        if kind == "method_added":
            return f"{verb} method {p.get('name')}"
        if kind == "dataset_added":
            return f"{verb} dataset {p.get('name')}"
        if kind == "eval_added":
            return f"{verb} eval {p.get('name')}"
        if kind == "branch_created":
            return f"Created branch {p.get('name')}"
        if kind == "merge":
            return f"Merged {p.get('source')} into {p.get('target')}"
        if kind == "fork":
            return f"Forked from {p.get('name') or p.get('research')} at {p.get('step')}"
        if kind == "code_written":
            return f"Wrote {p.get('path')}"
        if kind == "code_removed":
            return f"Deleted {p.get('path')}"
        if kind == "note":
            return p.get("text") or p.get("message") or "Note"
        return kind.replace("_", " ").capitalize()

    def _analysis_status(self) -> str | None:
        st = [a.status for qid, a in self.ws.answers.items() if not qid.startswith("nq")]
        return analysis_status(st)

    # ---- API shapes -----------------------------------------------------------------------------------

    def step_out(self, step: dict, stats: dict | None = None) -> dict:
        if not step.get("title"):
            step["title"] = self.make_title(step["kind"], step.get("payload") or {})
        status = step.get("status")
        if status is None and step.get("migrated") and step["kind"] == "analysis_completed":
            last = next((s for s in reversed(self.steps) if s["kind"] == "analysis_completed"), None)
            if last is step:
                status = self._analysis_status()
        stats = stats if stats is not None else self._stats()
        return {"id": step["id"], "parents": step["parents"], "branch": step["branch"], "kind": step["kind"],
                "title": step["title"], "author": step.get("author") or "pipeline", "at": step.get("at") or "",
                "payload": step.get("payload") or {}, "refs": step.get("refs") or refs_for(step["kind"], {}),
                "stats": stats.get(("step", step["id"]), {"likes": 0, "comments": 0}), "status": status}

    def branch(self, name: str, stats: dict | None = None) -> dict:
        stats = stats if stats is not None else self._stats()
        head = self.head(name)
        if name == "main":
            info = {"name": "main", "kind": "main", "title": "main", "base": None,
                    "created_at": self.ws.meta.created_at, "merged_into": None}
            ahead = behind = 0
        else:
            info = self.branches[name]
            mine, main = self.ancestors(head), self.ancestors(self.head("main"))
            ahead, behind = len(mine - main), len(main - mine)
        return {"name": name, "kind": info.get("kind") or "branch", "title": info.get("title") or name, "head": head,
                "base": info.get("base"), "created_at": info.get("created_at") or "", "ahead": ahead, "behind": behind,
                "merged_into": info.get("merged_into"),
                "archived": bool(info.get("archived")),
                "stats": stats.get(("branch", name), {"likes": 0, "comments": 0})}

    def overview(self) -> dict:
        with self.lock:
            stats = self._stats()
            names = ["main"] + [n for n in self.branches if n != "main"]
            return {"research": self.slug, "checked_out": self.head_name, "tip": self.tip,
                    "branches": [self.branch(n, stats) for n in names],
                    "steps": [self.step_out(s, stats) for s in self.steps],
                    "forked_from": self.ws.meta.forked_from, "forks": self.forks()}

    def detail(self, sid: str) -> dict:
        with self.lock:
            step = self.by_id[sid]
            parent = step["parents"][0] if step["parents"] else None
            d = self.diff(self.state_at(parent), self.state_at(sid))
            return {"step": self.step_out(step), "diff": d, "links": self.links(step),
                    "annotations": self.list_annotations("step", sid)}

    def diff(self, a: dict, b: dict) -> dict:
        """What changed from state a to state b."""
        va, vb = _visible(a), _visible(b)
        sa, sb = set(va), set(vb)
        added = [p for p in vb if p not in sa]
        removed = [p for p in va if p not in sb]

        def method_ids(st: dict) -> set[str]:
            rm = set(st["removed"])
            return {f"m:{k}" for k in st["methods"] if f"m:{k}" not in rm}

        ma, mb = method_ids(a), method_ids(b)
        rm_a, rm_b = set(a["removed"]), set(b["removed"])
        m_added = sorted((mb - ma) | {x for x in rm_a - rm_b if x.startswith("m:")})
        m_removed = sorted((ma - mb) | {x for x in rm_b - rm_a if x.startswith("m:")})
        d_added = [k for k in b.get("datasets", {}) if k not in a.get("datasets", {}) and f"d:{k}" not in rm_b]
        e_added = [k for k in b.get("evals", {}) if k not in a.get("evals", {}) and f"t:{k}" not in rm_b]
        q_added = [q for q in b["questions"] if q not in a["questions"]]
        o_added = [o for o in b["opportunities"] if o not in set(a["opportunities"])]
        opps = {o.id: o.title for o in self.ws.opportunities}

        def papers(ids: list[str]) -> list[dict]:
            return [{"id": i, "title": self.label(i)} for i in ids[:DIFF_CAP]]

        def method_label(nid: str) -> str:
            k = nid[2:]
            m = b["methods"].get(k) or a["methods"].get(k)
            return (m or {}).get("name") or self.label(nid)

        return {
            "papers_added": papers(added), "papers_removed": papers(removed),
            "methods_added": [{"id": m, "label": method_label(m)} for m in m_added],
            "methods_removed": [{"id": m, "label": method_label(m)} for m in m_removed],
            "datasets_added": [{"id": f"d:{k}", "label": b["datasets"][k].get("name") or k} for k in d_added],
            "evals_added": [{"id": f"t:{k}", "label": b["evals"][k].get("name") or k} for k in e_added],
            "questions_added": [{"id": q, "label": b["questions"][q].get("label") or b["questions"][q].get("question", "")}
                                for q in q_added],
            "opportunities_added": [{"id": o, "title": opps.get(o, o)} for o in o_added],
            "counts": {"papers_added": len(added), "papers_removed": len(removed)},
        }

    def links(self, step: dict, k_similar: int = 3, threshold: float = 0.8) -> list[dict]:
        """Graph links around the step's refs (live index), each with the basis it rests on."""
        refs = step.get("refs") or {}
        seeds = [*refs.get("papers", []), *refs.get("methods", []), *refs.get("questions", [])]
        if not seeds:
            return []
        idx = self.ws.index
        seeds = [s for s in seeds if idx.is_visible(s)]
        if not seeds:
            return []
        sub = json.loads(idx.subgraph(seeds, 1, "both", None))
        want = set(seeds)
        out, seen = [], set()
        for e in sub["edges"]:
            if e["src"] in want or e["dst"] in want:
                out.append({"src": e["src"], "dst": e["dst"], "kind": e["kind"], "basis": BASIS.get(e["kind"], "method")})
        for pid in refs.get("papers", []):
            if pid not in want:
                continue
            for other, score in idx.knn_id("paper", pid, k_similar, True, "paper"):
                key = tuple(sorted((pid, other)))
                if score >= threshold and key not in seen:
                    seen.add(key)
                    out.append({"src": pid, "dst": other, "kind": "similar_to", "basis": "similarity",
                                "score": round(float(score), 3)})
        return out[:300]


def analysis_status(statuses: list[str]) -> str | None:
    """Status marker for an analysis step: disputed when any answer found no consensus, verified when all are."""
    if not statuses:
        return None
    if any(s == "no_consensus" for s in statuses):
        return "disputed"
    if all(s == "verified" for s in statuses):
        return "verified"
    return None


# ---- operations that touch both the trajectory and the live workspace --------------------------------


def checkout(ws: "Workspace", branch: str) -> dict:
    with ws.lock:
        ws.traj.set_head(branch)
        if not ws.apply_state(ws.traj.state_at(ws.traj.tip)):
            bus.publish({"type": "records", "research": ws.slug, "reload": True})
    bus.publish({"type": "trajectory", "research": ws.slug})
    return {"checked_out": branch, "tip": ws.traj.tip}


def create_branch(ws: "Workspace", name: str, from_step: str | None = None, kind: str = "branch", title: str = "",
                  do_checkout: bool = True) -> dict:
    with ws.lock:
        ws.traj.create_branch(name, from_step, kind=kind, title=title)
        if do_checkout:
            checkout(ws, name)
        return ws.traj.branch(name)


def ask_question(ws: "Workspace", question: str, label: str | None = None, from_step: str | None = None,
                 paper_ids: list[str] | None = None) -> dict:
    from .schema import Question

    with ws.lock:
        label = (label or question).strip()
        label = label if len(label) <= 80 else label[:77].rstrip() + "…"
        slug = slugify(label, 40)
        name = ws.traj.unique_branch_name(f"q/{slug}")
        ws.traj.create_branch(name, from_step, kind="question", title=question, record_step=False)
        checkout(ws, name)
        qid, i = f"uq-{slug}", 2
        while qid in ws.all_questions():
            qid, i = f"uq-{slug}-{i}", i + 1
        vis = set(ws.visible_papers())
        q = Question(id=qid, question=question, label=label, origin="user",
                     paper_ids=[p for p in (paper_ids or []) if p in vis])
        step = ws.add_user_question(q)
        return {"branch": ws.traj.branch(name), "step": ws.traj.step_out(step), "question_id": qid}


def add_method(ws: "Workspace", name: str, description: str, builds_on: list[str], formalization: str | None = None,
               basis: str = "method", from_step: str | None = None) -> dict:
    with ws.lock:
        missing = [b for b in builds_on if ws.index.get_node(ws.canon(b)) is None]
        if missing:
            raise KeyError(", ".join(missing))
        key, i = slugify(name, 40), 2
        base_key = key
        while key in ws.methods or ws.index.get_node(f"m:{key}") is not None:
            key, i = f"{base_key}-{i}", i + 1
        bname = ws.traj.unique_branch_name(f"m/{key}")
        ws.traj.create_branch(bname, from_step, kind="method", title=name, record_step=False)
        checkout(ws, bname)
        step = ws.add_user_method({"key": key, "name": name, "description": description, "formalization": formalization,
                                   "builds_on": [ws.canon(b) for b in builds_on], "basis": basis})
        return {"branch": ws.traj.branch(bname), "step": ws.traj.step_out(step), "node_id": f"m:{key}"}


def _unique_key(ws: "Workspace", name: str, prefix: str, taken: dict) -> str:
    key, i = slugify(name, 40), 2
    base_key = key
    while key in taken or ws.index.get_node(f"{prefix}:{key}") is not None:
        key, i = f"{base_key}-{i}", i + 1
    return key


def _check_ids(ws: "Workspace", ids: list[str]) -> list[str]:
    missing = [b for b in ids if ws.index.get_node(ws.canon(b)) is None]
    if missing:
        raise KeyError(", ".join(missing))
    return [ws.canon(b) for b in ids]


def add_dataset(ws: "Workspace", name: str, description: str, used_by: list[str], from_step: str | None = None) -> dict:
    """A researcher's own dataset: a `d/<key>` branch and a `dataset_added` step. `used_by` are the methods
    or papers that use it (each gets an `evaluates_on` edge)."""
    with ws.lock:
        used_by = _check_ids(ws, used_by)
        key = _unique_key(ws, name, "d", ws.datasets)
        bname = ws.traj.unique_branch_name(f"d/{key}")
        ws.traj.create_branch(bname, from_step, kind="dataset", title=name, record_step=False)
        checkout(ws, bname)
        step = ws.add_user_dataset({"key": key, "name": name, "description": description, "used_by": used_by})
        return {"branch": ws.traj.branch(bname), "step": ws.traj.step_out(step), "node_id": f"d:{key}"}


def add_eval(ws: "Workspace", name: str, description: str, metric: str | None, datasets: list[str],
             evaluates: list[str], from_step: str | None = None) -> dict:
    """A researcher's own evaluation (a `t:` task node): an `e/<key>` branch and an `eval_added` step. It runs
    on `datasets` (`evaluates_on` edges) and scores `evaluates` (methods or papers; `addresses` edges)."""
    with ws.lock:
        datasets = _check_ids(ws, datasets)
        if any(not d.startswith("d:") for d in datasets):
            raise ValueError("an eval runs on datasets (d:…)")
        evaluates = _check_ids(ws, evaluates)
        key = _unique_key(ws, name, "t", ws.evals)
        bname = ws.traj.unique_branch_name(f"e/{key}")
        ws.traj.create_branch(bname, from_step, kind="eval", title=name, record_step=False)
        checkout(ws, bname)
        step = ws.add_user_eval({"key": key, "name": name, "description": description, "metric": metric or None,
                                 "datasets": datasets, "evaluates": evaluates})
        return {"branch": ws.traj.branch(bname), "step": ws.traj.step_out(step), "node_id": f"t:{key}"}


def update_item(ws: "Workspace", node_id: str, name: str | None = None, description: str | None = None) -> dict:
    """Edit what the researcher added: a method, dataset or eval (name, description) or a question (its wording)."""
    name = name.strip() if name is not None else None
    if name is not None and not name:
        raise ValueError("the name is empty")
    if name is None and description is None:
        raise ValueError("nothing to change: give a name or a description")
    prefix, _, key = node_id.partition(":")
    with ws.lock:
        if prefix == "q":
            q = ws.all_questions().get(key)
            if q is None or q.origin != "user":
                raise KeyError(f"{node_id} is not a question you asked")
            label = name if len(name or "") <= 80 else (name or "")[:77].rstrip() + "…"
            new = q.model_copy(update={"question": name or q.question, "label": label or q.label})
            step = ws.add_user_question(new, updated=True)
        else:
            store, add = {"m": (ws.methods, ws.add_user_method), "d": (ws.datasets, ws.add_user_dataset),
                          "t": (ws.evals, ws.add_user_eval)}.get(prefix, ({}, None))
            if key not in store:
                raise KeyError(f"{node_id} is not a method, dataset or eval you added (those from papers cannot be edited)")
            item = {**store[key], "updated": True}
            if name is not None:
                item["name"] = name
            if description is not None:
                item["description"] = description
            step = add(item)
        return {"step": ws.traj.step_out(step), "node_id": node_id}


def merge(ws: "Workspace", source: str, target: str = "main") -> dict:
    with ws.lock:
        step = ws.traj.merge(source, target)
        if target == ws.traj.head_name:
            ws.apply_state(ws.traj.state_at(step["id"]))
        return {"step": ws.traj.step_out(step)}


def fork_research(ws: "Workspace", name: str, step: str | None = None) -> str:
    """A new research seeded with this research's state at `step` (default: the tip)."""
    from .research import Workspace

    with ws.lock:
        sid = step or ws.traj.tip
        st = ws.traj.state_at(sid)
        overlay = {pid: copy.deepcopy(ws.overlay[pid]) for pid in st["papers"] if pid in ws.overlay}
        analysis_qs = [q.model_copy(deep=True) for q in ws.questions.values() if q.origin == "analysis"]
        answers = {k: a.model_copy(deep=True) for k, a in ws.answers.items() if not k.startswith("nq")}
        keep_opps = set(st["opportunities"])
        opps = [o.model_copy(deep=True) for o in ws.opportunities if o.id in keep_opps]
        analysis_meta = copy.deepcopy(ws.analysis_meta)
        src_name, src_slug = ws.meta.name, ws.slug
        origin, data_source = ws.meta.origin, ws.meta.data_source
    new = Workspace.create(name, origin, data_source=data_source,
                           description=f"Forked from {src_name} at {sid}")
    with new.lock:
        new.meta.forked_from = {"research": src_slug, "step": sid, "name": src_name}
        (new.dir / "research.json").write_text(new.meta.model_dump_json(indent=2))
        new.overlay = overlay
        new.questions = {q.id: q for q in analysis_qs}
        new.answers = answers
        new.analysis_meta = analysis_meta
        new.save_analysis()
        new.opportunities = opps
        (new.dir / "opportunities.jsonl").write_text("".join(o.model_dump_json(by_alias=True) + "\n" for o in opps))
        new.traj.append({"type": "fork", "research": src_slug, "step": sid, "name": src_name, "state": st},
                        title=f"Forked from {src_name} at {sid}")
        new.apply_state(new.traj.state_at(new.traj.tip))
    ws.traj.add_fork(new.slug, name, sid)
    bus.publish({"type": "research", "action": "created", "slug": new.slug})
    return new.slug


# ---- read-only views ----------------------------------------------------------------------------------


def snapshot(ws: "Workspace", sid: str) -> dict:
    """Read-only state at a step: paper rows, questions and counts. The live workspace is untouched."""
    with ws.lock:
        st = ws.traj.state_at(sid)
        rm = set(st["removed"])
        vis = [p for p in st["papers"] if p not in rm]
        vset = set(vis)

        def canon(nid: str) -> str:
            seen = set()
            while nid in st["aliases"] and nid not in seen:
                seen.add(nid)
                nid = st["aliases"][nid]
            return nid

        methods, datasets = set(), set()
        for pid in vis:
            p = library.get_paper(pid) if library.has_paper(pid) else None
            if p is None:
                continue
            methods.update(canon(f"m:{m.key}") for m in p.methods)
            datasets.update(canon(f"d:{d.key}") for d in p.datasets)
        methods.update(f"m:{k}" for k in st["methods"])
        datasets.update(f"d:{k}" for k in st.get("datasets", {}))
        methods -= rm
        datasets -= rm
        questions = [{"id": qid, "label": q.get("label") or q.get("question", ""), "origin": "user"}
                     for qid, q in st["questions"].items() if f"q:{qid}" not in rm]
        questions += [{"id": q.id, "label": q.label, "origin": q.origin} for q in ws.questions.values()
                      if q.origin == "analysis" and f"q:{q.id}" not in rm and vset.intersection(q.paper_ids)]
        return {"step": sid, "papers": ws.paper_rows(ids=vis), "questions": questions,
                "methods": [{"id": f"m:{k}", "label": m.get("name") or k} for k, m in st["methods"].items()
                            if f"m:{k}" not in rm],
                "counts": {"papers": len(vis), "methods": len(methods), "datasets": len(datasets),
                           "questions": len(questions), "opportunities": len(st["opportunities"])}}


def similar_links(ws: "Workspace", k: int = 5, threshold: float = 0.8, papers: list[str] | None = None) -> list[dict]:
    """`similar_to` links between papers whose `paper` vectors are close (Rust index knn_id), computed on
    demand and never stored. Each unordered pair once."""
    idx = ws.index
    pids = papers if papers is not None else ws.visible_papers()
    out, seen = [], set()
    for pid in pids:
        for other, score in idx.knn_id("paper", pid, k, True, "paper"):
            if score < threshold:
                continue
            key = (pid, other) if pid < other else (other, pid)
            if key in seen:
                continue
            seen.add(key)
            out.append({"src": pid, "dst": other, "score": round(float(score), 3), "kind": "similar_to",
                        "basis": "similarity"})
    out.sort(key=lambda r: -r["score"])
    return out
