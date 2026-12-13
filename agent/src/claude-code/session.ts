// A live Claude Code CLI process for one chat, driven turn by turn by the pi agent loop.
//
// pi owns the loop. Each pi turn calls the stream function, which lands here:
//   1. tool results from pi (the tail of the transcript) answer the CLI's held MCP calls;
//      new user messages are written to the CLI's stdin (stream-json);
//   2. CLI output is parsed into one pi assistant message (text, thinking, tool calls);
//   3. the turn ends with `toolUse` when the CLI is waiting on held bridge calls (pi then runs the
//      tools and calls us again), or with `stop` when the CLI reports its `result`.
// The process keeps stdin open between user messages; if it is gone (restart, model change), a new one
// resumes the Claude session (`--resume`), or — with no session id — starts fresh with the earlier
// transcript rendered into the first message.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type ImageContent,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type TextContent,
  type Tool,
  type ToolCall,
  type ToolResultMessage,
  type TranscriptContext,
} from "@earendil-works/pi-ai";

import { BRIDGE_NAME, BRIDGE_PREFIX, stripBridgePrefix, toCallToolResult, ToolBridge, type HeldCall } from "./bridge.ts";

export interface SessionConfig {
  cwd: string;
  /** Claude session id from an earlier run of this chat, for --resume. */
  resumeId?: string;
  onSessionId?: (id: string) => void;
  claudePath?: string;
  log?: (msg: string) => void;
  /** One-shot session (a pipeline subagent child): end the CLI process after its final answer. */
  ephemeral?: boolean;
}

type InboxItem = { kind: "line"; data: any } | { kind: "call"; call: HeldCall } | { kind: "exit"; code: number | null; stderr: string };

const SETTLE_MS = 300; // let parallel tool calls from one assistant message arrive together
// A chat keeps its CLI process (about 150 MB) for the next message, but not for ever: after this long without one it
// is ended, and the next message resumes the Claude session. Waiting on tools gets longer than a tool may run.
const IDLE_MS = Number(process.env.PMR_CLAUDE_IDLE_MS) || 10 * 60_000;
const TOOL_IDLE_MS = IDLE_MS * 3;

class Inbox {
  private items: InboxItem[] = [];
  private waiter?: (item: InboxItem | null) => void;
  push(item: InboxItem): void {
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = undefined;
      w(item);
    } else this.items.push(item);
  }
  next(timeoutMs?: number): Promise<InboxItem | null> {
    const item = this.items.shift();
    if (item) return Promise.resolve(item);
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      this.waiter = (it) => {
        if (timer) clearTimeout(timer);
        resolve(it);
      };
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          this.waiter = undefined;
          resolve(null);
        }, timeoutMs);
      }
    });
  }
}

function systemOf(messages: Message[]): { prompt: string; tools: Tool[] } {
  let prompt = "";
  const tools = new Map<string, Tool>();
  messages.forEach((m, i) => {
    if (m.role !== "system") return;
    const text = typeof m.content === "string" ? m.content : m.content.map((c) => c.text).join("\n");
    const sections = Object.values(m.sections ?? {}).filter((s): s is string => typeof s === "string");
    if (i === 0) prompt = [text, ...sections].filter(Boolean).join("\n\n");
    for (const t of m.toolsAdded ?? []) tools.set(t.name, t);
    for (const t of m.toolsRemoved ?? []) tools.delete(t.name);
  });
  return { prompt, tools: [...tools.values()] };
}

function userBlocks(content: string | (TextContent | ImageContent)[]): object[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return content.map((c) =>
    c.type === "text" ? { type: "text", text: c.text } : { type: "image", source: { type: "base64", media_type: c.mimeType, data: c.data } },
  );
}

