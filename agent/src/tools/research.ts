// Research tools for the pi agent: the current research's data and the workspace UI, over the backend
// HTTP API. Same names and meaning as backend/python/pi_ml_research/mcp_server.py (which stays for
// external MCP clients). pi validates arguments against these schemas before `execute` runs.
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { StringEnum } from "@earendil-works/pi-ai";
import { arr, bool, int, obj, opt, str, unsafe } from "@earendil-works/pi-schema";

export interface ResearchContext {
  api: string; // backend base URL, e.g. http://127.0.0.1:8765
  slug: string; // research slug
}

type Run = (args: any, ctx: ResearchContext, signal?: AbortSignal) => Promise<unknown>;

const MAX_CHARS = 60_000;

async function call(ctx: ResearchContext, method: string, path: string, opts: { query?: Record<string, unknown>; body?: unknown; signal?: AbortSignal } = {}): Promise<unknown> {
  const url = new URL(`${ctx.api}/api/r/${ctx.slug}${path}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  const r = await fetch(url, {
    method,
    headers: opts.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

const get = (ctx: ResearchContext, path: string, query?: Record<string, unknown>, signal?: AbortSignal) => call(ctx, "GET", path, { query, signal });
const ui = (ctx: ResearchContext, command: Record<string, unknown>, signal?: AbortSignal) => call(ctx, "POST", "/ui", { body: command, signal });
const enc = encodeURIComponent;

function tool(name: string, label: string, description: string, parameters: object, run: Run, getCtx: () => ResearchContext): AgentTool {
  return {
    name,
    label,
    description,
    parameters,
    executionMode: name.startsWith("ui_") || ["add_papers", "save_opportunity", "cancel_job", "add_citation", "remove_citation", "highlight_text", "remove_highlight", "paper_review_start", "paper_review_answer", "procedure_start", "procedure_answer", "write_code", "edit_code", "delete_code", "create_branch", "checkout_branch"].includes(name) ? "sequential" : "parallel",
    async execute(_id, params, signal): Promise<AgentToolResult<any>> {
      const result = await run(params ?? {}, getCtx(), signal);
      let text = typeof result === "string" ? result : JSON.stringify(result);
      if (text.length > MAX_CHARS) text = `${text.slice(0, MAX_CHARS)}\n… (truncated)`;
      return { content: [{ type: "text", text }], details: { tool: name } };
    },
  };
}

const VIEW = StringEnum(["explorer", "lineage"]);
const TAB = StringEnum(["papers", "questions", "categories", "opportunities"]);
const MAP = StringEnum(["topic", "problem", "method"]);
const DIR = StringEnum(["up", "down", "both"]);
const AXIS = StringEnum(["method", "dataset", "task"]);
const KIND = StringEnum(["combine", "transfer", "fix_limitation", "new_benchmark", "formalize", "resolve_conflict"]);

// Literature corpus tools: the whole indexed corpus, not this research. Same names and meaning as the
// corpus_* tools in backend/python/pi_ml_research/mcp_server.py; one backend endpoint serves them all.
async function lit(ctx: ResearchContext, name: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const clean = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined && v !== null && v !== ""));
  const r = await fetch(`${ctx.api}/api/retrieval/corpus_${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(clean), signal });
  const text = await r.text();
  if (!r.ok) {
    let detail = text;
    try { detail = JSON.parse(text).detail ?? text; } catch { /* keep the raw text */ }
    throw new Error(`corpus_${name}: ${String(detail).slice(0, 300)}`);
  }
  return JSON.parse(text);
}

const MODE = StringEnum(["research", "review"]);
const LIT_COMMON = { k: opt(int({ minimum: 1, maximum: 50 })), mode: opt(MODE), year_from: opt(int({ minimum: 1990, maximum: 2100 })) };

