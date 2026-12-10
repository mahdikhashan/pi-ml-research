// pi extension loaded into every pipeline subagent child (registered with pi-subagents'
// registerRequiredChildExtensions). It gives the roles that may look things up (today: the auditor)
// read-only research tools over the backend HTTP API. Which tools a child may call is decided per role
// by its runtime agent definition (`tools`); children of other roles get none of these.
//
// Built separately (dist/child-tools.mjs) because pi loads extensions from a file path.
// The backend URL comes from the service (globalThis, same process); the research id is a parameter,
// given to the child in its task, so concurrent children for different researches never mix.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const API_KEY = Symbol.for("pi-ml-research.api.v1");

async function get(research: string, path: string, query: Record<string, unknown> = {}, signal?: AbortSignal): Promise<unknown> {
  const api = (globalThis as any)[API_KEY] as string | undefined;
  if (!api) throw new Error("The backend URL is not set.");
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(research)) throw new Error(`Invalid research id: ${research}`);
  const url = new URL(`${api}/api/r/${research}${path}`);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  const r = await fetch(url, { signal });
  const text = await r.text();
  if (!r.ok) throw new Error(`GET ${path} → ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value).slice(0, 60_000) }], details: {} });

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "search_entities",
    label: "search methods/datasets",
    description: "Keyword search over the research's methods, datasets and tasks (node ids m:/d:/t:).",
    parameters: Type.Object({
      research: Type.String({ description: "The research id given in the task." }),
      query: Type.String(),
      kind: Type.Optional(Type.Union([Type.Literal("method"), Type.Literal("dataset"), Type.Literal("task")])),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
    }),
    async execute(_id: string, p: any, signal?: AbortSignal) {
      const limit = p.limit ?? 10;
      const hits: any[] = [];
      for (const k of p.kind ? [p.kind] : ["method", "dataset", "task"]) {
        hits.push(...(((await get(p.research, "/search", { q: p.query, k: limit, kind: k }, signal)) as any).hits ?? []));
      }
      return text(hits.sort((a, b) => b.score - a.score).slice(0, limit));
    },
  } as any);

  pi.registerTool({
    name: "get_node",
    label: "read node",
    description: "Any graph node (paper, method m:…, dataset d:…, task t:…, question q:…, cited ref) with its direct neighbours, ledger timestamps in attrs (added_at, added_by, added_step, updated_at) and step history.",
    parameters: Type.Object({
      research: Type.String({ description: "The research id given in the task." }),
      node_id: Type.String(),
    }),
    async execute(_id: string, p: any, signal?: AbortSignal) {
      return text(await get(p.research, `/node/${encodeURIComponent(p.node_id)}`, {}, signal));
    },
  } as any);
}
