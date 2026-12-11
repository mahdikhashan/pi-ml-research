"""`pi-ml-research` MCP server: the research's data and the workspace UI, as tools for any MCP client.

It is a thin client of the running backend (PMR_API, PMR_RESEARCH), so tool calls see the live
index and UI commands reach the open window. Tool names match the neurips-2026 MCP server where
the meaning is the same (search_papers, get_paper, get_question, get_answer).
"""
from __future__ import annotations

import os
from typing import Any, Literal

import httpx
from mcp.server.mcpserver import MCPServer

from .paths import env

API = env("API", "http://127.0.0.1:8765")
SLUG = env("RESEARCH", "")
HEADERS = {"X-PMR-Author": "chat"}  # trajectory steps made through these tools are the chat's

mcp = MCPServer(
    "pi-ml-research",
    version="0.1.0",
    instructions=(
        "Tools over the researcher's current research workspace in the pi-ml-research: papers with "
        "extracted methods, datasets and lineage; research questions with checked answers (convergence, contested, "
        "gaps); a method x dataset coverage matrix; saved opportunities. ui_* tools drive the workspace the "
        "researcher is looking at. Paper ids look like 'arxiv:1706.03762' or 'p156764'; method nodes 'm:<key>', "
        "dataset nodes 'd:<key>', questions 'q:<id>'. Nodes carry ledger timestamps (added_at, updated_at, added_by, "
        "added_step) and get_node returns the node's step history; recent_changes lists the newest trajectory changes."
    ),
)


def _get(path: str, **params) -> Any:
    r = httpx.get(f"{API}/api/r/{SLUG}{path}", params={k: v for k, v in params.items() if v is not None}, headers=HEADERS,
                  timeout=60)
    r.raise_for_status()
    return r.json()


def _send(method: str, path: str, body: Any = None) -> Any:
    r = httpx.request(method, f"{API}/api/r/{SLUG}{path}", json=body, headers=HEADERS, timeout=60)
    r.raise_for_status()
    return r.json()


def _ui(command: dict) -> dict:
    return _send("POST", "/ui", command)


# ---- reading ------------------------------------------------------------------------------------------


@mcp.tool()
def list_papers(limit: int = 200) -> list[dict]:
    """Every visible paper in the research, most recently added first: id, title, year, type, category,
    #methods, #datasets, added_at (ISO timestamp of when it entered this research)."""
    rows = _get("/papers")["papers"]
    rows.sort(key=lambda r: r.get("added_at") or "", reverse=True)
    keep = ("id", "title", "year", "paper_type", "category", "n_methods", "n_datasets", "origin", "added_at")
    return [{k: r.get(k) for k in keep} for r in rows[:limit]]


@mcp.tool()
def recent_changes(limit: int = 20, kind: Literal["papers", "methods", "questions", "opportunities", "analysis"] | None = None) -> list[dict]:
    """Most recent trajectory changes on the checked-out branch (newest first): step_id, at (ISO timestamp),
    author, kind, branch, title, and the affected nodes with labels. kind="papers" lists papers added/removed/restored."""
    return _get("/changes", limit=limit, kind=kind)["changes"]


@mcp.tool()
def search_papers(query: str, limit: int = 10) -> list[dict]:
    """BM25 keyword search over papers in this research (title, keywords, summary, problem, method, entity names)."""
    return _get("/search", q=query, k=limit, kind="paper")["hits"]


@mcp.tool()
def search_entities(query: str, kind: Literal["method", "dataset", "task"] | None = None, limit: int = 10) -> list[dict]:
    """Keyword search over methods, datasets and tasks (node ids m:/d:/t:)."""
    hits = []
    for k in [kind] if kind else ["method", "dataset", "task"]:
        hits += _get("/search", q=query, k=limit, kind=k)["hits"]
    return sorted(hits, key=lambda h: -h["score"])[:limit]


@mcp.tool()
def get_paper(paper_id: str, detail: bool = True) -> dict:
    """A paper record: NeurIPS-style fields plus methods (role, source/lineage, evidence), datasets, metrics,
    limitations and future work. detail=False returns the short fields only."""
    p = _get(f"/papers/{paper_id}")
    if not detail:
        keep = ("id", "title", "year", "paper_type", "summary", "problem_statement", "category", "question_ids", "added_at")
        p = {k: p.get(k) for k in keep} | {"methods": [m["key"] for m in p.get("methods", [])],
                                            "datasets": [d["key"] for d in p.get("datasets", [])]}
    else:
        p.pop("references", None)
    return p


@mcp.tool()
def get_node(node_id: str) -> dict:
    """Any graph node (paper, method m:..., dataset d:..., task t:..., question q:..., ref) with its direct
    neighbours. Node attrs carry ledger timestamps: added_at, added_by, added_step, updated_at. `history` lists
    the trajectory steps that introduced, changed, removed or restored it (newest first)."""
    return _get(f"/node/{node_id}")


