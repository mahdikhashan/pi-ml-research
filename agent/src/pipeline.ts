// Pipeline model calls as pi-subagents children.
//
// A headless pi-coding-agent session (the "host") loads the pi-subagents extension. Each pipeline role
// (extractor, auditor, namer, synthesizer, verifier, strategist, enricher) is a runtime agent registered with
// pi-subagents from the system prompt the backend sends, so a prompt override applies on the next call.
// `complete()` runs one foreground child through pi-subagents' structured delegation API: the child gets
// the task, its role's model and tools, and must answer with JSON valid against the request's schema.
// Children inherit the host's providers (claude-code, kimi-coding, API-key providers) and credentials.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";

import { BRIDGE_PROVIDER, claudeCodeProvider } from "./claude-code/provider.ts";
import { safeId, skipped } from "./packages.ts";
import { AUTO, ROLE_TIER, route, tokensOf } from "./router.ts";
import { credentials, log, onCredentialsChanged, routerCandidates, routerStats } from "./runtime.ts";

// pi-subagents' structured delegation events (pi-subagents/delegation); plain strings, so the bundle does
// not need a second copy of the package.
const REQUEST = "prompt-template:subagent:request";
const RESPONSE = "prompt-template:subagent:response";
const CANCEL = "prompt-template:subagent:cancel";
const REGISTER_AGENT = "pi-subagents:runtime-agent-register:v1";
const API_KEY = Symbol.for("pi-ml-research.api.v1");

/** Research tools each role may call (provided by child-tools.mjs). Roles not listed get no tools. */
const ROLE_TOOLS: Record<string, string[]> = { auditor: ["search_entities", "get_node"] };
const ROLES = new Set(["extractor", "auditor", "namer", "synthesizer", "verifier", "strategist", "enricher"]);

export interface HostOptions {
  home: string;            // service state: pi agent dir, subagent artifacts (in the app's data folder)
  subagentsPath: string;   // pi-subagents' extension entry (node_modules/pi-subagents/bundle/index.js)
  childToolsPath: string;  // dist/child-tools.mjs
  concurrency: number;     // children running at once
  packages: { id: string; path: string }[]; // enabled pi packages (packages.ts), loaded into host and children
}

export interface CompleteInput {
  agent: string;
  system_prompt: string;
  content: string;
  json_schema: string;
  model: { provider: string; id: string; reasoning?: string; excluded_providers?: string[] };
  allowed_tools: string[];
  research: string;
  api: string;
  run_id: string;
  timeout_ms: number;
}

export interface CompleteOutput {
  json: string;
  provider: string;
  model: string;
  cost_usd?: number;
  duration_ms: number;
  usage: { input: number; output: number; cache_read: number; cache_write: number; turns: number; tool_calls: number };
  attempts: number;
}

export class CompleteError extends Error {
  constructor(message: string, readonly status: string) {
    super(message);
  }
}

class Semaphore {
  private queue: (() => void)[] = [];
  constructor(private free: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((r) => this.queue.push(r));
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.free++;
    }
  }
}

let host: { pi: ExtensionAPI; dispose: () => void; opts: HostOptions } | undefined;
let runtime: ModelRuntime | undefined;

/**
 * Refresh the host's available-model snapshot. pi-subagents resolves a child's model against it
 * (ctx.modelRegistry.getAvailable()), and ModelRuntime only refreshes it through its own login and key
 * calls. The service writes credentials into the shared store directly, so it refreshes after each change.
 */
/** Wait until the host has started (or failed to), e.g. before listing providers its packages register. */
export async function hostSettled(): Promise<void> {
  await starting?.catch(() => undefined);
}

/**
 * Providers that packages registered in the host (e.g. opencode-pi's `opencode-cli`), which pi-ai's own
 * registry does not know: grouped from the host runtime's models.
 */
export function packageProviders(known: Set<string>): { id: string; models: any[] }[] {
  if (!runtime) return [];
  const byProvider = new Map<string, any[]>();
  for (const m of runtime.getModels() as any[]) {
    if (known.has(m.provider) || m.provider === BRIDGE_PROVIDER) continue; // claude-code runs through it
    byProvider.set(m.provider, [...(byProvider.get(m.provider) ?? []), m]);
  }
  return [...byProvider.entries()].map(([id, models]) => ({ id, models }));
}

export async function refreshHostModels(): Promise<void> {
  if (!runtime) return;
  try {
    await runtime.getAvailable();
  } catch (e) {
    log(`model availability refresh failed: ${String((e as Error)?.message ?? e)}`);
  }
}
onCredentialsChanged(refreshHostModels);

