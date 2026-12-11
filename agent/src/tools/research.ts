// Research tools for the pi agent: the current research's data and the workspace UI, over the backend
// HTTP API. Same names and meaning as backend/python/pi_ml_research/mcp_server.py (which stays for
// external MCP clients). pi validates arguments against these schemas before `execute` runs.
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { StringEnum } from "@earendil-works/pi-ai";
import { arr, int, obj, opt, str } from "@earendil-works/pi-schema";

export interface ResearchContext {
  api: string; // backend base URL, e.g. http://127.0.0.1:8765
  slug: string; // research slug
}

type Run = (args: any, ctx: ResearchContext, signal?: AbortSignal, callId?: string) => Promise<unknown>;

/** Which chat mode a tool belongs to: Review (learn the area), Research (find gaps and build), or both. */
export type ChatMode = "review" | "research";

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

/** Tools that change the research or wait for the researcher run one at a time. */
const SEQUENTIAL = new Set([
  "add_papers", "remove_node", "restore_node", "save_opportunity", "cancel_job",
  "quiz", "probe_done", "plan_set", "mark_node", "offer_mode_switch",
  "create_branch", "ask_question", "add_method", "add_dataset", "fork_research",
]);

/** Tools only the Review mode has (the guided review), and only the Research mode has (building on the research). */
const REVIEW_ONLY = new Set(["quiz", "probe_done", "plan_set", "mark_node"]);
const RESEARCH_ONLY = new Set(["save_opportunity", "create_branch", "ask_question", "add_method", "add_dataset", "fork_research"]);