@mcp.tool()
def lineage(node_id: str, depth: int = 3, direction: Literal["up", "down", "both"] = "up") -> dict:
    """Lineage subgraph from a node. up = ancestors (paper -> methods it uses -> papers they originate in),
    down = descendants (who builds on it), both."""
    return _get("/subgraph", seeds=node_id, depth=depth, direction=direction)


@mcp.tool()
def lineage_path(a: str, b: str) -> dict:
    """Shortest path between two nodes in the research graph (shows how two papers connect)."""
    return _get("/path", a=a, b=b)


@mcp.tool()
def similar(paper_id: str, k: int = 10, by: Literal["paper", "problem", "method_text"] = "paper") -> list[dict]:
    """Nearest papers by embedding: by topic (paper), by problem statement, or by methodology."""
    return _get("/similar", id=paper_id, k=k, field=by)["similar"]


@mcp.tool()
def gap_matrix(rows: Literal["method", "dataset", "task"] = "method", cols: Literal["method", "dataset", "task"] = "dataset",
               paper_ids: list[str] | None = None) -> dict:
    """Co-occurrence matrix over visible papers (e.g. method x dataset). Empty cells inside well-filled rows and
    columns are candidate gaps. Each filled cell lists the papers."""
    return _get("/coverage", row=rows, col=cols, papers=",".join(paper_ids) if paper_ids else None)


@mcp.tool()
def list_questions(limit: int = 50) -> list[dict]:
    """Research questions in this research (shared problems), most papers first, with status, added_at and bottom line."""
    keep = ("id", "label", "question", "n_papers", "status", "answered", "added_at", "bottom_line", "origin")
    return [{k: q.get(k) for k in keep} for q in _get("/questions")["questions"][:limit]]


@mcp.tool()
def get_question(question_id: str) -> dict:
    """A research question, its papers, approaches and (if answered) its checked answer."""
    return _get(f"/questions/{question_id}")


@mcp.tool()
def get_answer(question_id: str) -> dict:
    """The checked answer of a question: bottom_line, convergence, contested, isolated, gaps, verification."""
    return _get(f"/questions/{question_id}").get("answer") or {"error": "no answer yet; run_analysis first"}


@mcp.tool()
def list_opportunities() -> list[dict]:
    """Saved research opportunities with their evidence."""
    return _get("/opportunities")["opportunities"]


# ---- changing the research ---------------------------------------------------------------------------------


@mcp.tool()
def add_papers(inputs: list[str]) -> dict:
    """Add papers by arXiv id/URL, PDF path or title. Runs the ingest pipeline in the background; the
    workspace updates live as each paper finishes."""
    jobs = _send("POST", "/papers", {"inputs": inputs})["jobs"]
    return {"queued": [j["label"] for j in jobs]}


@mcp.tool()
def remove_node(node_id: str) -> dict:
    """Remove a paper or entity from this research (undoable with restore_node). Does not delete the library copy."""
    d = _send("DELETE", f"/nodes/{node_id}")
    return {"removed_nodes": d["removed_nodes"]}


@mcp.tool()
def restore_node(node_id: str) -> dict:
    """Undo remove_node."""
    d = _send("POST", f"/nodes/{node_id}/restore")
    return {"added_nodes": [n["id"] for n in d["added_nodes"]]}


@mcp.tool()
def list_jobs(active_only: bool = True) -> list[dict]:
    """This research's background jobs (ingest, analysis, imports) with their ids and status. By default only the
    queued and running ones."""
    return _get("/jobs", active=active_only or None)["jobs"]


@mcp.tool()
def cancel_job(job_id: str) -> dict:
    """Stop a queued or running job of this research by id (see list_jobs), for example a stuck extraction. A running
    job stops its model call and ends as cancelled; cancelled jobs can be retried from the Jobs page."""
    return _send("POST", f"/jobs/{job_id}/cancel")


@mcp.tool()
def run_analysis() -> dict:
    """Recompute research questions, checked answers, maps and opportunities (takes a few minutes)."""
    j = _send("POST", "/analyze")
    return {"job": j["id"], "status": j["status"]}


@mcp.tool()
def get_method(node_id: str) -> dict:
    """One method (node id m:…): origin, the paper that introduced it, evidence, who uses or extends it, datasets,
    results, and the limitations and future work that came with it."""
    return _get(f"/entity/{node_id if node_id.startswith('m:') else 'm:' + node_id}")


@mcp.tool()
def get_dataset(node_id: str) -> dict:
    """One dataset (node id d:…): origin, who introduced it, the papers and methods evaluated on it, results."""
    return _get(f"/entity/{node_id if node_id.startswith('d:') else 'd:' + node_id}")