/** Earlier conversation as plain text, for a fresh CLI session that cannot resume. */
function renderTranscript(messages: Message[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === "user") lines.push(`USER: ${typeof m.content === "string" ? m.content : m.content.map((c) => (c.type === "text" ? c.text : "[image]")).join(" ")}`);
    else if (m.role === "assistant") {
      for (const c of m.content) {
        if (c.type === "text" && c.text.trim()) lines.push(`ASSISTANT: ${c.text}`);
        if (c.type === "toolCall") lines.push(`ASSISTANT called ${c.name}(${JSON.stringify(c.arguments).slice(0, 300)})`);
      }
    } else if (m.role === "toolResult") lines.push(`TOOL ${m.toolName} → ${m.content.map((c) => (c.type === "text" ? c.text : "[image]")).join(" ").slice(0, 400)}`);
  }
  return lines.join("\n");
}

function emptyMessage(model: Model<Api>): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

export class ClaudeCodeSession {
  private proc?: ChildProcessWithoutNullStreams;
  private inbox = new Inbox();
  private bridge = new ToolBridge();
  private sent = -1; // transcript messages already handed to the CLI (-1: not yet decided)
  private procKey = "";
  private tmp?: string;
  /** Held calls given to pi as tool calls, by tool call id, awaiting pi's results. */
  private awaitingPi = new Map<string, HeldCall>();
  private stderr = "";
  private idle?: NodeJS.Timeout;

  constructor(readonly chatId: string, private config: SessionConfig) {
    this.bridge.onCall = (call) => this.inbox.push({ kind: "call", call });
  }

  configure(config: Partial<SessionConfig>): void {
    this.config = { ...this.config, ...config };
  }

  private log(msg: string): void {
    this.config.log?.(`[claude-code ${this.chatId}] ${msg}`);
  }

