"""What the researcher holds, as found by the guided review (Review mode).

One file per research, `learner.json` in the research folder (local, like the rest of the data): the goal, the
probe's report, the plan the researcher confirmed, and a state per node with the evidence behind it. A node is
`held` (checked), `edge` (partly), `not_yet` (not understood) or `not_tested`. The file is optional; nothing else
reads it, so older researches simply have no learner model.
"""
from __future__ import annotations

import json
import threading
from typing import TYPE_CHECKING, Any

from .live import bus
from .research import now

if TYPE_CHECKING:  # pragma: no cover
    from .research import Workspace

STATES = ("held", "edge", "not_yet", "not_tested")
EVIDENCE_CAP = 12  # most evidence items kept per node
_lock = threading.RLock()


def _empty() -> dict[str, Any]:
    return {"goal": None, "probe": None, "plan": None, "nodes": {}, "updated": None}


def load(ws: "Workspace") -> dict[str, Any]:
    p = ws.dir / "learner.json"
    try:
        data = json.loads(p.read_text())
    except (OSError, ValueError):
        return _empty()
    return {**_empty(), **data} if isinstance(data, dict) else _empty()


def _save(ws: "Workspace", data: dict[str, Any]) -> dict[str, Any]:
    data["updated"] = now()
    (ws.dir / "learner.json").write_text(json.dumps(data, indent=1))
    bus.publish({"type": "learner", "research": ws.slug})
    return data


def _check_state(state: str) -> str:
    if state not in STATES:
        raise ValueError(f"state must be one of {', '.join(STATES)}")
    return state


def mark(ws: "Workspace", node_id: str, state: str, note: str | None = None, evidence: dict | None = None) -> dict[str, Any]:
    """Set a node's state (and keep a note and an evidence item). `evidence` alone leaves the state as it was."""
    with _lock:
        d = load(ws)
        n = d["nodes"].setdefault(node_id, {"state": "not_tested", "note": None, "evidence": [], "at": None})
        if state:
            n["state"] = _check_state(state)
        if note is not None:
            n["note"] = note[:400]
        if evidence:
            n["evidence"] = ([*n["evidence"], {**evidence, "at": now()}])[-EVIDENCE_CAP:]
        n["at"] = now()
        return _save(ws, d)


def set_probe(ws: "Workspace", goal: str, summary: str, strands: list[dict]) -> dict[str, Any]:
    """Store the probe's edge report and mark each strand's node with what it found."""
    with _lock:
        d = load(ws)
        d["goal"] = goal
        clean = []
        for s in strands:
            state = _check_state(s.get("state", "not_tested"))
            item = {"node_id": s.get("node_id"), "label": s.get("label") or s.get("node_id") or "", "state": state,
                    "can_reason_from": s.get("can_reason_from") or "", "ran_out_at": s.get("ran_out_at") or ""}
            clean.append(item)
            if item["node_id"]:
                n = d["nodes"].setdefault(item["node_id"], {"state": "not_tested", "note": None, "evidence": [], "at": None})
                n["state"], n["at"] = state, now()
                n["note"] = (item["ran_out_at"] or item["can_reason_from"])[:400] or n["note"]
        d["probe"] = {"goal": goal, "summary": summary, "strands": clean, "at": now()}
        return _save(ws, d)


def set_plan(ws: "Workspace", goal: str, approach: str, nodes: list[dict]) -> dict[str, Any]:
    """Store the lesson map. A node is {id (a slug), title, node_id (a graph node, optional), requires [ids]}.
    A new plan replaces the old one and needs confirming again."""
    ids = [n["id"] for n in nodes]
    if len(set(ids)) != len(ids):
        raise ValueError("plan node ids must be unique")
    for n in nodes:
        missing = [r for r in n.get("requires") or [] if r not in ids]
        if missing:
            raise ValueError(f"plan node {n['id']} requires unknown nodes: {', '.join(missing)}")
    with _lock:
        d = load(ws)
        d["goal"] = goal
        d["plan"] = {"goal": goal, "approach": approach, "at": now(), "confirmed": False,
                     "nodes": [{"id": n["id"], "title": n.get("title") or n["id"], "node_id": n.get("node_id"),
                                "requires": list(n.get("requires") or [])} for n in nodes]}
        return _save(ws, d)


def confirm_plan(ws: "Workspace") -> dict[str, Any]:
    with _lock:
        d = load(ws)
        if not d["plan"]:
            raise ValueError("there is no plan to confirm")
        d["plan"]["confirmed"] = True
        return _save(ws, d)


def reset(ws: "Workspace") -> dict[str, Any]:
    with _lock:
        return _save(ws, _empty())


def summary(ws: "Workspace") -> dict[str, Any]:
    """What the agent reads back (`get_learner`): the goal, the nodes by state, and the plan."""
    d = load(ws)
    by_state: dict[str, list[dict]] = {s: [] for s in STATES}
    for nid, n in d["nodes"].items():
        by_state.setdefault(n["state"], []).append({"node_id": nid, "note": n.get("note"), "at": n.get("at")})
    return {"goal": d["goal"], "nodes": by_state, "probe": d["probe"], "plan": d["plan"], "updated": d["updated"]}
