"""`pi-ml-research` MCP server: the research's data and the workspace UI, as tools for any MCP client.

It is a thin client of the running backend (PMR_API, PMR_RESEARCH), so tool calls see the live
index and UI commands reach the open window. Tool names match the neurips-2026 MCP server where
the meaning is the same (search_papers, get_paper, get_question, get_answer).
"""
from __future__ import annotations

import os
from typing import Any, Literal
from urllib.parse import quote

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
    rows = _get("/papers", sort="added", limit=limit)["papers"]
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
def ui_show_map(ids: list[str] | None = None, map: Literal["topic", "problem", "method"] | None = None, text: str | None = None,
                category: str | None = None, paper_type: str | None = None, modal: bool = False) -> dict:
    """Show the paper map and change it: its layout, its filter, and highlight and zoom to papers. modal=true opens it over the chat to work on it together."""
    return _ui({"action": "show_map", "ids": ids, "map": map, "text": text, "category": category, "paper_type": paper_type, "modal": modal})


@mcp.tool()
def ui_open_pdf(paper_id: str, page: int | None = None, read: bool = False, modal: bool = False) -> dict:
    """Open a paper's PDF for the researcher, at a page. read=true also runs the reading layer (figures, tables, formulas, citations, authors marked on the pages). modal=true opens it over the chat to work on it together."""
    return _ui({"action": "open_pdf", "id": paper_id, "page": page, "read": read, "modal": modal})


@mcp.tool()
def read_pdf_layout(paper_id: str, page: int) -> dict:
    """What the PDF reading layer finds on one page: figures, tables, formulas and algorithms with captions, citations, authors and notes."""
    def strip(v):
        if isinstance(v, dict):
            return {k: strip(x) for k, x in v.items() if k not in ("rect", "rects")}
        return [strip(x) for x in v] if isinstance(v, list) else v
    return strip(_get("/pdf/ai/page", paper=paper_id, page=page))


@mcp.tool()
def ui_highlight_gap(method: str, dataset: str) -> dict:
    """Open the gap matrix and highlight one cell (method node id, dataset node id)."""
    return _ui({"action": "highlight_gap", "row": method, "col": dataset})


# ---- paper review (an AIP procedure) ----------------------------------------------------------------------


@mcp.tool()
def paper_review_start(paper_id: str) -> dict:
    """Review mode, or a /review command. Start the recorded review procedure for a paper of this research (it must have been added). Returns the first step for you to do."""
    return _send("POST", "/review", {"paper_id": paper_id})


@mcp.tool()
def paper_review_answer(run_id: str, answers: dict) -> dict:
    """Answer the paused step of a review with exactly the keys its `answer_with` names; returns the next step, or the finished result."""
    return _send("POST", f"/review/{run_id}", {"answers": answers})


@mcp.tool()
def procedure_start(procedure: Literal["literature_review", "gap_to_opportunity", "disagreement_check", "method_comparison",
                                       "novelty_check", "baseline_audit", "citation_accuracy", "reproduce"],
                    topic: str = "", paper_id: str = "") -> dict:
    """Start a recorded procedure. Research mode, with `topic`: literature_review, gap_to_opportunity, disagreement_check,
    method_comparison. Review mode, with the `paper_id` of a paper in the research: novelty_check, baseline_audit, reproduce,
    citation_accuracy. Returns the first step for you to do."""
    return _send("POST", "/procedure", {"procedure": procedure, "topic": topic, "paper_id": paper_id})


@mcp.tool()
def procedure_answer(run_id: str, answers: dict) -> dict:
    """Answer the paused step of a procedure with exactly the keys its `answer_with` names; returns the next step, or the finished result."""
    return _send("POST", f"/review/{run_id}", {"answers": answers})


@mcp.tool()
def create_branch(name: str, title: str = "") -> dict:
    """Start a new research branch (no spaces in the name) from the current step and check it out."""
    return _send("POST", "/branches", {"name": name, "title": title, "checkout": True})


@mcp.tool()
def checkout_branch(branch: str) -> dict:
    """Switch the research to another branch."""
    return _send("POST", "/checkout", {"branch": branch})


@mcp.tool()
def write_code(path: str, content: str, paper_id: str = "", note: str = "") -> dict:
    """Write a code file (.py, .md, .txt, .toml) into the checked-out research branch (not main). The app never runs it."""
    return _send("POST", "/code", {"path": path, "content": content, "paper_id": paper_id, "note": note})


