// The chat: one pi Agent (pi-agent-core) per chat id; pi runs the loop and the tools. The model is any
// pi-ai provider; the default, "claude-code", runs the Claude Code CLI in the background (claude-code/).
// Events go to the caller's `emit` (the Prompt stream): {kind: start|init|text|tool|tool_result|done|error}.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { Agent, type AgentEvent, type AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";

import { CLAUDE_CODE_PROVIDER } from "./claude-code/provider.ts";
import { claudeSession, disposeClaudeSession } from "./claude-code/session.ts";
import { apiKeyFor, log, models } from "./runtime.ts";
import { mcpTools, type McpServerSpec } from "./tools/mcp.ts";
import { researchTools, type ResearchContext } from "./tools/research.ts";

export type ChatEmit = (event: Record<string, unknown>) => void;

export interface PromptInput {
  chat_id: string;
  research: string;
  api: string;
  system_prompt: string;
  model: { provider: string; id: string; reasoning?: string };
  text: string;
  images: { data: string; mimeType: string }[];
  state_path: string;
  cwd: string;
  mcp_servers: McpServerSpec[];
  claude_path?: string;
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
  emit: ChatEmit;
}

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
      if ((event.message as any).role === "assistant" && chat.emittedText) chat.emit({ kind: "text", text: "\n\n" });
      break;
    case "message_update": {
      const e = event.assistantMessageEvent;
      if (e.type === "text_delta") {
        chat.emittedText = true;
        chat.emit({ kind: "text", text: e.delta });
      }
      break;
    }
    case "tool_execution_start":
      chat.emit({ kind: "tool", id: event.toolCallId, name: event.toolName, input: event.args });
      break;
    case "tool_execution_end":
      chat.emit({ kind: "tool_result", id: event.toolCallId, name: event.toolName, is_error: event.isError, ms: event.durationMs });
      break;
    default:
      break;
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
      statePath: cmd.state_path,
      state: saved ?? { version: 1, provider: cmd.model.provider, model: cmd.model.id, messages: [] },
      busy: false,
      emittedText: false,
      emit,
    };
    chats.set(cmd.chat_id, chat);
  }
  chat.emit = emit;
  chat.ctx = { api: cmd.api, slug: cmd.research };
  chat.busy = true;
  chat.emittedText = false;
  emit({ kind: "start" });
  try {
    const model = models.getModel(cmd.model.provider, cmd.model.id);
    if (!model) throw new Error(`Unknown model ${cmd.model.provider}/${cmd.model.id}`);
    if (chat.state.provider !== cmd.model.provider) chat.state.claude_session_id = undefined; // a Claude session only resumes under Claude Code
    chat.state.provider = cmd.model.provider;
    chat.state.model = cmd.model.id;
    const reasoning = (cmd.model.reasoning || "off") as any;

    if (cmd.model.provider === CLAUDE_CODE_PROVIDER) {
      const c = chat;
      claudeSession(chat.id, {
        cwd: cmd.cwd,
        resumeId: chat.state.claude_session_id,
        claudePath: cmd.claude_path || undefined,
        log,
        onSessionId: (id) => {
          c.state.claude_session_id = id;
        },
      });
    }

    const external = await mcpTools(cmd.mcp_servers, log);
    emit({ kind: "init", mcp: { "pi-ml-research": "connected", ...external.status }, provider: cmd.model.provider, model: cmd.model.id });
    const tools = [...researchTools(() => chat!.ctx), ...external.tools];

    if (!chat.agent) {
      const c = chat;
      chat.agent = new Agent({
        initialState: { systemPrompt: cmd.system_prompt, model, tools, messages: chat.state.messages, thinkingLevel: reasoning },
        streamFn: models.streamSimple.bind(models),
        getApiKey: (provider) => apiKeyFor(provider),
        sessionId: chat.id,
        toolExecution: "parallel",
        identity: { attribution: { name: "pi-ml-research", url: "https://github.com/mahdikhashan/pi-ml-research" } },
      });
      chat.agent.subscribe((event) => onAgentEvent(c, event));
    } else {
      chat.agent.state.model = model;
      chat.agent.state.tools = tools;
      chat.agent.state.thinkingLevel = reasoning;
    }

    const before = chat.agent.state.messages.length;
    const images: ImageContent[] = cmd.images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
    await chat.agent.prompt(cmd.text, images.length ? images : undefined);

    const produced = chat.agent.state.messages.slice(before);
    const cost = produced.reduce((sum, m: any) => sum + (m.role === "assistant" ? m.usage?.cost?.total ?? 0 : 0), 0);
    const last = [...produced].reverse().find((m: any) => m.role === "assistant") as any;
    saveState(chat);
    if (last && (last.stopReason === "error" || last.stopReason === "aborted")) {
      emit({ kind: last.stopReason === "aborted" ? "done" : "error", message: last.errorMessage ?? "stopped", cost_usd: cost });
    } else {
      emit({ kind: "done", cost_usd: cost });
    }
  } catch (e) {
    emit({ kind: "error", message: String((e as Error)?.message ?? e) });
  } finally {
    chat.busy = false;
  }
}

export function abort(chatId: string): void {
  chats.get(chatId)?.agent?.abort();
}

export async function close(chatId: string): Promise<void> {
  chats.delete(chatId);
  await disposeClaudeSession(chatId);
}

export function abortAll(): void {
  for (const chat of chats.values()) chat.agent?.abort();
}