export function researchTools(getCtx: () => ResearchContext): AgentTool[] {
  const t = (name: string, label: string, description: string, parameters: object, run: Run) => tool(name, label, description, parameters, run, getCtx);
  return [
    // ---- reading -------------------------------------------------------------------------------
    t("list_papers", "list papers", "Every visible paper in the research, most recently added first: id, title, year, type, category, #methods, #datasets, added_at (ISO timestamp of when it entered this research).",
      obj({ limit: opt(int({ minimum: 1, maximum: 2000 })) }),
      async (a, c, s) => {
        const rows = ((await get(c, "/papers", { sort: "added", limit: a.limit ?? 200 }, s)) as any).papers as any[];
        rows.sort((x, y) => String(y.added_at ?? "").localeCompare(String(x.added_at ?? "")));
        return rows.slice(0, a.limit ?? 200).map((r) => ({ id: r.id, title: r.title, year: r.year, paper_type: r.paper_type, category: r.category, n_methods: r.n_methods, n_datasets: r.n_datasets, origin: r.origin, added_at: r.added_at ?? null }));
      }),
    t("recent_changes", "read recent changes", "Most recent trajectory changes on the checked-out branch (newest first): step_id, at (ISO timestamp), author, kind, branch, title, and affected nodes with labels. kind='papers' lists papers added/removed/restored.",
      obj({ limit: opt(int({ minimum: 1, maximum: 200 })), kind: opt(StringEnum(["papers", "methods", "questions", "opportunities", "analysis"])) }),
      async (a, c, s) => ((await get(c, "/changes", { limit: a.limit ?? 20, kind: a.kind }, s)) as any).changes),
    t("search_papers", "search papers", "BM25 keyword search over papers in this research (title, keywords, summary, problem, method, entity names).",
      obj({ query: str(), limit: opt(int({ minimum: 1, maximum: 50 })) }),
      async (a, c, s) => ((await get(c, "/search", { q: a.query, k: a.limit ?? 10, kind: "paper" }, s)) as any).hits),
    t("search_entities", "search methods/datasets", "Keyword search over methods, datasets and tasks (node ids m:/d:/t:).",
      obj({ query: str(), kind: opt(AXIS), limit: opt(int({ minimum: 1, maximum: 50 })) }),
      async (a, c, s) => {
        const kinds = a.kind ? [a.kind] : ["method", "dataset", "task"];
        const hits = (await Promise.all(kinds.map((k: string) => get(c, "/search", { q: a.query, k: a.limit ?? 10, kind: k }, s)))).flatMap((r: any) => r.hits);
        return hits.sort((x: any, y: any) => y.score - x.score).slice(0, a.limit ?? 10);
      }),
    t("get_paper", "read paper", "A paper record: summary, problem, methodology, results, methods (role, source/lineage, evidence), datasets, metrics, limitations, future work. detail=false returns short fields only.",
      obj({ paper_id: str(), detail: opt(StringEnum(["true", "false"])) }),
      async (a, c, s) => {
        const p = (await get(c, `/papers/${enc(a.paper_id)}`, undefined, s)) as any;
        delete p.references;
        if (a.detail === "false") {
          return { id: p.id, title: p.title, year: p.year, paper_type: p.paper_type, summary: p.summary, problem_statement: p.problem_statement, category: p.category, question_ids: p.question_ids, added_at: p.added_at ?? null, methods: (p.methods ?? []).map((m: any) => m.key), datasets: (p.datasets ?? []).map((d: any) => d.key) };
        }
        return p;
      }),
    t("get_node", "read node", "Any graph node (paper, method m:…, dataset d:…, task t:…, question q:…, cited ref) with its direct neighbours, ledger timestamps in attrs (added_at, added_by, added_step, updated_at) and step history.",
      obj({ node_id: str() }), async (a, c, s) => get(c, `/node/${enc(a.node_id)}`, undefined, s)),
    t("lineage", "trace lineage", "Lineage subgraph from a node. up = ancestors (paper → methods it uses → papers they originate in), down = descendants (who builds on it), both.",
      obj({ node_id: str(), depth: opt(int({ minimum: 1, maximum: 4 })), direction: opt(DIR) }),
      async (a, c, s) => get(c, "/subgraph", { seeds: a.node_id, depth: a.depth ?? 3, direction: a.direction ?? "up" }, s)),
    t("lineage_path", "lineage path", "Shortest path between two nodes in the research graph (how two papers connect).",
      obj({ a: str(), b: str() }), async (a, c, s) => get(c, "/path", { a: a.a, b: a.b }, s)),
    t("similar", "find similar", "Nearest papers by embedding: by topic (paper), by problem statement, or by methodology.",
      obj({ paper_id: str(), k: opt(int({ minimum: 1, maximum: 50 })), by: opt(StringEnum(["paper", "problem", "method_text"])) }),
      async (a, c, s) => ((await get(c, "/similar", { id: a.paper_id, k: a.k ?? 10, field: a.by ?? "paper" }, s)) as any).similar),
    t("gap_matrix", "read gap matrix", "Co-occurrence matrix over visible papers (e.g. method × dataset). Empty cells inside well-filled rows and columns are candidate gaps. Filled cells list their papers.",
      obj({ rows: opt(AXIS), cols: opt(AXIS), paper_ids: opt(arr(str())) }),
      async (a, c, s) => get(c, "/coverage", { row: a.rows ?? "method", col: a.cols ?? "dataset", papers: a.paper_ids?.join(",") }, s)),
    t("list_questions", "list questions", "Research questions in this research (shared problems), most papers first, with status, added_at and bottom line.",
      obj({ limit: opt(int({ minimum: 1, maximum: 900 })) }),
      async (a, c, s) => (((await get(c, "/questions", undefined, s)) as any).questions as any[]).slice(0, a.limit ?? 50).map((q) => ({ id: q.id, label: q.label, question: q.question, n_papers: q.n_papers, status: q.status, answered: q.answered, added_at: q.added_at ?? null, bottom_line: q.bottom_line, origin: q.origin }))),
    t("get_question", "read question", "A research question, its papers and approaches, and its checked answer if any.",
      obj({ question_id: str() }), async (a, c, s) => get(c, `/questions/${enc(a.question_id)}`, undefined, s)),
    t("get_answer", "read answer", "The checked answer of a question: bottom_line, convergence, contested, isolated, gaps, verification.",
      obj({ question_id: str() }),
      async (a, c, s) => ((await get(c, `/questions/${enc(a.question_id)}`, undefined, s)) as any).answer ?? { error: "no answer yet; run_analysis first" }),
    t("list_opportunities", "list opportunities", "Saved research opportunities with their evidence.",
      obj({}), async (_a, c, s) => ((await get(c, "/opportunities", undefined, s)) as any).opportunities),

    // ---- changing the research -------------------------------------------------------------------
    t("add_papers", "add papers", "Add papers by arXiv id/URL, PDF path or title. The ingest pipeline runs in the background; the workspace updates live as each paper finishes.",
      obj({ inputs: arr(str(), { minItems: 1 }) }),
      async (a, c, s) => ({ queued: (((await call(c, "POST", "/papers", { body: { inputs: a.inputs }, signal: s })) as any).jobs as any[]).map((j) => j.label) })),
    t("run_analysis", "start analysis", "Recompute research questions, checked answers, maps and opportunities (runs in the background for a few minutes).",
      obj({}), async (_a, c, s) => {
        const j = (await call(c, "POST", "/analyze", { signal: s })) as any;
        return { job: j.id, status: j.status };
      }),
    t("list_jobs", "list jobs", "This research's background jobs (ingest, analysis, imports) with their ids and status. By default only the queued and running ones.",
      obj({ active_only: opt(StringEnum(["true", "false"])) }),
      async (a, c, s) => ((await get(c, "/jobs", { active: a.active_only === "false" ? undefined : "true" }, s)) as any).jobs),
    t("cancel_job", "stop job", "Stop a queued or running job of this research by id (see list_jobs), for example a stuck extraction. A running job stops its model call and ends as cancelled; it can be retried from the Jobs page.",
      obj({ job_id: str() }),
      async (a, c, s) => call(c, "POST", `/jobs/${enc(a.job_id)}/cancel`, { signal: s })),
    t("save_opportunity", "save opportunity", "Save a research opportunity with its evidence.",
      obj({
        title: str(), kind: KIND, rationale: str(),
        supporting_evidence: arr(obj({ paper: str(), evidence: str() })),
        related_methods: opt(arr(str())), related_datasets: opt(arr(str())), novelty_check: opt(str()),
      }),
      async (a, c, s) => call(c, "POST", "/opportunities", { signal: s, body: { ...a, related_methods: a.related_methods ?? [], related_datasets: a.related_datasets ?? [], from: { saved_by: "chat" } } })),

    // ---- driving the workspace ---------------------------------------------------------------------
    t("ui_set_view", "switched view", "Switch the workspace view (Explorer tabs or Lineage) and the map layout.",
      obj({ view: VIEW, tab: opt(TAB), map: opt(MAP) }), async (a, c, s) => ui(c, { action: "set_view", ...a }, s)),
    t("ui_focus", "opened", "Open a paper, question or entity in the workspace and centre it.",
      obj({ node_id: str() }), async (a, c, s) => ui(c, { action: "focus", id: a.node_id }, s)),
    t("ui_select", "selected", "Select and highlight a set of papers/nodes on the map and in the list.",
      obj({ ids: arr(str()) }), async (a, c, s) => ui(c, { action: "select", ids: a.ids }, s)),
    t("ui_show_lineage", "opened lineage", "Open the Lineage view seeded with these nodes.",
      obj({ ids: arr(str(), { minItems: 1 }), depth: opt(int({ minimum: 1, maximum: 4 })), direction: opt(DIR) }),
      async (a, c, s) => ui(c, { action: "show_lineage", ids: a.ids, depth: a.depth ?? 2, direction: a.direction ?? "up" }, s)),
    t("ui_filter", "filtered", "Filter the paper list and map. Empty arguments clear the filter.",
      obj({ text: opt(str()), category: opt(str()), paper_type: opt(str()) }), async (a, c, s) => ui(c, { action: "filter", ...a }, s)),
    t("ui_show_map", "showed the map", "Show the paper map and change it: its layout, its filter, and highlight and zoom to papers. modal=true opens it over the chat to work on it together.",
      obj({ ids: opt(arr(str())), map: opt(MAP), text: opt(str()), category: opt(str()), paper_type: opt(str()), modal: opt(bool()) }),
      async (a, c, s) => ui(c, { action: "show_map", ...a }, s)),
    t("ui_open_pdf", "opened PDF", "Open a paper's PDF for the researcher, at a page. read=true also runs the reading layer (figures, tables, formulas, citations, authors marked on the pages). modal=true opens it over the chat to work on it together.",
      obj({ paper_id: str(), page: opt(int({ minimum: 1 })), read: opt(bool()), modal: opt(bool()) }),
      async (a, c, s) => ui(c, { action: "open_pdf", id: a.paper_id, page: a.page, read: a.read, modal: a.modal }, s)),
    t("ui_highlight_gap", "highlighted gap", "Open the gap matrix and highlight one cell (method node id, dataset node id).",
      obj({ method: str(), dataset: str() }), async (a, c, s) => ui(c, { action: "highlight_gap", row: a.method, col: a.dataset }, s)),
    // ---- citations -----------------------------------------------------------------------------
    t("list_citations", "list citations", "The research's citation list: key, title, authors, year, venue, arxiv/doi.",
      obj({}), async (_a, c, s) => ((await get(c, "/citations", undefined, s)) as any).citations),
    t("add_citation", "add citation", "Add a work to the citation list. Prefer paper_id (a research or corpus paper): its fields are filled in. Otherwise give title, authors and year exactly as known; never invent them.",
      obj({ paper_id: opt(str()), title: opt(str()), authors: opt(arr(str())), year: opt(int({ minimum: 1800, maximum: 2100 })), venue: opt(str()), arxiv: opt(str()), doi: opt(str()), url: opt(str()), note: opt(str()) }),
      async (a, c, s) => call(c, "POST", "/citations", { body: a, signal: s })),
    t("remove_citation", "remove citation", "Remove a work from the citation list by its citation key (or paper id).",
      obj({ key: str() }), async (a, c, s) => call(c, "DELETE", `/citations/${enc(a.key)}`, { signal: s })),
    t("build_citations", "build citations", "Build the bibliography (all of it, or the given keys) as BibTeX, APA or a Markdown list. Give the researcher the returned text in a code block.",
      obj({ format: opt(StringEnum(["bibtex", "apa", "markdown"])), keys: opt(arr(str())) }),
      async (a, c, s) => ((await get(c, "/citations/export", { format: a.format ?? "bibtex", keys: a.keys?.join(",") }, s)) as any).text),
    // ---- PDFs and highlights ---------------------------------------------------------------------
    t("read_pdf", "read PDF page", "The text of one page of a paper's PDF, with the page count. Read it before highlighting, so you can quote exactly.",
      obj({ paper_id: str(), page: opt(int({ minimum: 1 })) }), async (a, c, s) => get(c, "/pdf/text", { paper: a.paper_id, page: a.page ?? 1 }, s)),
    t("read_pdf_layout", "read PDF layout", "What the PDF reading layer finds on one page: figures, tables, formulas and algorithms with captions, citations, authors and notes.",
      obj({ paper_id: str(), page: int({ minimum: 1 }) }),
      async (a, c, s) => JSON.stringify(await get(c, "/pdf/ai/page", { paper: a.paper_id, page: a.page }, s), (k, v) => (k === "rect" || k === "rects" ? undefined : v))),
    // ---- paper review (an AIP procedure) ----------------------------------------------------------
    t("paper_review_start", "started review", "Review mode, or a /review command. Start the recorded review procedure for a paper of this research (it must have been added). Returns the first step for you to do.",
      obj({ paper_id: str() }), async (a, c, s) => call(c, "POST", "/review", { body: a, signal: s })),
    t("paper_review_answer", "review step", "Answer the paused step of a review with exactly the keys its `answer_with` names; returns the next step, or the finished result.",
      obj({ run_id: str(), answers: unsafe({ type: "object", additionalProperties: true }) }), async (a, c, s) => call(c, "POST", `/review/${enc(a.run_id)}`, { body: { answers: a.answers }, signal: s })),
    // ---- the other procedures (AIP) ----------------------------------------------------------------
    t("procedure_start", "started procedure", "Start a recorded procedure. Research mode, with `topic`: literature_review, gap_to_opportunity, disagreement_check, method_comparison. Review mode, with the `paper_id` of a paper in the research: novelty_check, baseline_audit, citation_accuracy, reproduce. Returns the first step for you to do.",
      obj({ procedure: StringEnum(["literature_review", "gap_to_opportunity", "disagreement_check", "method_comparison", "novelty_check", "baseline_audit", "citation_accuracy", "reproduce"]), topic: opt(str()), paper_id: opt(str()) }),
      async (a, c, s) => call(c, "POST", "/procedure", { body: a, signal: s })),
    t("procedure_answer", "procedure step", "Answer the paused step of a procedure with exactly the keys its `answer_with` names; returns the next step, or the finished result.",
      obj({ run_id: str(), answers: unsafe({ type: "object", additionalProperties: true }) }), async (a, c, s) => call(c, "POST", `/review/${enc(a.run_id)}`, { body: { answers: a.answers }, signal: s })),
    t("create_branch", "created branch", "Start a new research branch (no spaces in the name) from the current step and check it out.",
      obj({ name: str(), title: opt(str()) }), async (a, c, s) => call(c, "POST", "/branches", { body: { ...a, checkout: true }, signal: s })),
    t("checkout_branch", "switched branch", "Switch the research to another branch.",
      obj({ branch: str() }), async (a, c, s) => call(c, "POST", "/checkout", { body: a, signal: s })),
    t("write_code", "wrote code", "Write a code file (.py, .md, .txt, .toml) into the checked-out research branch (not main). The app never runs it.",
      obj({ path: str(), content: str(), paper_id: opt(str()), note: opt(str()) }), async (a, c, s) => call(c, "POST", "/code", { body: a, signal: s })),
    t("list_code", "listed code", "The code files of a research branch (default: the checked-out one), with their contents.",
      obj({ branch: opt(str()) }), async (a, c, s) => get(c, "/code", { branch: a.branch }, s)),
    t("read_code", "read code", "Read one code file of a research branch (default: the checked-out one). `path` is relative, as list_code and write_code give it. These are local files: read them with this tool, never with fetch_content or a file:// URL.",
      obj({ path: str(), branch: opt(str()) }), async (a, c, s) => get(c, "/code", { path: a.path, branch: a.branch }, s)),
    t("edit_code", "edited code", "Change one passage of a code file on the checked-out branch: `old` must be in it exactly once (copy it from read_code). Returns the changed lines; show them with ui_open_file.",
      obj({ path: str(), old: str(), new: str() }), async (a, c, s) => call(c, "POST", "/code/edit", { body: a, signal: s })),
    t("delete_code", "deleted code", "Delete a code file from the checked-out branch. The branch's history keeps it. Delete only what the researcher asked for, or what you wrote in this reply and no longer need.",
      obj({ path: str() }), async (a, c, s) => call(c, "DELETE", "/code", { query: { path: a.path }, signal: s })),
    t("ui_open_file", "opened file", "Show a code file in the Files panel on the right, with lines start_line..end_line highlighted. Use it to point the researcher at what you wrote, changed or are talking about.",
      obj({ path: str(), branch: opt(str()), start_line: opt(int({ minimum: 1 })), end_line: opt(int({ minimum: 1 })) }),
      async (a, c, s) => {
        await get(c, "/code", { path: a.path, branch: a.branch }, s); // the file is there, or say so
        return ui(c, { action: "open_file", ...a }, s);
      }),
    t("github_sync_preview", "prepared GitHub sync", "What syncing this research to its private GitHub repository would publish. The app then shows a Push button: only the researcher can push.",
      obj({}), async (a, c, s) => get(c, "/github", {}, s)),
    t("highlight_text", "highlighted", "Highlight a passage in a paper's PDF and show it to the researcher in the PDF viewer. `quote` must be copied word for word from the PDF (use read_pdf). Add a short note saying why it matters.",
      obj({ paper_id: str(), quote: str(), note: opt(str()), page: opt(int({ minimum: 1 })) }),
      async (a, c, s) => {
        const row = ((await call(c, "POST", "/highlights", { body: a, signal: s })) as any).highlight;
        await ui(c, { action: "open_pdf", id: a.paper_id, page: row.page, highlight: row.id }, s);
        return row;
      }),
    t("list_highlights", "list highlights", "Highlighted passages in this research, optionally of one paper.",
      obj({ paper_id: opt(str()) }), async (a, c, s) => ((await get(c, "/highlights", { paper: a.paper_id }, s)) as any).highlights),
    t("remove_highlight", "remove highlight", "Remove a highlight by id.",
      obj({ highlight_id: str() }), async (a, c, s) => call(c, "DELETE", `/highlights/${enc(a.highlight_id)}`, { signal: s })),
    // ---- literature corpus ---------------------------------------------------------------------
    t("corpus_search_papers", "search literature", "Search the literature corpus (conference papers, titles + abstracts) with a natural-language research question. Understands years ('recent', 'since 2022'), venues and the method/problem/dataset parts; or pass those parts. Hybrid multi-vector + keyword search, reranked. mode 'research' explores, 'review' is precise. Returns structured papers with scores and provenance; retrieval_reason says how a paper matched, not what it claims.",
      obj({ query: str(), ...LIT_COMMON, year_to: opt(int({ minimum: 1990, maximum: 2100 })), venues: opt(arr(str())), method: opt(str()), problem: opt(str()), dataset: opt(str()), contribution: opt(str()) }),
      async (a, c, s) => lit(c, "search_papers", a, s)),
    t("corpus_search_by_method", "search literature by method", "Papers that introduce, apply, extend or evaluate a method or algorithm, under any of its names (aliases are normalised). Optionally narrowed to a problem.",
      obj({ method: str(), problem: opt(str()), ...LIT_COMMON }), async (a, c, s) => lit(c, "search_by_method", a, s)),
    t("corpus_search_by_problem", "search literature by problem", "Papers addressing a research problem, including ones that solve it with different methods.",
      obj({ problem: str(), method: opt(str()), ...LIT_COMMON }), async (a, c, s) => lit(c, "search_by_problem", a, s)),
    t("corpus_search_by_dataset", "search literature by dataset", "Papers evaluating on a dataset or benchmark; for several, join with 'and' (e.g. 'ImageNet and COCO').",
      obj({ dataset: str(), problem: opt(str()), ...LIT_COMMON }), async (a, c, s) => lit(c, "search_by_dataset", a, s)),
    t("corpus_search_by_architecture", "search literature by architecture", "Papers using a model architecture (e.g. 'vision transformer'), optionally for an application ('medical imaging').",
      obj({ architecture: str(), application: opt(str()), ...LIT_COMMON }), async (a, c, s) => lit(c, "search_by_architecture", a, s)),
    t("corpus_search_by_contribution", "search literature by contribution", "Papers whose claimed contribution matches, e.g. 'a new approach to improve sample efficiency'.",
      obj({ contribution: str(), ...LIT_COMMON }), async (a, c, s) => lit(c, "search_by_contribution", a, s)),
    t("corpus_find_similar_papers", "find related literature", "Related work for one paper by research problem, method, contribution and abstract similarity. Give EITHER paper_id (a paper of this research, e.g. arxiv:2407.01219 from list_papers, or a corpus paper_id) OR title and text (a pasted title and abstract; a query only, never added to the corpus). For a research paper its references are left out automatically. Each hit lists shared and differing terms. cited_titles (what a manuscript already cites) are left out, so the rest are candidate missing references.",
      obj({ paper_id: opt(str()), title: opt(str()), text: opt(str()), cited_titles: opt(arr(str())), ...LIT_COMMON }), async (a, c, s) => lit(c, "find_similar_papers", a, s)),
    t("corpus_find_foundational_work", "find foundational literature", "The earliest strongly relevant papers on a topic in the corpus. There are no citation counts, so this is not a citation ranking.",
      obj({ topic: str(), k: opt(int({ minimum: 1, maximum: 50 })) }), async (a, c, s) => lit(c, "find_foundational_work", { query: a.topic, k: a.k }, s)),
    t("corpus_find_recent_work", "find recent literature", "Relevant papers from the last `years` years (default 2).",
      obj({ topic: str(), years: opt(int({ minimum: 1, maximum: 15 })), k: opt(int({ minimum: 1, maximum: 50 })), mode: opt(MODE) }),
      async (a, c, s) => lit(c, "find_recent_work", { query: a.topic, years: a.years, k: a.k, mode: a.mode }, s)),
    t("corpus_compare_methods", "compare methods in the literature", "Evidence for comparing two or more methods: top papers each, year span, tasks and datasets seen, and papers that surface for several methods (head-to-head candidates). Built from retrieval, not from reading the papers.",
      obj({ methods: arr(str(), { minItems: 2 }), context: opt(str()), k: opt(int({ minimum: 1, maximum: 20 })) }), async (a, c, s) => lit(c, "compare_methods", a, s)),
  ];
}
