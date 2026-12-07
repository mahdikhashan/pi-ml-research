// pi-ml-research agent sidecar. The Python backend starts it and talks JSON lines over stdio.
//
//   stdin  {"type":"prompt", chat_id, research, api, system_prompt, model:{provider,id}, text, images?, state_path,
//           cwd, mcp_servers?, claude_path?, reasoning?}
//          {"type":"abort", chat_id}   {"type":"close", chat_id}   {"type":"shutdown"}
//   stdout {"type":"ready", providers}  {"type":"event", chat_id, event:{kind, ...}}
//
// Each chat is one pi Agent (pi-agent-core): pi runs the loop and the tools. The model is any pi-ai
// provider; the default, "claude-code", runs the Claude Code CLI in the background (claude-code/).
// Logs go to stderr; stdout carries protocol lines only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";

import { Agent, type AgentEvent, type AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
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

const models = builtinModels();
models.setProvider(claudeCodeProvider());

const chats = new Map<string, Chat>();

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
        sessionId: chat.id,
        toolExecution: "parallel",
        identity: { attribution: { name: "pi-ml-research", url: "https://github.com/mahdikhashan/pi-ml-research" } },
      });
      chat.agent.subscribe((event) => onAgentEvent(c, event));
    } else {
      chat.agent.state.model = model;
      chat.agent.state.tools = tools;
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
    log(`bad command: ${line.slice(0, 200)}`);
    return;
  }
  switch (cmd.type) {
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
