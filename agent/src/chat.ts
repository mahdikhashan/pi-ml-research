// The chat: one pi session (pi-coding-agent AgentSession) per chat id. pi runs the loop and the tools, and
// the session loads the enabled pi packages (Settings → Packages), so they apply to the chat as they do to
// the pipeline agents. pi's own coding tools (shell, files) are off: the chat has the research tools and
// the attached MCP servers only. The model is any pi-ai provider; the default, "claude-code", runs Claude
// Code through the pi-claude-bridge package (claude-code/provider.ts).
// Events go to the caller's `emit` (the Prompt stream):
// {kind: start|init|thinking_start|thinking|thinking_end|text|tool|tool_result|done|error}.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";

import { BRIDGE_PROVIDER, claudeCodeProvider } from "./claude-code/provider.ts";
import { activePackages } from "./packages.ts";
import { AUTO, chatTier, route, stronger, tokensOf, type Choice } from "./router.ts";
import { hostModels, hostSettled, refreshHostModels } from "./pipeline.ts";
import { credentials, log, onCredentialsChanged, routerCandidates, routerStats } from "./runtime.ts";
import { mcpTools, type McpServerSpec } from "./tools/mcp.ts";
import { OnDemandMcp, onDemandTools } from "./tools/mcp-on-demand.ts";
import { changeTools } from "./tools/changes.ts";
import { escalateTool } from "./tools/escalate.ts";
import { judgeApproved, judgeTool } from "./tools/judge.ts";
import { readTool } from "./tools/read.ts";
import { researchTools, type ResearchContext } from "./tools/research.ts";

export type ChatEmit = (event: Record<string, unknown>) => void;

export interface PromptInput {
  chat_id: string;
  research: string;
  api: string;
  system_prompt: string;
  model: { provider: string; id: string; reasoning?: string; excluded_providers?: string[] };
  text: string;
  images: { data: string; mimeType: string }[];
  state_path: string;
  cwd: string;
  mcp_servers: McpServerSpec[];
  claude_path?: string;
  disabled_tools?: string[];
  on_demand_mcp_servers?: McpServerSpec[];
  mcp_auto_on?: boolean;
  approved_mcp_servers?: string[];
}

interface ChatState {
  version: 1;
  provider: string;
  model: string;
  messages: AgentMessage[];
}

interface Chat {
  id: string;
  session?: AgentSession;
  /** What the session was built with (system prompt, tools); a change builds a new session. */
  sessionKey?: string;
  ctx: ResearchContext;
  /** Switched-off MCP servers this chat turned on for the current reply. */
  onDemand: OnDemandMcp;
  statePath: string;
  state: ChatState;
  busy: boolean;
  /** Messages typed during the running turn that pi has not delivered to the model yet. */
  steering: string[];
  emittedText: boolean;
  /** The turn has shown text or called a tool, so it cannot be silently retried on another model. */
  acted: boolean;
  emit: ChatEmit;
  /** The model this reply moved up to (use_stronger_model): once per reply. */
  escalated?: Choice;
  /** The reply has to be stopped and continued for the switch to take effect. */
  restart?: boolean;
}

const chats = new Map<string, Chat>();
let home = process.cwd();
let runtime: Promise<ModelRuntime> | undefined;

export function setChatHome(dir: string): void {
  home = dir;
}

/** One model runtime for all chats, on the service's in-memory credentials, with claude-code registered. */
function chatRuntime(): Promise<ModelRuntime> {
  runtime ??= (async () => {
    const r = await ModelRuntime.create({ credentials, authPath: join(home, "auth.json"), modelsPath: join(home, "models.json") } as any);
    r.registerNativeProvider(claudeCodeProvider(() => r.getProvider(BRIDGE_PROVIDER)));
    return r;
  })();
  return runtime;
}
// Keys and sign-ins change in the shared store; refresh what the chat runtime considers available.
onCredentialsChanged(async () => {
  if (runtime) await (await runtime).getAvailable().catch(() => undefined);
});

function loadState(path: string): ChatState | undefined {
  try {
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as ChatState;
  } catch (e) {
    log(`could not read ${path}: ${String(e)}`);
  }
  return undefined;
}

function saveState(chat: Chat): void {
  if (chat.session) chat.state.messages = chat.session.messages.filter((m) => (m as any).role !== "system");
  mkdirSync(dirname(chat.statePath), { recursive: true });
  writeFileSync(chat.statePath, JSON.stringify(chat.state));
}

const OUTPUT_LIMIT = 8000;