function tool(name: string, label: string, description: string, parameters: object, run: Run, getCtx: () => ResearchContext): AgentTool {
  return {
    name,
    label,
    description,
    parameters,
    executionMode: name.startsWith("ui_") || SEQUENTIAL.has(name) ? "sequential" : "parallel",
    async execute(id, params, signal): Promise<AgentToolResult<any>> {
      const result = await run(params ?? {}, getCtx(), signal, id);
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
const STATE = StringEnum(["held", "edge", "not_yet", "not_tested"]);
const KIND = StringEnum(["combine", "transfer", "fix_limitation", "new_benchmark", "formalize", "resolve_conflict"]);

/** The researcher's answer to a quiz card: the card is the tool call, the answer is posted under its id. */
async function waitForAnswer(ctx: ResearchContext, callId: string, signal?: AbortSignal): Promise<any> {
  for (;;) {
    if (signal?.aborted) throw new Error("stopped before the researcher answered");
    const r = (await call(ctx, "GET", `/quiz/${encodeURIComponent(callId)}`, { query: { wait: 20 }, signal })) as any;
    if (r.answered) return r.answer;
  }
}

/** The chat's research tools. The mode decides which exist: Review has the guided-review tools and no tool that builds
 * on the research (opportunities, branches, questions, methods, datasets, forks); Research has the reverse. */
export function researchTools(getCtx: () => ResearchContext, mode: ChatMode = "research"): AgentTool[] {
  const t = (name: string, label: string, description: string, parameters: object, run: Run) => tool(name, label, description, parameters, run, getCtx);
  const all = [
    // ---- reading -------------------------------------------------------------------------------
    t("list_papers", "list papers", "Every visible paper in the research, most recently added first: id, title, year, type, category, #methods, #datasets, added_at (ISO timestamp of when it entered this research).",
      obj({ limit: opt(int({ minimum: 1, maximum: 2000 })) }),
      async (a, c, s) => {
        const rows = ((await get(c, "/papers", undefined, s)) as any).papers as any[];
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
    t("remove_node", "remove", "Remove a paper or entity from this research (undoable with restore_node). The library copy stays.",
      obj({ node_id: str() }),
      async (a, c, s) => ({ removed_nodes: ((await call(c, "DELETE", `/nodes/${enc(a.node_id)}`, { signal: s })) as any).removed_nodes })),
    t("restore_node", "restore", "Undo remove_node.",
      obj({ node_id: str() }),
      async (a, c, s) => ({ added_nodes: (((await call(c, "POST", `/nodes/${enc(a.node_id)}/restore`, { signal: s })) as any).added_nodes as any[]).map((n) => n.id) })),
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
    t("ui_highlight_gap", "highlighted gap", "Open the gap matrix and highlight one cell (method node id, dataset node id).",
      obj({ method: str(), dataset: str() }), async (a, c, s) => ui(c, { action: "highlight_gap", row: a.method, col: a.dataset }, s)),

    // ---- learning the area: lookups (both modes) -------------------------------------------------------------
    t("get_method", "read method", "One method (node id m:…): where it comes from, the paper that introduced it, what the papers' evidence says, who uses or extends it, the datasets and results, and the limitations and future work that came with it.",
      obj({ node_id: str() }), async (a, c, s) => get(c, `/entity/${enc(String(a.node_id).startsWith("m:") ? a.node_id : `m:${a.node_id}`)}`, undefined, s)),
    t("get_dataset", "read dataset", "One dataset (node id d:…): where it comes from, who introduced it, the papers and methods evaluated on it, and results.",
      obj({ node_id: str() }), async (a, c, s) => get(c, `/entity/${enc(String(a.node_id).startsWith("d:") ? a.node_id : `d:${a.node_id}`)}`, undefined, s)),
    t("compare", "compare", "Side by side, 2 to 5 papers, or methods, or datasets (all of one kind): problem, idea, datasets, results and limitations, each from its source.",
      obj({ ids: arr(str(), { minItems: 2, maxItems: 5 }) }), async (a, c, s) => get(c, "/compare", { ids: a.ids.join(",") }, s)),
    t("topic_overview", "read overview", "An overview of an area from the papers in it: the problems, the main methods with the paper each comes from, the common datasets, a timeline by year, and what the checked answers say is agreed, contested and open. scope: empty for the whole research, a category name, or a question id.",
      obj({ scope: opt(str()) }), async (a, c, s) => get(c, "/overview", { scope: a.scope }, s)),
    t("reading_list", "make reading list", "An order to read papers in: foundations first (papers whose methods many others use), then the papers that build on them, then the newest, each with a reason. goal (a paper or method id) limits it to what leads to that goal.",
      obj({ goal: opt(str()), limit: opt(int({ minimum: 1, maximum: 50 })) }), async (a, c, s) => get(c, "/reading-list", { goal: a.goal, limit: a.limit }, s)),
    t("get_learner", "read what you hold", "What the guided review has found about the researcher: their goal, the nodes they hold, are at the edge of, or have not reached, the probe's report and the confirmed plan. Read it before probing, to skip what is already held.",
      obj({}), async (_a, c, s) => get(c, "/learner", { summary: "true" }, s)),
    t("offer_mode_switch", "offered a mode switch", "Offer the researcher a switch of chat mode (a button in the chat). It never switches by itself: they decide. Use it when what they ask belongs to the other mode, or when a review has reached the edge of the field.",
      obj({ to: StringEnum(["research", "review"]), reason: str() }),
      async (a) => ({ offered: a.to, note: "The researcher sees a button. Stop and wait; do nothing that needs the other mode." })),

    // ---- the guided review (Review mode) ----------------------------------------------------------------------
    t("quiz", "asked a question", "Ask the researcher one question and wait for their answer. role: probe (measures what they understand), predict (before you teach a step: a nudge, no right answer needed) or check (after a step: needs `correct`). 2 to 5 options. The card also has a confidence slider, a thinking box, \"I don't know\" and Skip. The result has picked, confidence (0 to 100), thinking, dont_know, skipped and, for graded questions, verdict. One question at a time.",
      obj({
        role: StringEnum(["probe", "predict", "check"]), question: str(), options: arr(str(), { minItems: 2, maxItems: 5 }),
        correct: opt(int({ minimum: 0, maximum: 4 })), node_id: opt(str()), explanation: opt(str()),
      }),
      async (a, c, s, callId) => {
        const ans = await waitForAnswer(c, callId ?? "", s);
        const picked = typeof ans.picked === "number" && ans.picked >= 0 && ans.picked < a.options.length ? ans.picked : null;
        const graded = typeof a.correct === "number" && picked !== null && !ans.dont_know && !ans.skipped;
        const verdict = graded ? (picked === a.correct ? "correct" : "incorrect") : "ungraded";
        const result = {
          role: a.role, picked, picked_text: picked !== null ? a.options[picked] : null, confidence: ans.confidence ?? null,
          thinking: ans.thinking || "", dont_know: !!ans.dont_know, skipped: !!ans.skipped, verdict,
          ...(typeof a.correct === "number" ? { correct_text: a.options[a.correct] } : {}),
        };
        if (a.node_id && !ans.skipped) {
          await call(c, "POST", "/learner/mark", { signal: s, body: { node_id: a.node_id, evidence: { role: a.role, question: a.question, picked_text: result.picked_text, verdict, confidence: result.confidence, thinking: String(result.thinking).slice(0, 600), dont_know: result.dont_know } } }).catch(() => undefined);
        }
        return result;
      }),
    t("probe_done", "reported the edge", "End the probe: report, for each strand the goal depends on, what the researcher can reason from, how they connect it and where their reasoning ran out (state held, edge, not_yet or not_tested). Call it once, with no question outstanding. An untested boundary is not_tested, not a finding.",
      obj({
        goal: str(), summary: str(),
        strands: arr(obj({ label: str(), state: STATE, node_id: opt(str()), can_reason_from: opt(str()), ran_out_at: opt(str()) }), { minItems: 1 }),
      }),
      async (a, c, s) => {
        await call(c, "POST", "/learner/probe", { body: { goal: a.goal, summary: a.summary, strands: a.strands }, signal: s });
        return { recorded: a.strands.length, next: "Plan the path with plan_set, then stop and wait for the researcher to confirm it." };
      }),
    t("plan_set", "showed the plan", "Show the plan: a short approach and the lesson map, the smallest set of nodes from what the researcher holds to their goal. Each node has a slug id, a title, the graph node_id it stands for (optional) and `requires` (ids of nodes needed first). It is a map of landmarks, not lesson sections. Call it again to change the plan. Then stop and wait for the researcher to confirm.",
      obj({
        goal: str(), approach: str(),
        nodes: arr(obj({ id: str(), title: str(), node_id: opt(str()), requires: opt(arr(str())) }), { minItems: 2 }),
      }),
      async (a, c, s) => {
        await call(c, "POST", "/learner/plan", { body: { goal: a.goal, approach: a.approach, nodes: a.nodes }, signal: s });
        return { shown: a.nodes.length, next: "The researcher sees the plan with Start and Change buttons. Stop here and wait for their reply; do not teach yet." };
      }),
    t("mark_node", "marked what you hold", "Mark a graph node (or a plan node) by what the researcher holds: held (a check passed), edge (partly), not_yet, not_tested. Use it as the evidence arrives. The marks show on the graph.",
      obj({ node_id: str(), state: STATE, note: opt(str()) }),
      async (a, c, s) => {
        await call(c, "POST", "/learner/mark", { body: { node_id: a.node_id, state: a.state, note: a.note }, signal: s });
        return { marked: a.node_id, state: a.state };
      }),

    // ---- building on the research (Research mode) ------------------------------------------------------------
    t("create_branch", "created a branch", "Start a branch from the current step (or from_step) and check it out, to try something without touching main.",
      obj({ name: str(), title: opt(str()), from_step: opt(str()) }),
      async (a, c, s) => call(c, "POST", "/branches", { body: { name: a.name, title: a.title ?? "", from: a.from_step, kind: "branch", checkout: true }, signal: s })),
    t("ask_question", "recorded a question", "Record the researcher's own question on its own q/<label> branch (checked out), tied to papers if you give paper_ids.",
      obj({ question: str(), label: opt(str()), paper_ids: opt(arr(str())) }),
      async (a, c, s) => call(c, "POST", "/questions", { body: { question: a.question, label: a.label, paper_ids: a.paper_ids ?? [] }, signal: s })),
    t("add_method", "added a method", "Add the researcher's own method to the graph on its own m/<key> branch (checked out). builds_on: node ids of what it builds on (papers or methods, must exist). basis: method (extends them) or citation (only cites them).",
      obj({ name: str(), description: opt(str()), builds_on: opt(arr(str())), formalization: opt(str()), basis: opt(StringEnum(["method", "citation"])) }),
      async (a, c, s) => call(c, "POST", "/methods", { body: { name: a.name, description: a.description ?? "", builds_on: a.builds_on ?? [], formalization: a.formalization, basis: a.basis ?? "method" }, signal: s })),
    t("add_dataset", "added a dataset", "Add a dataset the researcher wants to use or create (one the papers do not cover) on its own d/<key> branch (checked out). related: node ids of the papers or methods it is meant for. It shows in the gap matrix with every cell empty, which is the point.",
      obj({ name: str(), description: opt(str()), related: opt(arr(str())) }),
      async (a, c, s) => call(c, "POST", "/datasets", { body: { name: a.name, description: a.description ?? "", related: a.related ?? [] }, signal: s })),
    t("fork_research", "forked the research", "Copy this research at a step (default the tip) into a new research with the given name.",
      obj({ name: str(), step: opt(str()) }),
      async (a, c, s) => call(c, "POST", "/fork", { body: { name: a.name, step: a.step }, signal: s })),
  ];
  // The mode decides which tools exist (see the prompts in chat-review/ and chat-research/).
  return all.filter((x) => (mode === "review" ? !RESEARCH_ONLY.has(x.name) : !REVIEW_ONLY.has(x.name)));
}
