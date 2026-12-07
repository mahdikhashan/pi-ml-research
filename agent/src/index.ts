// pi-ml-research agent sidecar. The Python backend starts it and talks JSON lines over stdio.
//
//   stdin  {"type":"prompt", chat_id, research, api, system_prompt, model:{provider,id}, text, images?, state_path,
//           cwd, mcp_servers?, claude_path?, reasoning?, api_keys?}
//          {"type":"abort", chat_id}   {"type":"close", chat_id}   {"type":"shutdown"}
//          requests, answered by {"type":"response", req_id, ...} (or {..., error}):
//          {"type":"providers", req_id, api_keys?}        → {providers:[{id, name, models:[{id, name, reasoning,
//                                                            thinking_levels}], configured, auth_source?, api_key}]}
//          {"type":"refresh_models", req_id, api_keys?}   → {errors:{provider: message}, providers}
//          {"type":"mcp_status", req_id, mcp_servers}      → {status:{name: connected|failed}, tools:{name: count}}
//   stdout {"type":"ready", providers}  {"type":"event", chat_id, event:{kind, ...}}  {"type":"response", ...}
//
// Each chat is one pi Agent (pi-agent-core): pi runs the loop and the tools. The model is any pi-ai
// provider; the default, "claude-code", runs the Claude Code CLI in the background (claude-code/).
// API keys arrive with each command (the app keeps them in the Keychain) and live in memory only.
// Logs go to stderr and never contain command bodies (they can carry keys); stdout carries protocol lines only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";