/** Models that can run now, including those of providers that packages register (e.g. opencode-cli). */
export const hostModels = (): readonly any[] => runtime?.getAvailableSnapshot() ?? [];

export const isAvailable = (provider: string, id: string) =>
  !!runtime && runtime.getAvailableSnapshot().some((m) => m.provider === provider && m.id === id);
let starting: Promise<void> | undefined;
let gate = new Semaphore(4);
const problems: string[] = [];
const agents = new Map<string, { dispose(): void }>(); // registered agent name -> registration

export const hostProblems = () => [...problems, ...skipped];

/**
 * pi-subagents builds each child's ModelRuntime with `ModelRuntime.create()` and no options, which would
 * read credentials from pi's default auth.json (~/.pi/agent). Make every runtime in this process default to
 * the service's in-memory store instead, so children see the app's API keys and sign-ins and nothing is
 * written to disk. (The bundle and pi-subagents load the same @earendil-works/pi-coding-agent module.)
 */
const originalCreate = ModelRuntime.create.bind(ModelRuntime);
(ModelRuntime as any).create = (options: Record<string, unknown> = {}) => originalCreate({ credentials, ...options } as any);
export const hostReady = () => !!host;

/** Start the host session once: pi-subagents, the claude-code provider, the child research tools. */
export function startHost(opts: HostOptions): Promise<void> {
  starting ??= (async () => {
    mkdirSync(opts.home, { recursive: true });
    const cwd = join(opts.home, "work");
    mkdirSync(cwd, { recursive: true });
    gate = new Semaphore(Math.max(1, opts.concurrency));

    let api: ExtensionAPI | undefined;
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: opts.home,
      noSkills: true,
      noPromptTemplates: true,
      noContextFiles: true,
      additionalExtensionPaths: [opts.subagentsPath, ...opts.packages.map((p) => p.path)],
      extensionFactories: [
        (pi: ExtensionAPI) => {
          api = pi;
          pi.registerProvider(claudeCodeProvider(() => runtime?.getProvider(BRIDGE_PROVIDER)) as any);
        },
      ],
    } as any);
    await loader.reload();
    const loaded = loader.getExtensions() as any;
    for (const e of loaded.errors ?? []) problems.push(`extension ${e.path}: ${e.error}`);
    // Only packages that loaded cleanly in the host are required in children: a package that fails to load
    // must not take every pipeline call down with it.
    const failed = new Set<string>((loaded.errors ?? []).map((e: any) => String(e.path)));
    opts = { ...opts, packages: opts.packages.filter((p) => !failed.has(p.path)) };
    if (!api) throw new Error("the host extension did not load");

    const modelRuntime = await ModelRuntime.create({ credentials, authPath: join(opts.home, "auth.json"), modelsPath: join(opts.home, "models.json") } as any);
    runtime = modelRuntime;
    const { session } = await createAgentSession({
      cwd,
      agentDir: opts.home,
      modelRuntime,
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } } as any),
      noTools: "all",
    } as any);
    await (session as any).bindExtensions?.({});

    // Every child loads the research tools extension; the role's `tools` list decides what it may call.
    const sessionId = (session as any).sessionManager?.getSessionId?.() ?? (session as any).sessionId;
    try {
      const { registerRequiredChildExtensions } = (await import("pi-subagents/required-child-extensions" as any)) as any;
      // A package (billion-context bundles its own pi-subagents) may already have registered child
      // extensions for this session; there is one slot per session, so merge them into one registration.
      const store = (globalThis as any)[Symbol.for("pi-subagents.required-child-extensions.v1")];
      const existing: { id: string; path: string; requireForAllRunners?: boolean }[] = [...(store?.bySession?.get(sessionId) ?? [])];
      if (existing.length) store.bySession.delete(sessionId);
      const ours = [{ id: "pmr-research-tools", path: opts.childToolsPath }, ...opts.packages.map((p) => ({ id: `pkg-${safeId(p.id)}`, path: p.path }))];
      const paths = new Set(existing.map((e) => e.path));
      const ids = new Set(existing.map((e) => e.id));
      registerRequiredChildExtensions({
        sessionId,
        extensions: [...existing.map((e) => ({ id: e.id, path: e.path })), ...ours.filter((o) => !paths.has(o.path) && !ids.has(o.id))],
        ...(existing.some((e) => e.requireForAllRunners) ? { requireForAllRunners: true } : {}),
      });
    } catch (e) {
      problems.push(`research tools for children: ${String((e as Error)?.message ?? e)}; the auditor runs without lookup tools`);
    }
    host = { pi: api, dispose: () => session.dispose(), opts };
    await refreshHostModels(); // credentials may have arrived while the host was starting
    log(`subagent host ready (${loaded.extensions?.length ?? 0} extensions)`);
  })().catch((e) => {
    starting = undefined;
    problems.push(`subagent host: ${String(e?.message ?? e)}`);
    throw e;
  });
  return starting;
}

