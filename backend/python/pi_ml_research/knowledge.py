"""Reading the research as a student would: one method or dataset, a side-by-side comparison, an overview of an
area and a reading order. These are what Review mode's tools return (`get_method`, `get_dataset`, `compare`,
`topic_overview`, `reading_list`). Everything is computed from data the app already holds (the graph, the paper
records and the checked answers); nothing here calls a model.
"""
from __future__ import annotations

import json
from collections import Counter, defaultdict
from typing import TYPE_CHECKING

from .research import method_node

if TYPE_CHECKING:  # pragma: no cover
    from .research import Workspace

USERS = ("uses", "extends", "compares")  # paper -> method edge kinds that mean "this paper works with the method"
CAP = 12  # list length cap in the answers


class NotFound(KeyError):
    pass


def _clip(s: str | None, n: int = 600) -> str | None:
    if not s:
        return None
    s = " ".join(s.split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _node(ws: "Workspace", node_id: str) -> dict:
    raw = ws.index.get_node(ws.canon(node_id))
    if not raw:
        raise NotFound(node_id)
    return json.loads(raw)


def _edges(ws: "Workspace", node_id: str) -> list[dict]:
    sub = json.loads(ws.index.subgraph([node_id], 1, "both", None))
    return [e for e in sub["edges"] if e["src"] == node_id or e["dst"] == node_id]


def _label(ws: "Workspace", node_id: str) -> str:
    raw = ws.index.get_node(node_id)
    return (json.loads(raw).get("label") if raw else None) or node_id


def _paper_brief(ws: "Workspace", pid: str) -> dict:
    p = ws.record(pid)
    return {"id": pid, "title": p.title if p else _label(ws, pid), "year": p.year if p else None}


def _visible(ws: "Workspace") -> set[str]:
    return set(ws.visible_papers())


def _entity(ws: "Workspace", node_id: str, kind: str) -> dict:
    nid = ws.canon(node_id)
    node = _node(ws, nid)
    if node.get("kind") != kind:
        raise NotFound(f"{node_id} is a {node.get('kind')}, not a {kind}")
    vis = _visible(ws)
    edges = _edges(ws, nid)
    origin = [{"id": e["dst"], "label": _label(ws, e["dst"])} for e in edges if e["src"] == nid and e["kind"] == "originates_in"]
    introduced_in = [e["src"] for e in edges if e["dst"] == nid and e["kind"] == "introduces" and e["src"] in vis]
    working = {"method": USERS, "dataset": ("evaluates_on",)}[kind]
    users = sorted({e["src"] for e in edges if e["dst"] == nid and e["kind"] in working and e["src"] in vis},
                   key=lambda pid: (_paper_brief(ws, pid)["year"] or 0, pid))
    out: dict = {
        "id": nid, "kind": kind, "name": node.get("label"), "description": _clip((node.get("attrs") or {}).get("description"), 800),
        "origin": origin,  # where it comes from: the paper (or cited reference) it originates in
        "introduced_in": [_paper_brief(ws, p) for p in introduced_in],
        "used_in": [{**_paper_brief(ws, p)} for p in users[:CAP]], "n_papers_using": len(users),
    }
    if (node.get("attrs") or {}).get("origin") == "user":
        out["user_added"] = True
    # What the papers record about it: role, evidence quotes, results.
    evidence, results, partners = [], [], Counter()
    for pid in {*introduced_in, *users}:
        p = ws.record(pid)
        if not p:
            continue
        for m in (p.methods if kind == "method" else p.datasets):
            if ws.canon(f"{'m' if kind == 'method' else 'd'}:{m.key}") != nid:
                continue
            for ev in m.evidence[:2]:
                evidence.append({"paper": pid, "role": m.role, "quote": ev.quote})
        for row in p.metrics:
            mk = ws.canon(f"m:{row.method_key}")
            dk = ws.canon(f"d:{row.dataset_key}")
            if (kind == "method" and mk == nid) or (kind == "dataset" and dk == nid):
                other = dk if kind == "method" else mk
                results.append({"paper": pid, "method": mk, "dataset": dk, "metric": row.metric, "value": row.value, "sota_claim": row.is_sota_claim})
                partners[other] += 1
        # The other side of the pairing: datasets a method's papers evaluate on, methods a dataset's papers work with.
        for e in _edges(ws, pid):
            if e["src"] != pid or e["dst"] == nid:
                continue
            if kind == "method" and e["kind"] == "evaluates_on":
                partners[e["dst"]] += 1
            elif kind == "dataset" and e["kind"] in USERS:
                partners[e["dst"]] += 1
    out["evidence"] = evidence[:6]
    out["results"] = results[:CAP]
    out["datasets" if kind == "method" else "methods_evaluated"] = [{"id": i, "label": _label(ws, i), "papers": n} for i, n in partners.most_common(CAP)]
    if kind == "method":
        out["builds_on"] = [{"id": e["dst"], "label": _label(ws, e["dst"])} for e in edges if e["src"] == nid and e["kind"] in ("extends", "cites")]
        out["extended_by"] = [{"id": e["src"], "label": _label(ws, e["src"])} for e in edges if e["dst"] == nid and e["kind"] == "extends"
                              and (e["src"] in vis or e["src"].startswith("m:"))][:CAP]
        # Limitations recorded in the papers that introduced it: the usual reason the next method exists.
        notes = []
        for pid in introduced_in:
            p = ws.record(pid)
            if p:
                notes += [{"paper": pid, "kind": "limitation", "text": _clip(n.text, 300)} for n in p.limitations[:3]]
                notes += [{"paper": pid, "kind": "future_work", "text": _clip(n.text, 300)} for n in p.future_work[:2]]
        out["limitations_and_future_work"] = notes[:6]
    return out


def get_method(ws: "Workspace", node_id: str) -> dict:
    """One method: where it comes from, what the papers say it does, who uses and extends it, datasets and results."""
    return _entity(ws, node_id if ":" in node_id else method_node(node_id), "method")


def get_dataset(ws: "Workspace", node_id: str) -> dict:
    """One dataset: where it comes from, who introduced it, the papers and methods evaluated on it, results."""
    return _entity(ws, node_id if ":" in node_id else f"d:{node_id}", "dataset")


# ---- compare ------------------------------------------------------------------------------------------------


def _paper_card(ws: "Workspace", pid: str) -> dict:
    p = ws.record(pid)
    if not p:
        raise NotFound(pid)
    return {"id": pid, "kind": "paper", "title": p.title, "year": p.year, "paper_type": p.paper_type,
            "problem": _clip(p.problem_statement, 500), "idea": _clip(p.methodology, 500), "results": _clip(p.results, 500),
            "methods": [m.name for m in p.methods if m.role in ("introduced", "extended")],
            "datasets": [d.name for d in p.datasets], "limitations": [_clip(n.text, 200) for n in p.limitations[:3]]}


def compare(ws: "Workspace", ids: list[str]) -> dict:
    """2 to 5 papers, methods or datasets side by side, every field with the paper it comes from."""
    ids = list(dict.fromkeys(ids))
    if not 2 <= len(ids) <= 5:
        raise ValueError("compare needs 2 to 5 ids")
    cards = []
    for i in ids:
        nid = ws.canon(i)
        kind = _node(ws, nid).get("kind")
        if kind == "paper":
            cards.append(_paper_card(ws, nid))
        elif kind in ("method", "dataset"):
            e = _entity(ws, nid, kind)
            cards.append({"id": nid, "kind": kind, "name": e["name"], "origin": [o["label"] for o in e["origin"]],
                          "introduced_in": [p["title"] for p in e["introduced_in"]], "n_papers_using": e["n_papers_using"],
                          "datasets_or_methods": [x["label"] for x in e.get("datasets", e.get("methods_evaluated", []))][:6],
                          "results": e["results"][:4], "limitations": [n["text"] for n in e.get("limitations_and_future_work", [])][:3]})
        else:
            raise NotFound(f"{i} is a {kind}; compare takes papers, methods and datasets")
    kinds = {c["kind"] for c in cards}
    if len(kinds) > 1:
        raise ValueError(f"compare mixed kinds {sorted(kinds)}; pass papers only, methods only or datasets only")
    return {"kind": kinds.pop(), "items": cards}


# ---- overview and reading list -----------------------------------------------------------------------------


def _scope_papers(ws: "Workspace", scope: str | None) -> tuple[list[str], str]:
    """The papers of a scope: empty (everything), a category name, a question id (`q:…` or the bare id)."""
    vis = ws.visible_papers()
    if not scope:
        return vis, "the whole research"
    qs = ws.all_questions()
    qid = scope[2:] if scope.startswith("q:") else scope
    if qid in qs:
        want = set(qs[qid].paper_ids)
        return [p for p in vis if p in want], f"question: {qs[qid].label}"
    low = scope.strip().lower()
    hit = [p for p in vis if (ws.record_category(p) or "").lower() == low]
    if hit:
        return hit, f"category: {scope}"
    raise NotFound(f"no category or question named {scope!r}")


def topic_overview(ws: "Workspace", scope: str | None = None) -> dict:
    """What an area is about, from the papers in it: problems, main approaches with their sources, datasets, a timeline,
    what the checked answers say is agreed, contested and open."""
    pids, label = _scope_papers(ws, scope)
    if not pids:
        return {"scope": label, "n_papers": 0, "note": "no papers in this scope"}
    member = set(pids)
    methods: dict[str, dict] = {}
    datasets: dict[str, dict] = {}
    by_year: dict[int, list[dict]] = defaultdict(list)
    for pid in pids:
        p = ws.record(pid)
        if not p:
            continue
        if p.year:
            by_year[p.year].append({"id": pid, "title": p.title})
        for m in p.methods:
            nid = ws.canon(f"m:{m.key}")
            row = methods.setdefault(nid, {"id": nid, "name": m.name, "papers": 0, "introduced_in": None, "year": None})
            row["papers"] += 1
            if m.role == "introduced":
                row["introduced_in"], row["year"] = pid, p.year
        for d in p.datasets:
            nid = ws.canon(f"d:{d.key}")
            datasets.setdefault(nid, {"id": nid, "name": d.name, "papers": 0})["papers"] += 1
    for row in methods.values():
        if not row["introduced_in"]:  # not introduced inside the scope: take the origin the graph records
            for e in _edges(ws, row["id"]):
                if e["src"] == row["id"] and e["kind"] == "originates_in":
                    row["originates_in"] = {"id": e["dst"], "label": _label(ws, e["dst"])}
                    break
    problems = Counter()
    for pid in pids:
        p = ws.record(pid)
        if p and p.problem_statement:
            problems[_clip(p.problem_statement, 220)] += 1
    # What the checked answers say, for the questions that touch the scope.
    agreed, contested, open_gaps, questions = [], [], [], []
    for q in ws.question_rows():
        inside = [x for x in q["paper_ids"] if x in member]
        if len(inside) < max(2, len(q["paper_ids"]) // 2):
            continue
        a = ws.answer(q["id"])
        item = {"id": q["id"], "question": q["question"], "n_papers": len(inside)}
        if a:
            body = a.answer
            item["bottom_line"] = _clip(body.bottom_line, 400)
            agreed += [{"claim": _clip(c.claim, 240), "n_supporting": c.n_supporting, "question": q["id"]} for c in body.convergence[:2]]
            contested += [{"topic": c.topic, "why": _clip(c.why_they_differ, 240), "question": q["id"]} for c in body.contested[:2]]
            open_gaps += [{"gap": _clip(g, 240), "question": q["id"]} for g in body.gaps[:2]]
        questions.append(item)
        if len(questions) >= 8:
            break
    top_methods = sorted(methods.values(), key=lambda r: (-r["papers"], r["name"]))[:CAP]
    return {
        "scope": label, "n_papers": len(pids), "years": [min(by_year), max(by_year)] if by_year else None,
        "problems": [{"problem": k, "papers": v} for k, v in problems.most_common(4)],
        "main_methods": top_methods,
        "datasets": sorted(datasets.values(), key=lambda r: (-r["papers"], r["name"]))[:CAP],
        "timeline": [{"year": y, "papers": ps[:6], "n": len(ps),
                      "methods_introduced": [m["name"] for m in methods.values() if m.get("year") == y][:6]} for y, ps in sorted(by_year.items())],
        "questions": questions, "agreed": agreed[:CAP], "contested": contested[:CAP],
        "open": open_gaps[:CAP],
        "note": None if any(q.get("bottom_line") for q in questions) else "No checked answers yet for this scope; run the analysis for agreed, contested and open points.",
    }


def reading_list(ws: "Workspace", goal: str | None = None, limit: int = 12) -> dict:
    """An order to read in: foundations first (papers whose methods many others use), then the papers that build on them,
    then the newest. With `goal` (a paper or a method), only the goal's ancestors in the lineage, then the goal."""
    vis = _visible(ws)
    scope = vis
    if goal:
        gid = ws.canon(goal)
        _node(ws, gid)
        sub = json.loads(ws.index.subgraph([gid], 4, "up", ["introduces", "uses", "extends", "originates_in", "compares"]))
        anc = {n["id"] for n in sub["nodes"] if n.get("kind") == "paper"} | ({gid} if gid in vis else set())
        scope = anc & vis
        if not scope:
            return {"goal": goal, "papers": [], "note": "no papers in the research lead to this goal"}
    # How many papers use what each paper introduces: the paper's weight as a foundation.
    descendants: Counter = Counter()
    introduces: dict[str, list[str]] = defaultdict(list)
    for pid in scope:
        for e in _edges(ws, pid):
            if e["src"] == pid and e["kind"] == "introduces":
                introduces[pid].append(e["dst"])
    for pid, nodes in introduces.items():
        users = set()
        for nid in nodes:
            users |= {e["src"] for e in _edges(ws, nid) if e["dst"] == nid and e["kind"] in USERS and e["src"] in vis and e["src"] != pid}
        descendants[pid] = len(users)
    rows = []
    for pid in scope:
        b = _paper_brief(ws, pid)
        rows.append({**b, "built_on_by": descendants[pid], "introduces": [_label(ws, n) for n in introduces.get(pid, [])][:3]})
    years = [r["year"] for r in rows if r["year"]]
    newest = max(years) if years else None
    foundations = sorted([r for r in rows if r["built_on_by"] >= 2], key=lambda r: (r["year"] is None, r["year"] or 0, -r["built_on_by"]))
    rest = [r for r in rows if r not in foundations]
    recent = sorted([r for r in rest if newest and (r["year"] or 0) >= newest - 1], key=lambda r: -(r["year"] or 0))
    middle = sorted([r for r in rest if r not in recent], key=lambda r: (r["year"] is None, r["year"] or 0, -r["built_on_by"]))
    ordered = []
    for stage, group in (("foundation", foundations), ("builds on them", middle), ("recent", recent)):
        for r in group:
            why = {"foundation": f"introduces {', '.join(r['introduces']) or 'a method'}, which {r['built_on_by']} other papers here use",
                   "builds on them": "extends or applies earlier methods in this research",
                   "recent": "the newest work in the research"}[stage]
            ordered.append({"id": r["id"], "title": r["title"], "year": r["year"], "stage": stage, "why": why})
    return {"goal": goal, "papers": ordered[: max(1, min(limit, 50))], "n_total": len(ordered)}