import { Agent, type AgentEvent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { InMemoryCredentialStore, getSupportedThinkingLevels, type ImageContent } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";

import { CLAUDE_CODE_PROVIDER, claudeCodeProvider } from "./claude-code/provider.ts";
import { claudeSession, disposeAllClaudeSessions, disposeClaudeSession } from "./claude-code/session.ts";
import { closeMcp, mcpTools, type McpServerSpec } from "./tools/mcp.ts";
import { researchTools, type ResearchContext } from "./tools/research.ts";

interface PromptCommand {
  type: "prompt";
  chat_id: string;
  research: string;
  api: string;
  system_prompt: string;
  model: { provider: string; id: string };
  text: string;
  images?: { data: string; mimeType: string }[];
  state_path: string;
  cwd: string;
  mcp_servers?: McpServerSpec[];
  claude_path?: string;
  reasoning?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  api_keys?: Record<string, string>;
}

interface ChatState {
  version: 1;
  provider: string;
  model: string;
  claude_session_id?: string;
  messages: AgentMessage[];
}

interface Chat {
  id: string;
  agent?: Agent;
  ctx: ResearchContext;
  statePath: string;
  state: ChatState;
  busy: boolean;
  emittedText: boolean;
}

const log = (msg: string) => process.stderr.write(`[agent] ${msg}\n`);
const send = (obj: object) => process.stdout.write(JSON.stringify(obj) + "\n");
const emit = (chatId: string, event: Record<string, unknown>) => send({ type: "event", chat_id: chatId, event });

// Keys from the app, also put into pi's (in-memory) credential store so auth checks and catalog
// refreshes see them. Ambient keys (e.g. ANTHROPIC_API_KEY in the environment) still work.
const credentials = new InMemoryCredentialStore();
const apiKeys = new Map<string, string>();
const models = builtinModels({ credentials });
models.setProvider(claudeCodeProvider());

async function setApiKeys(keys: Record<string, string> | undefined): Promise<void> {
  if (!keys) return;
  for (const id of [...apiKeys.keys()]) {
    if (!keys[id]) {
      apiKeys.delete(id);
      await credentials.delete(id);
    }
  }
  for (const [id, key] of Object.entries(keys)) {
    if (typeof key !== "string" || !key || apiKeys.get(id) === key) continue;
    apiKeys.set(id, key);
    await credentials.modify(id, async () => ({ type: "api_key", key }));
  }
}

const chats = new Map<string, Chat>();

async function listProviders() {
  const out = [];
  for (const p of models.getProviders()) {
    if (!p.auth.apiKey && p.id !== CLAUDE_CODE_PROVIDER) continue; // OAuth-only providers need a login flow
    let check: { source?: string } | undefined;
    try {
      check = await models.checkAuth(p.id);
    } catch {
      check = undefined;
    }
    out.push({
      id: p.id,
      name: p.name,
      api_key: !!p.auth.apiKey && p.id !== CLAUDE_CODE_PROVIDER,
      configured: !!check,
      auth_source: apiKeys.has(p.id) ? "app" : check?.source,
      models: models.getModels(p.id).map((m) => ({ id: m.id, name: m.name, reasoning: !!m.reasoning, thinking_levels: getSupportedThinkingLevels(m) })),
    });
  }
  return out;
}

async function request(cmd: any): Promise<void> {
  const reply = (body: object): void => void send({ type: "response", req_id: cmd.req_id, ...body });
  try {
    switch (cmd.type) {
      case "providers":
        await setApiKeys(cmd.api_keys);
        return reply({ providers: await listProviders() });
      case "refresh_models": {
        await setApiKeys(cmd.api_keys);
        const r = await models.refresh({ allowNetwork: true, force: true });
        const errors: Record<string, string> = {};
        for (const [id, e] of r.errors) errors[id] = String(e?.message ?? e);
        return reply({ errors, providers: await listProviders() });
      }
      case "mcp_status": {
        const { tools, status } = await mcpTools(cmd.mcp_servers ?? [], log);
        const counts: Record<string, number> = {};
        for (const t of tools) {
          const server = (t.label ?? "").split(":")[0];
          counts[server] = (counts[server] ?? 0) + 1;
        }
        return reply({ status, tools: counts });
      }
    }
  } catch (e) {
    reply({ error: String((e as Error)?.message ?? e) });
  }
}

function loadState(path: string): ChatState | undefined {
  try {
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as ChatState;
  } catch (e) {
    log(`could not read ${path}: ${String(e)}`);
  }
  return undefined;
}

function saveState(chat: Chat): void {
  if (chat.agent) chat.state.messages = chat.agent.state.messages.filter((m) => (m as any).role !== "system");
  mkdirSync(dirname(chat.statePath), { recursive: true });
  writeFileSync(chat.statePath, JSON.stringify(chat.state));
}

function onAgentEvent(chat: Chat, event: AgentEvent): void {
  switch (event.type) {
    case "message_start":
      if ((event.message as any).role === "assistant" && chat.emittedText) emit(chat.id, { kind: "text", text: "\n\n" });
      break;
    case "message_update": {
      const e = event.assistantMessageEvent;
      if (e.type === "text_delta") {
        chat.emittedText = true;
        emit(chat.id, { kind: "text", text: e.delta });
      }
      break;
    }
    case "tool_execution_start":
      emit(chat.id, { kind: "tool", id: event.toolCallId, name: event.toolName, input: event.args });
      break;
    case "tool_execution_end":
      emit(chat.id, { kind: "tool_result", id: event.toolCallId, name: event.toolName, is_error: event.isError, ms: event.durationMs });
      break;
    default:
      break;
  }
}

async function prompt(cmd: PromptCommand): Promise<void> {
  let chat = chats.get(cmd.chat_id);
  if (chat?.busy) {
    emit(cmd.chat_id, { kind: "error", message: "This chat is still answering. Stop it first." });
    return;
  }
  if (!chat) {
    const saved = loadState(cmd.state_path);
    chat = {
      id: cmd.chat_id,
      ctx: { api: cmd.api, slug: cmd.research },
      statePath: cmd.state_path,
      state: saved ?? { version: 1, provider: cmd.model.provider, model: cmd.model.id, messages: [] },
      busy: false,
      emittedText: false,
    };
    chats.set(cmd.chat_id, chat);
  }
  chat.ctx = { api: cmd.api, slug: cmd.research };
  chat.busy = true;
  chat.emittedText = false;
  emit(chat.id, { kind: "start" });
  try {
    await setApiKeys(cmd.api_keys);
    const model = models.getModel(cmd.model.provider, cmd.model.id);
    if (!model) throw new Error(`Unknown model ${cmd.model.provider}/${cmd.model.id}`);
    if (chat.state.provider !== cmd.model.provider) chat.state.claude_session_id = undefined; // a Claude session only resumes under Claude Code
    chat.state.provider = cmd.model.provider;
    chat.state.model = cmd.model.id;

    if (cmd.model.provider === CLAUDE_CODE_PROVIDER) {
      const c = chat;
      claudeSession(chat.id, {
        cwd: cmd.cwd,
        resumeId: chat.state.claude_session_id,
        claudePath: cmd.claude_path,
        log,
        onSessionId: (id) => {
          c.state.claude_session_id = id;
        },
      });
    }

    const external = await mcpTools(cmd.mcp_servers ?? [], log);
    emit(chat.id, { kind: "init", mcp: { "pi-ml-research": "connected", ...external.status }, provider: cmd.model.provider, model: cmd.model.id });
    const tools = [...researchTools(() => chat!.ctx), ...external.tools];

    if (!chat.agent) {
      const c = chat;
      chat.agent = new Agent({
        initialState: { systemPrompt: cmd.system_prompt, model, tools, messages: chat.state.messages, thinkingLevel: cmd.reasoning ?? "off" },
        streamFn: models.streamSimple.bind(models),
        getApiKey: (provider) => apiKeys.get(provider),
        sessionId: chat.id,
        toolExecution: "parallel",
        identity: { attribution: { name: "pi-ml-research", url: "https://github.com/mahdikhashan/pi-ml-research" } },
      });
      chat.agent.subscribe((event) => onAgentEvent(c, event));
    } else {
      chat.agent.state.model = model;
      chat.agent.state.tools = tools;
      chat.agent.state.thinkingLevel = cmd.reasoning ?? "off";
    }

    const before = chat.agent.state.messages.length;
    const images: ImageContent[] = (cmd.images ?? []).map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
    await chat.agent.prompt(cmd.text, images.length ? images : undefined);

    const produced = chat.agent.state.messages.slice(before);
    const cost = produced.reduce((sum, m: any) => sum + (m.role === "assistant" ? m.usage?.cost?.total ?? 0 : 0), 0);
    const last = [...produced].reverse().find((m: any) => m.role === "assistant") as any;
    saveState(chat);
    if (last && (last.stopReason === "error" || last.stopReason === "aborted")) {
      emit(chat.id, { kind: last.stopReason === "aborted" ? "done" : "error", message: last.errorMessage ?? "stopped", cost_usd: cost });
    } else {
      emit(chat.id, { kind: "done", cost_usd: cost });
    }
  } catch (e) {
    emit(chat.id, { kind: "error", message: String((e as Error)?.message ?? e) });
  } finally {
    chat.busy = false;
  }
}

async function shutdown(): Promise<void> {
  for (const chat of chats.values()) chat.agent?.abort();
  await disposeAllClaudeSessions();
  await closeMcp();
  process.exit(0);
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let cmd: any;
  try {
    cmd = JSON.parse(line);
  } catch {
    log(`bad command (${line.length} chars, not logged)`);
    return;
  }
  switch (cmd.type) {
    case "providers":
    case "refresh_models":
    case "mcp_status":
      void request(cmd);
      break;
    case "prompt":
      void prompt(cmd as PromptCommand);
      break;
    case "abort":
      chats.get(cmd.chat_id)?.agent?.abort();
      break;
    case "close":
      chats.delete(cmd.chat_id);
      void disposeClaudeSession(cmd.chat_id);
      break;
    case "shutdown":
      void shutdown();
      break;
  }
});
process.stdin.on("end", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

send({ type: "ready", providers: models.getProviders().map((p) => p.id) });
log("ready");