@mcp.tool()
def list_code(branch: str | None = None) -> dict:
    """The code files of a research branch (default: the checked-out one), with their contents."""
    return _get("/code", branch=branch)


@mcp.tool()
def read_code(path: str, branch: str | None = None) -> dict:
    """Read one code file of a research branch (default: the checked-out one). `path` is relative, as list_code and write_code give it. These are local files: never fetch them by URL."""
    return _get("/code", branch=branch, path=path)


@mcp.tool()
def edit_code(path: str, old: str, new: str) -> dict:
    """Change one passage of a code file on the checked-out branch: `old` must be in it exactly once. Returns the changed lines."""
    return _send("POST", "/code/edit", {"path": path, "old": old, "new": new})


@mcp.tool()
def delete_code(path: str) -> dict:
    """Delete a code file from the checked-out branch. The branch's history keeps it."""
    return _send("DELETE", f"/code?path={quote(path)}")


@mcp.tool()
def ui_open_file(path: str, branch: str | None = None, start_line: int | None = None, end_line: int | None = None) -> dict:
    """Show a code file in the app's Files panel, with lines start_line..end_line highlighted."""
    _get("/code", branch=branch, path=path)
    return _ui({"action": "open_file", "path": path, "branch": branch, "start_line": start_line, "end_line": end_line})


@mcp.tool()
def github_sync_preview() -> dict:
    """What syncing this research to its private GitHub repository would publish. The app then shows a Push button: only the researcher can push."""
    return _get("/github")


# ---- citations -------------------------------------------------------------------------------------------


@mcp.tool()
def list_citations() -> list[dict]:
    """The research's citation list: key, title, authors, year, venue, arxiv/doi."""
    return _get("/citations")["citations"]


@mcp.tool()
def add_citation(paper_id: str | None = None, title: str | None = None, authors: list[str] | None = None, year: int | None = None,
                 venue: str | None = None, arxiv: str | None = None, doi: str | None = None, url: str | None = None, note: str | None = None) -> dict:
    """Add a work to the citation list. Prefer paper_id (a research or corpus paper): its fields are filled in. Otherwise give
    title, authors and year exactly as known; never invent them."""
    return _send("POST", "/citations", {k: v for k, v in locals().items() if v is not None})


@mcp.tool()
def remove_citation(key: str) -> dict:
    """Remove a work from the citation list by its citation key (or paper id)."""
    return _send("DELETE", f"/citations/{key}")


@mcp.tool()
def build_citations(format: Literal["bibtex", "apa", "markdown"] = "bibtex", keys: list[str] | None = None) -> str:
    """Build the bibliography (all, or the given keys) as BibTeX, APA or a Markdown list."""
    return _get("/citations/export", format=format, keys=",".join(keys) if keys else None)["text"]


# ---- PDFs and highlights ----------------------------------------------------------------------------------


@mcp.tool()
def read_pdf(paper_id: str, page: int = 1) -> dict:
    """The text of one page of a paper's PDF (and the page count). Read it before highlighting, to quote exactly."""
    return _get("/pdf/text", paper=paper_id, page=page)


@mcp.tool()
def highlight_text(paper_id: str, quote: str, note: str | None = None, page: int | None = None) -> dict:
    """Highlight a passage in a paper's PDF and show it to the researcher. `quote` must be copied word for word from the PDF."""
    row = _send("POST", "/highlights", {"paper_id": paper_id, "quote": quote, "note": note, "page": page})["highlight"]
    _ui({"action": "open_pdf", "id": paper_id, "page": row["page"], "highlight": row["id"]})
    return row


@mcp.tool()
def list_highlights(paper_id: str | None = None) -> list[dict]:
    """Highlighted passages in this research (optionally of one paper)."""
    return _get("/highlights", paper=paper_id)["highlights"]


@mcp.tool()
def remove_highlight(highlight_id: str) -> dict:
    """Remove a highlight by id."""
    return _send("DELETE", f"/highlights/{highlight_id}")


# ---- literature corpus (retrieval/, docs/retrieval.md) -----------------------------------------------------
# The whole indexed corpus (not this research): ~100K+ conference papers searched by question, method, problem,
# dataset, architecture, contribution, or by a paper. Same names as agent/src/tools/research.ts.

Mode = Literal["research", "review"]


def _lit(tool: str, **args) -> Any:
    r = httpx.post(f"{API}/api/retrieval/corpus_{tool}", json={k: v for k, v in args.items() if v is not None}, headers=HEADERS, timeout=180)
    if r.status_code >= 400:
        raise RuntimeError(f"{tool}: {r.json().get('detail', r.text)[:300]}")
    return r.json()


