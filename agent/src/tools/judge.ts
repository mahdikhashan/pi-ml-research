// A second opinion from a stronger model, asked for in the middle of a task (the reproduce procedure does). The
// judge starts fresh: it has no tools and none of the chat, only what it is given.
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";

import { route, strength, tokensOf, type Candidate } from "../router.ts";
import type { ResearchContext } from "./research.ts";

export const JUDGE_PROMPT = `You are the judge: a second reader who checks another model's work before the researcher sees it.
Judge only what you are given. Say what is wrong or missing, with the line or number that shows it, and what would fix
it. Do not praise, do not rewrite the work, and do not assume what you were not shown: say what you could not check.
Start your answer with "PASS" or "FAIL" on its own line.`;

const MAX_MATERIAL = 120_000;

/** Who judges: the cheapest of the strongest connected models, another one than the model doing the work unless
 *  no other is as strong. Best first; the rest are fallbacks. */
export function judges(all: Candidate[], current: { provider: string; id: string } | undefined, tokens: number) {
  const mine = all.find((c) => c.provider === current?.provider && c.id === current?.id);
  const others = all.filter((c) => c !== mine);
  const pool = !mine || (others.length && Math.max(...others.map(strength)) >= strength(mine)) ? others : all;
  return route(pool, { tier: 3, tokens }, { duration: () => undefined, cooling: () => false } as any);
}

export interface JudgeDeps {
  candidates: () => Promise<Candidate[]>;
  model: (provider: string, id: string) => Model<any> | undefined;
  complete: (model: Model<any>, context: Context, signal?: AbortSignal) => Promise<AssistantMessage>;
  current: () => { provider: string; id: string } | undefined;
}

async function branchFiles(ctx: ResearchContext, paths: string[], signal?: AbortSignal): Promise<string> {
  const r = await fetch(`${ctx.api}/api/r/${ctx.slug}/code`, { signal });
  if (!r.ok) throw new Error(`could not read the branch's files: ${r.status}`);
  const files = new Map(((await r.json()) as { files: { path: string; content: string }[] }).files.map((f) => [f.path, f.content]));
  return paths.map((p) => {
    const content = files.get(p);
    if (content === undefined) throw new Error(`no file ${p} on the checked-out branch`);
    return `--- ${p}\n${content}`;
  }).join("\n\n");
}

export function judgeTool(getCtx: () => ResearchContext, deps: JudgeDeps): AgentTool {
  return {
    name: "ask_judge",
    label: "asked the judge",
    description: "Have a stronger model check a piece of work and give a verdict. The judge sees only what you pass: put the claim, the paper's words and numbers, and your assumptions in `material`; name code files of the checked-out branch in `files` instead of copying them. Costs one call to that model: use it when a procedure says to or the researcher asks.",
    parameters: obj({ question: str(), material: str(), files: opt(arr(str())) }) as any,
    executionMode: "sequential",
    async execute(_id, params: any, signal): Promise<AgentToolResult<any>> {
      const files = params.files?.length ? await branchFiles(getCtx(), params.files, signal) : "";
      const text = `${params.question}\n\n${params.material}${files ? `\n\n${files}` : ""}`.slice(0, MAX_MATERIAL);
      const choices = judges(await deps.candidates(), deps.current(), tokensOf(JUDGE_PROMPT, text));
      let problem = "no model is connected for it";
      for (const c of choices) {
        const model = deps.model(c.provider, c.id);
        if (!model) continue;
        const reply = await deps.complete(model, { systemPrompt: JUDGE_PROMPT, messages: [{ role: "user", content: text, timestamp: Date.now() }] }, signal);
        const verdict = (reply.content as any[]).map((p) => (p.type === "text" ? p.text : "")).join("").trim();
        if (reply.stopReason !== "error" && reply.stopReason !== "aborted" && verdict) {
          const out = { judge: `${c.provider}/${c.id}`, cost_usd: reply.usage?.cost?.total ?? 0, verdict };
          return { content: [{ type: "text", text: JSON.stringify(out) }], details: { tool: "ask_judge" } };
        }
        signal?.throwIfAborted();
        problem = `${c.provider}/${c.id}: ${reply.errorMessage ?? "empty reply"}`;
      }
      throw new Error(`The judge did not answer (${problem}). Go on without it and say the work was not judged.`);
    },
  };
}