export function stopHost(): void {
  host?.dispose();
  host = undefined;
  starting = undefined;
}

/** The runtime agent for a role and prompt; a changed prompt or tool list registers a new one. */
function roleAgent(pi: ExtensionAPI, role: string, systemPrompt: string, tools: string[]): string {
  const digest = createHash("sha256").update(JSON.stringify([systemPrompt, tools])).digest("hex").slice(0, 10);
  const name = `pmr-${role}-${digest}`;
  if (agents.has(name)) return name;
  const request: any = {
    version: 1,
    name,
    definition: {
      description: `pi-ml-research ${role} (pipeline role)`,
      systemPrompt: `${systemPrompt}\n\nAnswer with the structured output only, matching the given schema exactly.`,
      tools,
    },
  };
  pi.events.emit(REGISTER_AGENT, request);
  if (!request.result) throw new CompleteError("pi-subagents is not loaded", "unavailable");
  if (!request.result.ok) throw new CompleteError(`could not register the ${role} agent: ${request.result.error?.message ?? request.result.error}`, "unavailable");
  agents.set(name, request.result.registration);
  return name;
}

function delegate(pi: ExtensionAPI, request: Record<string, unknown>, signal: AbortSignal): Promise<any> {
  return new Promise((resolve) => {
    const off = pi.events.on(RESPONSE, (payload: any) => {
      if (payload?.requestId !== request.requestId) return;
      off();
      resolve(payload);
    });
    signal.addEventListener("abort", () => pi.events.emit(CANCEL, { requestId: request.requestId, ownerRunId: request.ownerRunId, nodeId: request.nodeId }));
    pi.events.emit(REQUEST, request);
  });
}

const notConfigured = (provider: string, id: string, role: string) =>
  `${provider} is not signed in or has no API key, so ${provider}/${id} cannot run. Sign in or add a key under Settings → Providers, or pick another model for the ${role} in Settings → Agent.`;

/** One pipeline call. With the Auto model the router picks, and the next choice is tried when a model fails. */
export async function complete(input: CompleteInput, signal: AbortSignal): Promise<CompleteOutput> {
  if (input.model.provider !== AUTO) return completeWith(input, signal);
  if (!host && starting) await starting.catch(() => undefined);
  if (!runtime) throw new CompleteError("the subagent host is not running", "unavailable");
  await refreshHostModels();
  const need = { tier: ROLE_TIER[input.agent] ?? 2, tokens: tokensOf(input.system_prompt, input.content, input.json_schema) };
  const all = routerCandidates(runtime.getAvailableSnapshot(), input.model.excluded_providers);
  // Every step must answer through a tool call. OpenCode's CLI passes tool calls on as text, and its free
  // models often answer without one (#190), so they are used only when nothing else is connected.
  const sturdy = route(all.filter((c) => c.provider !== "opencode-cli"), need, routerStats);
  const choices = sturdy.length ? sturdy : route(all, need, routerStats);
  if (!choices.length) throw new CompleteError("Auto found no model for this request. Sign in or add a key under Settings → Providers.", "unavailable");
  for (const [i, c] of choices.entries()) {
    log(`auto: ${input.agent} → ${c.provider}/${c.id} (${c.reason})`);
    const started = Date.now();
    try {
      const out = await completeWith({ ...input, model: { provider: c.provider, id: c.id, reasoning: input.model.reasoning } }, signal);
      routerStats.report(c, true, Date.now() - started);
      return out;
    } catch (e) {
      const status = e instanceof CompleteError ? e.status : "failed";
      if (status === "cancelled" || status === "invalid_request" || signal.aborted) throw e;
      routerStats.report(c, false, Date.now() - started);
      if (i === choices.length - 1) throw e;
      log(`auto: ${c.provider}/${c.id} failed (${String((e as Error).message).slice(0, 200)}), trying the next model`);
    }
  }
  throw new CompleteError(`${input.agent}: no answer`, "failed");
}