@mcp.tool()
def compare(ids: list[str]) -> dict:
    """Side by side, 2 to 5 papers, or methods, or datasets (all of one kind)."""
    return _get("/compare", ids=",".join(ids))


@mcp.tool()
def topic_overview(scope: str | None = None) -> dict:
    """An overview of an area: problems, main methods with their source papers, datasets, a timeline, and what the
    checked answers say is agreed, contested and open. scope: empty (everything), a category name or a question id."""
    return _get("/overview", scope=scope)


@mcp.tool()
def reading_list(goal: str | None = None, limit: int = 12) -> dict:
    """An order to read in: foundations first, then the papers that build on them, then the newest, each with a reason.
    goal (a paper or method id) limits it to what leads to that goal."""
    return _get("/reading-list", goal=goal, limit=limit)


@mcp.tool()
def create_branch(name: str, title: str = "", from_step: str | None = None) -> dict:
    """Start a branch (checked out) to try something without touching main."""
    return _send("POST", "/branches", {"name": name, "title": title, "from": from_step, "kind": "branch", "checkout": True})


@mcp.tool()
def ask_question(question: str, label: str | None = None, paper_ids: list[str] | None = None) -> dict:
    """Record the researcher's own question on its own q/<label> branch (checked out)."""
    return _send("POST", "/questions", {"question": question, "label": label, "paper_ids": paper_ids or []})


@mcp.tool()
def add_method(name: str, description: str = "", builds_on: list[str] | None = None, formalization: str | None = None,
               basis: Literal["method", "citation"] = "method") -> dict:
    """Add the researcher's own method on its own m/<key> branch. builds_on: ids of papers or methods that exist."""
    return _send("POST", "/methods", {"name": name, "description": description, "builds_on": builds_on or [],
                                      "formalization": formalization, "basis": basis})


@mcp.tool()
def add_dataset(name: str, description: str = "", related: list[str] | None = None) -> dict:
    """Add a dataset the papers do not cover on its own d/<key> branch. related: ids of the papers or methods it is for."""
    return _send("POST", "/datasets", {"name": name, "description": description, "related": related or []})


@mcp.tool()
def fork_research(name: str, step: str | None = None) -> dict:
    """Copy this research at a step (default the tip) into a new research."""
    return _send("POST", "/fork", {"name": name, "step": step})


@mcp.tool()
def save_opportunity(title: str, kind: Literal["combine", "transfer", "fix_limitation", "new_benchmark", "formalize", "resolve_conflict"],
                     rationale: str, supporting_evidence: list[dict], related_methods: list[str] | None = None,
                     related_datasets: list[str] | None = None, novelty_check: str | None = None) -> dict:
    """Save a research opportunity. supporting_evidence: [{"paper": id, "evidence": quote}]."""
    return _send("POST", "/opportunities", {
        "title": title, "kind": kind, "rationale": rationale, "supporting_evidence": supporting_evidence,
        "related_methods": related_methods or [], "related_datasets": related_datasets or [],
        "novelty_check": novelty_check, "from": {"saved_by": "chat"}})


# ---- driving the workspace ---------------------------------------------------------------------------------


@mcp.tool()
def ui_set_view(view: Literal["explorer", "lineage"], tab: Literal["papers", "questions", "categories", "opportunities"] | None = None,
                map: Literal["topic", "problem", "method"] | None = None) -> dict:
    """Switch the workspace view (Explorer tabs or Lineage) and the map layout."""
    return _ui({"action": "set_view", "view": view, "tab": tab, "map": map})


@mcp.tool()
def ui_focus(node_id: str) -> dict:
    """Open a paper, question or entity in the workspace and centre it."""
    return _ui({"action": "focus", "id": node_id})


@mcp.tool()
def ui_select(ids: list[str]) -> dict:
    """Select and highlight a set of papers/nodes on the map and in the list."""
    return _ui({"action": "select", "ids": ids})


@mcp.tool()
def ui_show_lineage(ids: list[str], depth: int = 2, direction: Literal["up", "down", "both"] = "up") -> dict:
    """Open the Lineage view seeded with these nodes."""
    return _ui({"action": "show_lineage", "ids": ids, "depth": depth, "direction": direction})


@mcp.tool()
def ui_filter(text: str | None = None, category: str | None = None, paper_type: str | None = None) -> dict:
    """Filter the paper list and map. Empty arguments clear the filter."""
    return _ui({"action": "filter", "text": text, "category": category, "paper_type": paper_type})


@mcp.tool()
def ui_highlight_gap(method: str, dataset: str) -> dict:
    """Open the gap matrix and highlight one cell (method node id, dataset node id)."""
    return _ui({"action": "highlight_gap", "row": method, "col": dataset})


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
