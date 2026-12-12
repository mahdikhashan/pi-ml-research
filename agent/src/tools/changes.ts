// Changes the researcher must approve. These tools change nothing: they check what they can and describe the change,
// the chat shows it as a question under the reply, and the UI performs it when the researcher says yes
// (ui/src/renderer/src/lib/proposals.ts builds the request from the same arguments).
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";

import type { ResearchContext } from "./research.ts";

const ASKED = "Nothing has changed yet: the researcher is asked below your reply. Say what you proposed, in one sentence, and do not claim it is done.";

async function read(ctx: ResearchContext, path: string, signal?: AbortSignal): Promise<any> {
  const r = await fetch(`${ctx.api}/api/r/${ctx.slug}${path}`, { signal });
  if (!r.ok) throw new Error(`GET ${path} → ${r.status}`);
  return r.json();
}

const branchesOf = async (ctx: ResearchContext, signal?: AbortSignal): Promise<any[]> => (await read(ctx, "/trajectory", signal)).branches;

async function branch(ctx: ResearchContext, name: string, signal?: AbortSignal): Promise<any> {
  const all = await branchesOf(ctx, signal);
  const b = all.find((x) => x.name === name);
  if (!b) throw new Error(`no branch ${name}; branches: ${all.map((x) => x.name).join(", ")}`);
  return b;
}

/** `branch:<name>` or a node id (paper, m:, d:, t:, q:). */
async function exists(ctx: ResearchContext, id: string, signal?: AbortSignal, restoring = false): Promise<void> {
  if (id.startsWith("branch:")) await branch(ctx, id.slice(7), signal);
  else if (!restoring) await read(ctx, `/node/${encodeURIComponent(id)}`, signal); // a removed node is not in the graph
}

export function changeTools(getCtx: () => ResearchContext): AgentTool[] {
  const propose = (name: string, label: string, description: string, parameters: object, check?: (a: any, c: ResearchContext, s?: AbortSignal) => Promise<unknown>): AgentTool => ({
    name,
    label,
    description: `${description} The researcher approves it first; this tool changes nothing itself.`,
    parameters,
    executionMode: "sequential",
    async execute(_id, params, signal): Promise<AgentToolResult<any>> {
      await check?.(params ?? {}, getCtx(), signal);
      return { content: [{ type: "text", text: ASKED }], details: { tool: name } };
    },
  });
  return [
    {
      name: "list_branches",
      label: "list branches",
      description: "The research's branches: name, kind, title, whether checked out, ahead/behind main, merged and archived.",
      parameters: obj({}),
      executionMode: "parallel",
      async execute(_id, _params, signal): Promise<AgentToolResult<any>> {
        const t = await read(getCtx(), "/trajectory", signal);
        const rows = t.branches.map((b: any) => ({ name: b.name, kind: b.kind, title: b.title, checked_out: b.name === t.checked_out, ahead: b.ahead, behind: b.behind, merged_into: b.merged_into, archived: b.archived }));
        return { content: [{ type: "text", text: JSON.stringify(rows) }], details: { tool: "list_branches" } };
      },
    },
    propose("propose_branch", "proposed a branch", "Create a branch from the current tip and switch to it. The name has no spaces.",
      obj({ name: str(), title: opt(str()) }), async (a, c, s) => {
        if (/\s/.test(a.name)) throw new Error("a branch name has no spaces; use dashes");
        if ((await branchesOf(c, s)).some((b) => b.name === a.name)) throw new Error(`there is already a branch ${a.name}`);
      }),
    propose("propose_question", "proposed a question", "Ask a new research question; it opens its own q/ branch.",
      obj({ question: str(), label: opt(str()) })),
    propose("propose_method", "proposed a method", "Add the researcher's own method (opens an m/ branch). builds_on: node ids of papers or methods.",
      obj({ name: str(), description: opt(str()), builds_on: opt(arr(str())) })),
    propose("propose_dataset", "proposed a dataset", "Add the researcher's own dataset (opens a d/ branch). used_by: node ids of methods or papers.",
      obj({ name: str(), description: opt(str()), used_by: opt(arr(str())) })),
    propose("propose_eval", "proposed an eval", "Add an evaluation (opens an e/ branch). datasets: d: ids it runs on; evaluates: method or paper ids it scores.",
      obj({ name: str(), description: opt(str()), metric: opt(str()), datasets: opt(arr(str())), evaluates: opt(arr(str())) })),
    propose("propose_fork", "proposed a fork", "Fork the research: a new research seeded with this one's current state.",
      obj({ name: str() })),
    propose("propose_merge", "proposed a merge", "Merge a branch into another (default main).",
      obj({ source: str(), target: opt(str()) }), async (a, c, s) => {
        await branch(c, a.source, s);
        await branch(c, a.target ?? "main", s);
      }),
    propose("propose_switch", "proposed switching branch", "Check out another branch.",
      obj({ branch: str() }), async (a, c, s) => void (await branch(c, a.branch, s))),
    propose("propose_edit", "proposed an edit", "Edit what the researcher added. id: 'branch:<name>' (name = its new title), or m:/d:/t: ids (name, description), or q: id (name = the new question).",
      obj({ id: str(), name: opt(str()), description: opt(str()) }), async (a, c, s) => {
        if (!a.name && !a.description) throw new Error("give a new name or description");
        await exists(c, a.id, s);
      }),
    propose("propose_delete", "proposed a removal", "Soft delete: archive a branch ('branch:<name>') or remove a paper, method, dataset, eval or question (node id). It can be restored; nothing is erased.",
      obj({ id: str() }), async (a, c, s) => {
        if (a.id === "branch:main") throw new Error("main cannot be removed");
        await exists(c, a.id, s);
      }),
    propose("propose_restore", "proposed a restore", "Restore something soft-deleted: 'branch:<name>' or a removed node id.",
      obj({ id: str() }), async (a, c, s) => exists(c, a.id, s, true)),
  ];
}