@mcp.tool()
def corpus_search_papers(query: str, k: int = 10, mode: Mode = "research", year_from: int | None = None, year_to: int | None = None,
                         venues: list[str] | None = None, method: str | None = None, problem: str | None = None,
                         dataset: str | None = None, contribution: str | None = None) -> dict:
    """Search the literature corpus with a natural-language research question. Understands years ("recent", "since 2022"), venues
    and the method / problem / dataset parts of the question; or pass those parts yourself. Hybrid (multi-vector + keywords), reranked.
    mode "research" explores (diverse, weakly related terms added); "review" is precise. Returns structured papers with scores and provenance."""
    return _lit("search_papers", query=query, k=k, mode=mode, year_from=year_from, year_to=year_to, venues=venues, method=method,
                problem=problem, dataset=dataset, contribution=contribution)


@mcp.tool()
def corpus_search_by_method(method: str, problem: str | None = None, k: int = 10, mode: Mode = "research", year_from: int | None = None) -> dict:
    """Papers that introduce, apply, extend or evaluate a method or algorithm, whatever they call it (aliases are normalised)."""
    return _lit("search_by_method", method=method, problem=problem, k=k, mode=mode, year_from=year_from)


@mcp.tool()
def corpus_search_by_problem(problem: str, method: str | None = None, k: int = 10, mode: Mode = "research", year_from: int | None = None) -> dict:
    """Papers addressing a research problem, even when they solve it with different methods."""
    return _lit("search_by_problem", problem=problem, method=method, k=k, mode=mode, year_from=year_from)


@mcp.tool()
def corpus_search_by_dataset(dataset: str, problem: str | None = None, k: int = 10, mode: Mode = "research") -> dict:
    """Papers evaluating on a dataset or benchmark (several: join with "and", e.g. "ImageNet and COCO")."""
    return _lit("search_by_dataset", dataset=dataset, problem=problem, k=k, mode=mode)


@mcp.tool()
def corpus_search_by_architecture(architecture: str, application: str | None = None, k: int = 10, mode: Mode = "research") -> dict:
    """Papers using a model architecture (e.g. "vision transformer"), optionally for an application ("medical imaging")."""
    return _lit("search_by_architecture", architecture=architecture, application=application, k=k, mode=mode)


@mcp.tool()
def corpus_search_by_contribution(contribution: str, k: int = 10, mode: Mode = "research") -> dict:
    """Papers whose claimed contribution matches ("proposes a new approach to improve sample efficiency")."""
    return _lit("search_by_contribution", contribution=contribution, k=k, mode=mode)


@mcp.tool()
def corpus_find_similar_papers(paper_id: str | None = None, title: str | None = None, text: str | None = None, k: int = 10,
                               mode: Mode = "review", cited_titles: list[str] | None = None) -> dict:
    """Related work for one paper, by research problem, method, contribution and abstract similarity. Give `paper_id`
    (a paper of this research such as arxiv:2407.01219, whose references are then left out, or a corpus id), or paste a title and/or abstract/content in `title`/`text` (used as a query only, never added to the corpus). Each hit lists the
    terms it shares with the query paper and those only one side has. `cited_titles` (what a manuscript already cites) are left out,
    so the rest are candidate missing references."""
    return _lit("find_similar_papers", paper_id=paper_id, title=title, text=text, k=k, mode=mode, cited_titles=cited_titles)


@mcp.tool()
def corpus_find_foundational_work(topic: str, k: int = 10) -> dict:
    """The earliest strongly relevant papers on a topic in the corpus (no citation counts exist, so this is not a citation ranking)."""
    return _lit("find_foundational_work", query=topic, k=k)


@mcp.tool()
def corpus_find_recent_work(topic: str, years: int = 2, k: int = 10, mode: Mode = "research") -> dict:
    """Relevant papers from the last `years` years."""
    return _lit("find_recent_work", query=topic, years=years, k=k, mode=mode)


@mcp.tool()
def corpus_compare_methods(methods: list[str], context: str | None = None, k: int = 5) -> dict:
    """Evidence for comparing two or more methods: top papers each, year span, tasks and datasets seen, and papers that surface for
    several methods (head-to-head candidates). Built from retrieval, not from reading the papers."""
    return _lit("compare_methods", methods=methods, context=context, k=k)


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