/** The text of a tool's result (images are noted, not sent), cut to a size the chat can store and show. */
export function resultText(result: any): string {
  const parts: any[] = Array.isArray(result?.content) ? result.content : [];
  const text = parts.map((c) => (c?.type === "text" ? String(c.text ?? "") : c?.type === "image" ? "[image]" : "")).filter(Boolean).join("\n");
  return text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}\n… (${text.length - OUTPUT_LIMIT} more characters)` : text;
}

const textOf = (message: any): string =>
  typeof message.content === "string" ? message.content : (message.content ?? []).map((c: any) => (c?.type === "text" ? c.text : "")).join("");

/** Add a message to the running turn (pi's steering): delivered after the current step. False: nothing is running. */
export async function steer(chatId: string, text: string): Promise<boolean> {
  const chat = chats.get(chatId);
  if (!chat?.busy || !chat.session) return false;
  chat.steering.push(text);
  await chat.session.steer(text);
  return true;
}

/** A turn can end with reasoning only: no answer and no tool call (small or free models, mostly, when they mean
 *  to call a tool). The researcher would see nothing at all. */
export function saidNothing(messages: any[]): boolean {
  if (waitsOnCard(messages)) return false; // the app shows a card: an empty reply is what was asked for
  const last = [...messages].reverse().find((m) => m.role === "assistant");
  if (!last || last.stopReason === "error" || last.stopReason === "aborted") return false;
  return !(last.content ?? []).some((c: any) => c.type === "toolCall" || (c.type === "text" && c.text.trim()));
}

/** A procedure of this turn paused at its `approve` step, or the judge waits to be accepted: both are cards only the
 *  researcher can answer. */
export function waitsOnCard(messages: any[]): boolean {
  const said = (m: any) => (m.content ?? []).map((c: any) => c.text ?? "").join("");
  return messages.some((m) => m.role === "toolResult" && !m.isError
    && ((/(paper_review|procedure)_(start|answer)$/.test(m.toolName ?? "") && /"step":\s*"approve"/.test(said(m)))
      || (/ask_judge$/.test(m.toolName ?? "") && /"waiting":\s*"approval"/.test(said(m)))));
}

const NUDGE = "Your last reply was empty: it had reasoning only, with no answer and no tool call. Reply now: either make the tool calls you need, or answer the question directly with what you have.";

const PAPER_ID = /^(arxiv:|local:|doi:|p\d{4,}$|[0-9a-f]{8}-[0-9a-f]{4}-)/i;

/** The papers a tool result lists, read before the text is cut: the chat turns their mentions into buttons. */
export function resultPapers(result: any): { id: string; title: string; year?: number }[] {
  const found = new Map<string, { id: string; title: string; year?: number }>();
  const walk = (v: any, depth: number): void => {
    if (!v || typeof v !== "object" || depth > 6 || found.size >= 100) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    const id = v.paper_id ?? v.id;
    if (typeof id === "string" && typeof v.title === "string" && v.title && (PAPER_ID.test(id) || v.abstract || v.venue)) {
      found.set(id, { id, title: v.title, ...(typeof v.year === "number" ? { year: v.year } : {}) });
    }
    Object.values(v).forEach((x) => walk(x, depth + 1));
  };
  for (const c of Array.isArray(result?.content) ? result.content : []) {
    if (c?.type !== "text") continue;
    try {
      walk(JSON.parse(c.text), 0);
    } catch {
      /* not JSON */
    }
  }
  return [...found.values()];
}

function onAgentEvent(chat: Chat, event: AgentEvent): void {
  switch (event.type) {
    case "message_start":
      if ((event.message as any).role === "user") {
        const said = textOf(event.message);
        const at = chat.steering.indexOf(said);
        if (at >= 0) {
          chat.steering.splice(at, 1);
          chat.emit({ kind: "steer", text: said }); // here the model receives it
          chat.emittedText = false;
        }
        break;
      }
      if ((event.message as any).role === "assistant" && chat.emittedText) chat.emit({ kind: "text", text: "\n\n" });
      break;
    case "message_update": {
      const e = event.assistantMessageEvent;
      if (e.type === "text_delta") {
        chat.emittedText = true;
        chat.acted = true;
        chat.emit({ kind: "text", text: e.delta });
      } else if (e.type === "thinking_start") {
        chat.emit({ kind: "thinking_start" });
      } else if (e.type === "thinking_delta") {
        chat.emit({ kind: "thinking", text: e.delta });
      } else if (e.type === "thinking_end") {
        chat.emit({ kind: "thinking_end" });
      }
      break;
    }
    case "tool_execution_start":
      chat.acted = true;
      chat.emit({ kind: "tool", id: event.toolCallId, name: event.toolName, input: event.args });
      break;
    case "tool_execution_end":
      chat.emit({ kind: "tool_result", id: event.toolCallId, name: event.toolName, is_error: event.isError, ms: (event as any).durationMs, output: resultText((event as any).result), papers: resultPapers((event as any).result) });
      break;
    default:
      break;
  }
}

/** Build the chat's pi session: the chat prompt, the research and MCP tools, the enabled packages. */
async function buildSession(chat: Chat, cmd: PromptInput, tools: any[], model: any): Promise<AgentSession> {
  const cwd = join(home, "chat-work");
  mkdirSync(cwd, { recursive: true });
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: home,
    noSkills: true,
    noPromptTemplates: true,
    noContextFiles: true,
    systemPrompt: cmd.system_prompt,
    additionalExtensionPaths: activePackages().map((p) => p.path),
  } as any);
  await loader.reload();
  for (const e of (loader.getExtensions() as any).errors ?? []) log(`chat extension ${e.path}: ${e.error}`);
  const { session } = await createAgentSession({
    cwd,
    agentDir: home,
    modelRuntime: await chatRuntime(),
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } } as any),
    model,
    thinkingLevel: (cmd.model.reasoning || "off") as any,
    noTools: "builtin", // no shell or file tools in the chat
    customTools: tools,
  } as any);
  await (session as any).bindExtensions?.({});
  const loaded = ((loader.getExtensions() as any).extensions ?? []).map((e: any) => String(e.path ?? e.name).split("/node_modules/").pop());
  log(`chat ${chat.id}: pi session with ${loaded.length} extension(s) [${loaded.join(", ")}], tools [${(session as any).getActiveToolNames?.()?.join(", ") ?? "?"}]`);
  // Continue the saved conversation.
  if (chat.state.messages.length) (session.agent.state as any).messages = chat.state.messages;
  session.subscribe((event) => onAgentEvent(chat, event as AgentEvent));
  return session;
}

/** Every model that can run now. The pipeline host adds those of providers that packages register (e.g.
 *  opencode-cli), which the chat's own runtime only learns once a session has loaded them. */
export async function connectedModels(rt: ModelRuntime): Promise<any[]> {
  await hostSettled();
  await refreshHostModels();
  const all = new Map<string, any>();
  for (const m of [...hostModels(), ...(await rt.getAvailable())] as any[]) all.set(`${m.provider}/${m.id}`, m);
  return [...all.values()];
}

/** The models Auto would use for this message, best first. */
async function autoChoices(chat: Chat, cmd: PromptInput, rt: ModelRuntime): Promise<Choice[]> {
  const asked = cmd.text.replace(/^\[UI context[\s\S]*?\[\/UI context\]\s*/, "");
  const history = JSON.stringify(chat.session?.messages ?? chat.state.messages);
  const need = { tier: chatTier(asked), tokens: tokensOf(cmd.system_prompt, history, cmd.text), images: cmd.images.length > 0 };
  return route(routerCandidates(await connectedModels(rt), cmd.model.excluded_providers), need, routerStats);
}

const CONTINUE = "You are a stronger model, taking over this reply because the one before asked for help. Carry on from where it stopped and finish the request: do not start over, and do not repeat tool calls whose results you have.";

/** The model in use asked for a stronger one. The session takes it for its next request; Claude Code holds one
 *  query open for a whole reply, so there the reply is stopped and continued on the new model. */
async function moveUp(chat: Chat, cmd: PromptInput, rt: ModelRuntime, reason: string): Promise<string> {
  const session = chat.session!;
  const current = session.model as any;
  if (chat.escalated) return "This reply already moved to a stronger model. Carry on.";
  const tokens = tokensOf(cmd.system_prompt, JSON.stringify(session.messages));
  const candidates = routerCandidates(await connectedModels(rt), cmd.model.excluded_providers);
  const choice = stronger(candidates, current, tokens, routerStats, cmd.images.length > 0).find((c) => rt.getModel(c.provider, c.id));
  if (!choice) return "No stronger model is connected. Answer as well as you can, and say what you are unsure of.";
  chat.escalated = choice;
  if (current.provider === "claude-code") {
    chat.restart = true;
    setImmediate(() => void session.abort()); // once this result is in the history
  } else {
    await session.setModel(rt.getModel(choice.provider, choice.id)!);
  }
  chat.emit({ kind: "route", provider: choice.provider, model: choice.id, name: choice.name, reason: reason.slice(0, 160), after: `${current.name ?? current.id} asked for help` });
  return `${choice.name} takes over from here.`;
}

/** Send the message to one model, building or updating the chat's session for it. */
async function runTurn(chat: Chat, cmd: PromptInput, tools: any[], sleeping: McpServerSpec[], rt: ModelRuntime): Promise<void> {
  // Models of providers that pi packages register (e.g. opencode-cli) exist once a session loaded them.
  let model = rt.getModel(cmd.model.provider, cmd.model.id);
  chat.state.provider = cmd.model.provider;
  chat.state.model = cmd.model.id;

  // A new system prompt or tool set (prompt override, MCP servers) needs a new session; the history carries over.
  const key = JSON.stringify([cmd.system_prompt, tools.map((t) => t.name), sleeping.map((s) => [s.name, s.description])]);
  if (!chat.session || chat.sessionKey !== key) {
    if (chat.session) {
      saveState(chat);
      chat.session.dispose();
    }
    chat.session = await buildSession(chat, cmd, tools, model);
    chat.sessionKey = key;
  }
  model ??= rt.getModel(cmd.model.provider, cmd.model.id);
  if (!model) {
    throw new Error(cmd.model.provider === "opencode-cli"
      ? `OpenCode model ${cmd.model.id} is not available. Install the OpenCode CLI (https://opencode.ai) and check \`opencode models\`, or pick another model in Settings → Agent.`
      : `Unknown model ${cmd.model.provider}/${cmd.model.id}. Pick another model in Settings → Agent.`);
  }
  if (chat.session.model?.id !== model.id || chat.session.model?.provider !== model.provider) await chat.session.setModel(model);
  chat.session.setThinkingLevel((cmd.model.reasoning || "off") as any);

  const before = chat.session.messages.length;
  const images: ImageContent[] = cmd.images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
  await chat.session.prompt(cmd.text, { expandPromptTemplates: false, ...(images.length ? { images } : {}) });
  if (chat.restart) {
    chat.restart = false;
    await chat.session.setModel(rt.getModel(chat.escalated!.provider, chat.escalated!.id)!);
    await chat.session.prompt(CONTINUE, { expandPromptTemplates: false });
  }
  if (saidNothing(chat.session.messages.slice(before))) {
    log(`chat ${chat.id}: empty reply from ${cmd.model.provider}/${cmd.model.id}, asking once more`);
    await chat.session.prompt(NUDGE, { expandPromptTemplates: false });
  }
}