/** A pi-subagents child with the role's prompt, model and tools; retried once. */
async function completeWith(input: CompleteInput, signal: AbortSignal): Promise<CompleteOutput> {
  if (!ROLES.has(input.agent)) throw new CompleteError(`unknown pipeline role ${input.agent}`, "invalid_request");
  if (!host && starting) await starting.catch(() => undefined);
  if (!host) throw new CompleteError("the subagent host is not running", "unavailable");
  let schema: Record<string, unknown>;
  try {
    schema = JSON.parse(input.json_schema);
  } catch {
    throw new CompleteError("json_schema is not valid JSON", "invalid_request");
  }
  const allowed = (ROLE_TOOLS[input.agent] ?? []).filter((t) => input.allowed_tools.includes(t));
  (globalThis as any)[API_KEY] = input.api || (globalThis as any)[API_KEY];
  const { pi, opts } = host;
  // A provider signed in (or given a key) a moment ago may not be in the snapshot yet: refresh once.
  if (!isAvailable(input.model.provider, input.model.id)) await refreshHostModels();
  if (!isAvailable(input.model.provider, input.model.id)) {
    const known = !!runtime?.getModel(input.model.provider, input.model.id);
    throw new CompleteError(
      known
        ? notConfigured(input.model.provider, input.model.id, input.agent)
        : `Unknown model ${input.model.provider}/${input.model.id}. Pick another model for the ${input.agent} in Settings → Agent.`,
      "unavailable",
    );
  }
  const name = roleAgent(pi, input.agent, input.system_prompt, allowed);
  const model = `${input.model.provider}/${input.model.id}`;
  const thinking = input.model.reasoning && input.model.reasoning !== "off" ? input.model.reasoning : undefined;
  const task = (allowed.length ? `Research id (for the lookup tools): ${input.research}\n\n` : "") + input.content;
  const ownerRunId = `${input.run_id || "run"}:${randomUUID()}`;

  return gate.run(async () => {
    let feedback = "";
    let usage = { input: 0, output: 0, cache_read: 0, cache_write: 0, turns: 0, tool_calls: 0 };
    let cost = 0;
    let duration = 0;
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (signal.aborted) throw new CompleteError("cancelled", "cancelled");
      const r = await delegate(pi, {
        requestId: randomUUID(),
        ownerRunId,
        nodeId: `${input.agent}-${attempt}`,
        agent: name,
        task: feedback ? `${task}\n\nYour previous answer was rejected: ${feedback}\nAnswer again, matching the schema exactly.` : task,
        context: "fresh",
        cwd: join(opts.home, "work"),
        model,
        ...(thinking ? { thinking } : {}),
        timeoutMs: input.timeout_ms > 0 ? input.timeout_ms : 15 * 60_000,
        intercomBridge: { mode: "off" },
        result: { kind: "structured", schema },
      }, signal);
      const u = r.usage ?? {};
      usage = {
        input: usage.input + (u.input ?? 0), output: usage.output + (u.output ?? 0),
        cache_read: usage.cache_read + (u.cacheRead ?? 0), cache_write: usage.cache_write + (u.cacheWrite ?? 0),
        turns: usage.turns + (u.turns ?? 0), tool_calls: usage.tool_calls + (u.toolCalls ?? 0),
      };
      cost += u.cost ?? 0;
      duration += u.durationMs ?? 0;
      if (r.status === "completed" && r.result?.kind === "structured") {
        const [provider, ...rest] = String(r.model ?? model).split("/");
        return { json: JSON.stringify(r.result.value), provider, model: rest.join("/") || input.model.id, cost_usd: cost || undefined, duration_ms: duration, usage, attempts: attempt };
      }
      log(`${input.agent} attempt ${attempt}: ${r.status}${r.error ? ` (${String(r.error).slice(0, 200)})` : ""}`);
      // pi's own wording ("Use /login … See: <paths in the bundle>") means nothing in the app.
      if (/No API key found for/i.test(String(r.error ?? ""))) {
        throw new CompleteError(notConfigured(input.model.provider, input.model.id, input.agent), "unavailable");
      }
      // Only an answer that failed the schema is worth asking again; other failures are final.
      if (r.status !== "structured_output_failed" || attempt === 2) {
        // the backend names the step in front of this message
        throw new CompleteError(r.status === "structured_output_failed"
          ? `${model} did not return its answer in the required format, which this step needs. It is a limit of that model: pick another model for the ${input.agent} in Settings → Agent.`
          : `${r.status}${r.error ? `: ${r.error}` : ""}`, r.status ?? "failed");
      }
      feedback = String(r.error ?? "it did not match the schema").slice(0, 2000);
    }
    throw new CompleteError(`${input.agent}: no answer`, "failed");
  });
}