  stream(model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream {
    const out = createAssistantMessageEventStream();
    void this.turn(model, context, options, out).catch((err) => {
      const msg = emptyMessage(model);
      msg.stopReason = options?.signal?.aborted ? "aborted" : "error";
      msg.errorMessage = String(err?.message ?? err);
      out.push({ type: "error", reason: msg.stopReason as "aborted" | "error", error: msg });
    });
    return out;
  }

  private async ensureProcess(model: Model<Api>, system: string, reasoning?: string): Promise<boolean> {
    const key = `${model.id}|${reasoning ?? ""}|${system}`;
    if (this.proc && this.proc.exitCode === null && this.procKey === key) return false;
    this.kill("restarting the Claude Code process");
    await this.bridge.start();
    this.tmp ??= mkdtempSync(join(tmpdir(), "pi-ml-research-cc-"));
    const promptFile = join(this.tmp, "system.md");
    const mcpFile = join(this.tmp, "mcp.json");
    writeFileSync(promptFile, system || "You are a helpful research assistant.", { mode: 0o600 });
    writeFileSync(mcpFile, JSON.stringify(this.bridge.mcpConfig()), { mode: 0o600 });
    const args = [
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      "--model", model.id,
      "--system-prompt-file", promptFile,
      "--tools", "",
      "--strict-mcp-config", "--mcp-config", mcpFile,
      "--allowedTools", `mcp__${BRIDGE_NAME}`,
      "--setting-sources", "",
      "--disable-slash-commands",
    ];
    if (reasoning && ["low", "medium", "high", "xhigh", "max"].includes(reasoning)) args.push("--effort", reasoning);
    if (this.config.resumeId) args.push("--resume", this.config.resumeId);
    this.log(`spawn claude ${this.config.resumeId ? `(resume ${this.config.resumeId})` : "(new session)"}`);
    const proc = spawn(this.config.claudePath ?? "claude", args, {
      cwd: this.config.cwd,
      env: { ...process.env, MCP_TOOL_TIMEOUT: "900000", MCP_TIMEOUT: "30000" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const inbox = (this.inbox = new Inbox()); // events of an earlier process never reach this one
    this.proc = proc;
    this.procKey = key;
    this.stderr = "";
    proc.stderr.on("data", (b: Buffer) => (this.stderr = (this.stderr + b.toString()).slice(-4000)));
    createInterface({ input: proc.stdout }).on("line", (line) => {
      if (!line.trim()) return;
      try {
        inbox.push({ kind: "line", data: JSON.parse(line) });
      } catch {
        this.log(`unparsed: ${line.slice(0, 200)}`);
      }
    });
    proc.on("exit", (code) => {
      if (this.proc === proc) this.proc = undefined;
      inbox.push({ kind: "exit", code, stderr: this.stderr });
    });
    return true;
  }

  private write(obj: object): void {
    this.proc?.stdin.write(JSON.stringify(obj) + "\n");
  }

  /** End the process if nothing more is asked of it for `ms`. */
  private endWhenIdle(ms: number): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (!this.proc) return;
      this.log("ending the idle Claude Code process");
      this.kill("idle");
    }, ms);
    this.idle.unref();
  }

  kill(reason = "stopped"): void {
    clearTimeout(this.idle);
    this.bridge.failAll(reason);
    this.awaitingPi.clear();
    if (this.proc && this.proc.exitCode === null) this.proc.kill("SIGTERM");
    this.proc = undefined;
  }

  async dispose(): Promise<void> {
    this.kill("chat closed");
    await this.bridge.close();
    if (this.tmp) rmSync(this.tmp, { recursive: true, force: true });
  }

  private async turn(model: Model<Api>, context: TranscriptContext, options: SimpleStreamOptions | undefined, out: AssistantMessageEventStream): Promise<void> {
    const signal = options?.signal;
    clearTimeout(this.idle);
    const msgs = context.messages;
    const { prompt, tools } = systemOf(msgs);
    this.bridge.tools = tools;

    // 1. Hand pi's tool results to the held MCP calls.
    if (this.sent < 0) {
      // First turn for this session object: with a resumable Claude session, only the newest user
      // input is new; otherwise everything after the system prompt is.
      const lastAssistant = msgs.map((m) => m.role).lastIndexOf("assistant");
      this.sent = this.config.resumeId ? lastAssistant + 1 : msgs.findIndex((m) => m.role !== "system");
      if (this.sent < 0) this.sent = msgs.length;
    }
    const tail = msgs.slice(this.sent);
    // A message steered in while the CLI waits on tools is written first, so it arrives with their results.
    const steered = this.awaitingPi.size > 0 && this.proc?.exitCode === null ? tail.filter((m) => m.role === "user") : [];
    for (const u of steered) this.write({ type: "user", message: { role: "user", content: userBlocks((u as any).content) } });
    for (const m of tail) {
      if (m.role !== "toolResult") continue;
      const held = this.awaitingPi.get(m.toolCallId);
      if (held) {
        held.respond(toCallToolResult(m as ToolResultMessage));
        this.awaitingPi.delete(m.toolCallId);
      }
    }
    for (const [id, held] of this.awaitingPi) {
      held.respond({ content: [{ type: "text", text: "The tool was not run." }], isError: true });
      this.awaitingPi.delete(id);
    }

    // 2. New user input → the CLI (starting or resuming a process when needed).
    const users = tail.filter((m) => m.role === "user" && !steered.includes(m));
    const started = await this.ensureProcess(model, prompt, options?.reasoning);
    if (started && !this.config.resumeId) {
      const before = msgs.slice(0, this.sent).filter((m) => m.role !== "system");
      if (before.length) {
        this.write({ type: "user", message: { role: "user", content: [{ type: "text", text: `Earlier in this conversation (for context):\n${renderTranscript(before)}` }] } });
      }
    }
    for (const u of users) this.write({ type: "user", message: { role: "user", content: userBlocks(u.content as any) } });
    this.sent = msgs.length;

    // 3. Read the CLI until it waits on held tool calls or reports its result.
    const message = emptyMessage(model);
    out.push({ type: "start", partial: message });
    const onAbort = () => this.kill("aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await this.read(message, out, signal);
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.endWhenIdle(message.stopReason === "toolUse" ? TOOL_IDLE_MS : IDLE_MS);
    }
  }

  private async read(message: AssistantMessage, out: AssistantMessageEventStream, signal?: AbortSignal): Promise<void> {
    const blockIndex = new Map<number, number>(); // CLI content block index → pi content index
    const json = new Map<number, string>(); // pi content index → partial tool input JSON
    const streamedIds = new Set<string>();
    const unannounced: HeldCall[] = [];
    let apiMessageOpen = false;
    let currentId = "";

    const finishToolUse = () => {
      // Exactly the held calls become pi tool calls; streamed tool blocks without a held call are dropped.
      const keep = new Set(unannounced.map((c) => c.id));
      message.content = message.content.filter((c) => c.type !== "toolCall" || keep.has(c.id));
      for (const call of unannounced) {
        let tc = message.content.find((c): c is ToolCall => c.type === "toolCall" && c.id === call.id);
        if (!tc) {
          tc = { type: "toolCall", id: call.id, name: stripBridgePrefix(call.name), arguments: {} };
          message.content.push(tc);
          const idx = message.content.length - 1;
          out.push({ type: "toolcall_start", contentIndex: idx, partial: message });
        }
        tc.arguments = call.args as any; // the MCP arguments are authoritative
        tc.name = stripBridgePrefix(call.name);
        out.push({ type: "toolcall_end", contentIndex: message.content.indexOf(tc), toolCall: tc, partial: message });
        this.awaitingPi.set(call.id, call);
      }
      message.stopReason = "toolUse";
      out.push({ type: "done", reason: "toolUse", message });
    };

    for (;;) {
      if (signal?.aborted) throw new Error("aborted");
      const settle = unannounced.length > 0 && !apiMessageOpen;
      const item = await this.inbox.next(settle ? SETTLE_MS : undefined);
      if (item === null) {
        finishToolUse();
        return;
      }
      if (item.kind === "exit") {
        if (signal?.aborted) throw new Error("aborted");
        throw new Error(`Claude Code exited (code ${item.code}). ${item.stderr.trim().slice(-600)}`);
      }
      if (item.kind === "call") {
        unannounced.push(item.call);
        continue;
      }
      const d = item.data;
      switch (d.type) {
        case "system":
          if (d.subtype === "init" && d.session_id) {
            this.config.resumeId = d.session_id;
            this.config.onSessionId?.(d.session_id);
          }
          break;
        case "stream_event": {
          const ev = d.event ?? {};
          if (ev.type === "message_start") {
            apiMessageOpen = true;
            blockIndex.clear();
            currentId = ev.message?.id ?? "";
            if (currentId) streamedIds.add(currentId);
            const u = ev.message?.usage;
            if (u) {
              message.usage.input += u.input_tokens ?? 0;
              message.usage.cacheRead += u.cache_read_input_tokens ?? 0;
              message.usage.cacheWrite += u.cache_creation_input_tokens ?? 0;
            }
          } else if (ev.type === "content_block_start") {
            const b = ev.content_block ?? {};
            let idx = -1;
            if (b.type === "text") {
              message.content.push({ type: "text", text: "" });
              idx = message.content.length - 1;
              out.push({ type: "text_start", contentIndex: idx, partial: message });
            } else if (b.type === "thinking") {
              message.content.push({ type: "thinking", thinking: "" });
              idx = message.content.length - 1;
              out.push({ type: "thinking_start", contentIndex: idx, partial: message });
            } else if (b.type === "tool_use") {
              message.content.push({ type: "toolCall", id: b.id, name: stripBridgePrefix(b.name ?? ""), arguments: {} });
              idx = message.content.length - 1;
              json.set(idx, "");
              out.push({ type: "toolcall_start", contentIndex: idx, partial: message });
            }
            if (idx >= 0) blockIndex.set(ev.index, idx);
          } else if (ev.type === "content_block_delta") {
            const idx = blockIndex.get(ev.index);
            if (idx === undefined) break;
            const block = message.content[idx];
            const delta = ev.delta ?? {};
            if (delta.type === "text_delta" && block.type === "text") {
              block.text += delta.text;
              out.push({ type: "text_delta", contentIndex: idx, delta: delta.text, partial: message });
            } else if (delta.type === "thinking_delta" && block.type === "thinking") {
              block.thinking += delta.thinking;
              out.push({ type: "thinking_delta", contentIndex: idx, delta: delta.thinking, partial: message });
            } else if (delta.type === "input_json_delta" && block.type === "toolCall") {
              json.set(idx, (json.get(idx) ?? "") + delta.partial_json);
              out.push({ type: "toolcall_delta", contentIndex: idx, delta: delta.partial_json, partial: message });
            }
          } else if (ev.type === "content_block_stop") {
            const idx = blockIndex.get(ev.index);
            if (idx === undefined) break;
            const block = message.content[idx];
            if (block.type === "text") out.push({ type: "text_end", contentIndex: idx, content: block.text, partial: message });
            else if (block.type === "thinking") out.push({ type: "thinking_end", contentIndex: idx, content: block.thinking, partial: message });
            else if (block.type === "toolCall") {
              try {
                block.arguments = JSON.parse(json.get(idx) || "{}");
              } catch {
                block.arguments = {};
              }
            }
          } else if (ev.type === "message_delta") {
            message.usage.output += ev.usage?.output_tokens ?? 0;
          } else if (ev.type === "message_stop") {
            apiMessageOpen = false;
          }
          break;
        }
        case "assistant": {
          // Without partial messages (non-streamed fallback), take the whole message.
          const id = d.message?.id ?? "";
          if (id && streamedIds.has(id)) break;
          for (const b of d.message?.content ?? []) {
            if (b.type === "text" && b.text) {
              message.content.push({ type: "text", text: b.text });
              const idx = message.content.length - 1;
              out.push({ type: "text_start", contentIndex: idx, partial: message });
              out.push({ type: "text_delta", contentIndex: idx, delta: b.text, partial: message });
              out.push({ type: "text_end", contentIndex: idx, content: b.text, partial: message });
            } else if (b.type === "tool_use" && String(b.name).startsWith(BRIDGE_PREFIX)) {
              message.content.push({ type: "toolCall", id: b.id, name: stripBridgePrefix(b.name), arguments: b.input ?? {} });
            }
          }
          break;
        }
        case "result": {
          message.usage.cost.total = d.total_cost_usd ?? 0;
          message.usage.cost.totalFromProvider = true;
          message.usage.totalTokens = message.usage.input + message.usage.output + message.usage.cacheRead + message.usage.cacheWrite;
          if (d.session_id) {
            this.config.resumeId = d.session_id;
            this.config.onSessionId?.(d.session_id);
          }
          // Tool blocks that never reached the bridge are not pi's to run.
          message.content = message.content.filter((c) => c.type !== "toolCall");
          if (d.is_error || (d.subtype && d.subtype !== "success")) {
            message.stopReason = "error";
            message.errorMessage = String(d.result ?? d.subtype ?? "Claude Code error").slice(0, 1000);
            out.push({ type: "error", reason: "error", error: message });
          } else {
            message.stopReason = "stop";
            out.push({ type: "done", reason: "stop", message });
          }
          if (this.config.ephemeral) setImmediate(() => void disposeClaudeSession(this.chatId));
          return;
        }
        default:
          break;
      }
    }
  }
}

const sessions = new Map<string, ClaudeCodeSession>();
let defaults: SessionConfig = { cwd: process.cwd() };

/** Config for sessions nobody configured: pipeline subagent children, which are one-shot. */
export function setDefaultClaudeConfig(config: Partial<SessionConfig>): void {
  defaults = { ...defaults, ...config };
}

export function claudeSession(chatId: string, config?: SessionConfig): ClaudeCodeSession {
  let s = sessions.get(chatId);
  if (!s) {
    s = new ClaudeCodeSession(chatId, config ?? { ...defaults, ephemeral: true });
    sessions.set(chatId, s);
  } else if (config) s.configure(config);
  return s;
}

export async function disposeClaudeSession(chatId: string): Promise<void> {
  const s = sessions.get(chatId);
  sessions.delete(chatId);
  await s?.dispose();
}

export async function disposeAllClaudeSessions(): Promise<void> {
  await Promise.all([...sessions.keys()].map(disposeClaudeSession));
}