/** Run one user turn; resolves after `done` or `error` was emitted. */
export async function prompt(cmd: PromptInput, emit: ChatEmit): Promise<void> {
  let chat = chats.get(cmd.chat_id);
  if (chat?.busy) {
    emit({ kind: "error", message: "This chat is still answering. Stop it first." });
    return;
  }
  if (!chat) {
    const saved = loadState(cmd.state_path);
    chat = {
      id: cmd.chat_id,
      ctx: { api: cmd.api, slug: cmd.research },
      onDemand: new OnDemandMcp(log),
      statePath: cmd.state_path,
      state: saved ?? { version: 1, provider: cmd.model.provider, model: cmd.model.id, messages: [] },
      busy: false,
      steering: [],
      emittedText: false,
      acted: false,
      emit,
    };
    chats.set(cmd.chat_id, chat);
  }
  chat.emit = emit;
  chat.ctx = { api: cmd.api, slug: cmd.research };
  chat.busy = true;
  chat.emittedText = false;
  chat.escalated = undefined;
  chat.restart = false;
  emit({ kind: "start" });
  try {
    const rt = await chatRuntime();
    const external = await mcpTools(cmd.mcp_servers, log);
    const off = new Set(cmd.disabled_tools ?? []);
    const sleeping = cmd.on_demand_mcp_servers ?? [];
    chat.onDemand.configure(sleeping, !!cmd.mcp_auto_on, new Set(cmd.approved_mcp_servers ?? []), off);
    const saved = activePackages().some((p) => p.id === "billion-context") ? [readTool()] : [];
    const gateway = sleeping.length ? onDemandTools(sleeping, () => chat!.onDemand) : [];
    let approved = judgeApproved(cmd.text);
    const judge = judgeTool(() => chat!.ctx, {
      takeApproval: () => {
        const yes = approved;
        approved = false;
        return yes;
      },
      candidates: async () => routerCandidates(await connectedModels(rt), cmd.model.excluded_providers),
      model: (provider, id) => rt.getModel(provider, id) as any,
      complete: (model, context, signal) => rt.completeSimple(model as any, context as any, { signal } as any) as any,
      current: () => chat!.session?.model as any,
    });
    // With the Auto model, the router picks for this message and names the models to fall back to.
    const auto = cmd.model.provider === AUTO;
    const up = auto ? [escalateTool((reason) => moveUp(chat!, cmd, rt, reason))] : [];
    const tools = [...researchTools(() => chat!.ctx), ...changeTools(() => chat!.ctx), judge, ...up, ...saved, ...external.tools, ...gateway].filter((t) => !off.has(t.name));
    const choices: { provider: string; id: string; reason?: string; name?: string }[] = auto ? await autoChoices(chat, cmd, rt) : [cmd.model];
    if (!choices.length) throw new Error("Auto found no model for this message. Sign in or add a key under Settings → Providers.");
    emit({ kind: "init", mcp: { "pi-ml-research": "connected", ...external.status }, provider: choices[0].provider, model: choices[0].id, packages: activePackages().map((p) => p.id) });

    const before = chat.session?.messages.length ?? chat.state.messages.length;
    let spent = 0;
    let failed = "";
    for (const [i, choice] of choices.entries()) {
      const spec = { ...cmd.model, provider: choice.provider, id: choice.id };
      const next = i + 1 < choices.length;
      if (auto) emit({ kind: "route", provider: spec.provider, model: spec.id, name: (choice as Choice).name, reason: choice.reason, after: failed || undefined });
      const started = Date.now();
      chat.acted = false;
      try {
        await runTurn(chat, { ...cmd, model: spec }, tools, sleeping, rt);
      } catch (e) {
        if (!auto) throw e;
        routerStats.report(spec, false, Date.now() - started);
        if (!next || chat.acted) throw e;
        failed = `${spec.provider}/${spec.id} failed`;
        log(`chat ${chat.id}: ${failed}: ${String((e as Error)?.message ?? e)}`);
        continue;
      }
      const produced = chat.session!.messages.slice(before);
      const cost = spent + produced.reduce((sum, m: any) => sum + (m.role === "assistant" ? m.usage?.cost?.total ?? 0 : 0), 0);
      const last = [...produced].reverse().find((m: any) => m.role === "assistant") as any;
      const broken = last?.stopReason === "error" || saidNothing(produced);
      if (auto && last?.stopReason !== "aborted") routerStats.report(spec, !broken, Date.now() - started);
      if (auto && broken && next && !chat.acted) {
        // Nothing reached the researcher: forget the attempt and ask the next model.
        failed = `${spec.provider}/${spec.id} failed`;
        log(`chat ${chat.id}: ${failed}: ${last?.errorMessage ?? "empty reply"}`);
        (chat.session!.agent.state as any).messages = chat.session!.messages.slice(0, before);
        spent = cost;
        continue;
      }
      saveState(chat);
      chat.session!.clearQueue();
      if (chat.steering.length) emit({ kind: "steer_dropped", texts: chat.steering.splice(0) });
      if (last && (last.stopReason === "error" || last.stopReason === "aborted")) {
        emit({ kind: last.stopReason === "aborted" ? "done" : "error", message: last.errorMessage ?? "stopped", cost_usd: cost });
      } else if (saidNothing(produced)) {
        emit({ kind: "error", message: `The model returned an empty reply twice (${spec.provider}/${spec.id}).`, cost_usd: cost });
      } else {
        emit({ kind: "done", cost_usd: cost });
      }
      break;
    }
  } catch (e) {
    emit({ kind: "error", message: String((e as Error)?.message ?? e) });
  } finally {
    // a message still queued when the turn ends (stopped, or it failed) goes back to the researcher
    chat.session?.clearQueue();
    if (chat.steering.length) emit({ kind: "steer_dropped", texts: chat.steering.splice(0) });
    void chat.onDemand.turnOffAll(); // whatever this reply turned on goes off again, however the reply ended
    chat.busy = false;
  }
}

export function abort(chatId: string): void {
  const chat = chats.get(chatId);
  if (chat) chat.restart = false; // stopped by the researcher: no continuing on another model
  void chat?.session?.abort();
}

export async function close(chatId: string): Promise<void> {
  const chat = chats.get(chatId);
  chats.delete(chatId);
  void chat?.onDemand.turnOffAll();
  chat?.session?.dispose();
}

export function abortAll(): void {
  for (const chat of chats.values()) void chat.session?.abort();
}
