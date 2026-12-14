// pi packages the app ships and can turn on (Settings → Packages). Each one is a pi extension loaded into
// the subagent host and into every pipeline child. The list is fixed here: packages are pinned in
// package.json and shipped with the app, never installed or updated at runtime.
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { log } from "./runtime.ts";

export interface PiPackage {
  id: string;
  /** The pi extension entry (or entries), relative to node_modules. */
  entry: string | string[];
  /** Prepare the environment before the extension loads (state folder, switches). */
  setup?: (home: string) => void;
  /** Packages that register the same tools: only the first enabled one of a group is loaded. */
  conflicts?: string[];
}

export const PACKAGES: PiPackage[] = [
  {
    // Context compression (https://pi.dev/packages/billion-context): a local proxy between pi and the
    // model API that lets the model fold old context into summaries and restore it when needed.
    id: "billion-context",
    entry: "billion-context/dist/agent/billion-context.js",
    setup(home) {
      // Locked down for the app: no self-update (it would rewrite shipped code), no downloads, its state
      // and config in the service's folder, its proxy on loopback.
      const dir = join(home, "billion-context");
      mkdirSync(dir, { recursive: true });
      const config = join(dir, "config.json");
      writeFileSync(config, JSON.stringify({ autoUpdate: false, storage: { sqliteAutoDownload: false } }, null, 1));
      process.env.ACP_AUTO_UPDATE = "0";
      process.env.BILI_CONFIG_FILE = config;
      process.env.BILI_SESSIONS_DIR = join(dir, "sessions");
      process.env.BILI_SQLITE_AUTO_DOWNLOAD = "0";
      process.env.BILI_PARENT_PID = String(process.pid);
    },
  },
  {
    // OpenCode models (https://pi.dev/packages/opencode-pi): an `opencode-cli` provider that runs the
    // local OpenCode CLI, so OpenCode's free models (Big Pickle, DeepSeek, GLM, Nemotron, …) work without an
    // OpenCode login or API key. Models are discovered from `opencode models`; streaming goes through
    // `opencode serve` on 127.0.0.1. Pi tools (research, MCP) are passed through its tool-call protocol.
    id: "opencode-pi",
    entry: "opencode-pi/src/index.ts",
    setup(home) {
      // The app gives OpenCode its own data folder (its session database), so a database left by another
      // OpenCode install cannot break it ("Database is not empty and has no session table"). The user's
      // OpenCode login (auth.json) is linked in, so a signed-in CLI keeps its models. Only the opencode
      // process the app runs sees this: a wrapper script sets XDG_DATA_HOME for it.
      const real = process.env.OPENCODE_PI_BIN?.trim() || findOnPath("opencode");
      if (!real) return; // opencode-pi reports the missing CLI itself
      if (process.platform === "win32") return; // the wrapper below is a shell script: Windows uses the CLI's own data folder
      const data = join(home, "opencode", "data");
      mkdirSync(join(data, "opencode"), { recursive: true });
      const userAuth = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode", "auth.json");
      const linked = join(data, "opencode", "auth.json");
      if (existsSync(userAuth) && !existsSync(linked)) symlinkSync(userAuth, linked);
      const wrapper = join(home, "opencode", "opencode");
      writeFileSync(wrapper, `#!/bin/sh\nXDG_DATA_HOME=${JSON.stringify(data)} exec ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
      process.env.OPENCODE_PI_BIN = wrapper;
    },
  },
  // From the review of the top pi packages (issue #48). All pinned in package.json; see Settings → Packages
  // for defaults. Tracing packages send data to a third-party service and are off unless turned on.
  { id: "pi-web-access", entry: "pi-web-access/dist/index.js", conflicts: ["pi-web-search"] },
  { id: "@getpipher/vision", entry: ["@getpipher/vision/extensions/vision.ts", "@getpipher/vision/extensions/paste.ts"] },
  { id: "pi-memory", entry: "pi-memory/index.ts" },
  { id: "pi-sleep-agent", entry: "pi-sleep-agent/extension/index.ts" },
  { id: "@quintinshaw/pi-dynamic-workflows", entry: "@quintinshaw/pi-dynamic-workflows/extensions/workflow.ts" },
  { id: "pi-web-search", entry: "pi-web-search/src/index.ts", conflicts: ["pi-web-access"] }, // both register web_search
  { id: "pi-mcp-adapter", entry: "pi-mcp-adapter/index.ts" },
  {
    id: "@langchain/langsmith-pi-extension",
    entry: "@langchain/langsmith-pi-extension/dist/index.js",
    // The extension starts only on TRACE_TO_LANGSMITH; the app's LangSmith switch sets LANGSMITH_TRACING, which
    // is what the SDK (and the analysis runs) read. Without this the chat is never traced.
    setup() {
      if (/^(1|true|yes|on)$/i.test(process.env.LANGSMITH_TRACING?.trim() ?? "")) process.env.TRACE_TO_LANGSMITH ||= "true";
    },
  },
  { id: "@braintrust/pi-extension", entry: "@braintrust/pi-extension/dist/index.mjs" },
  {
    // Runs the app's claude-code provider (claude-code/provider.ts): always on, not a user switch.
    id: "pi-claude-bridge",
    entry: "pi-claude-bridge/src/index.ts",
    setup(home) {
      // The package reads its settings from pi's agent folder, which is the service's (PI_CODING_AGENT_DIR).
      // The app's system prompt is the whole prompt, and Claude Code loads no MCP servers of its own.
      const claude = process.env.PMR_CLAUDE_PATH?.trim() || findOnPath("claude");
      writeFileSync(join(home, "claude-bridge.json"), JSON.stringify({
        provider: { systemPromptPreset: false, strictMcpConfig: true, ...(claude ? { pathToClaudeCodeExecutable: claude } : {}) },
      }, null, 1));
    },
  },
];

/** A package id as a registry-safe extension id (pi-subagents allows [A-Za-z0-9._-]). */
export const safeId = (id: string) => id.replace(/^@/, "").replace(/[^A-Za-z0-9._-]/g, "-");

function findOnPath(bin: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, bin);
    if (dir && existsSync(p)) return p;
  }
  return undefined;
}

let active: { id: string; path: string }[] = [];
/** Enabled packages that were not loaded (conflicts), for Health. */
export const skipped: string[] = [];
/** The enabled packages of this service run (set once at start): loaded into chats and pipeline agents. */
export const activePackages = () => active;
export function setActivePackages(list: { id: string; path: string }[]): void {
  active = list;
}

/** Extension paths of the enabled packages (PMR_PI_PACKAGES: comma-separated ids), after their setup. */
export function enabledPackagePaths(enabled: string[], home: string, nodeModules: string[]): { id: string; path: string }[] {
  const out: { id: string; path: string }[] = [];
  const loaded = new Set<string>();
  for (const pkg of PACKAGES) {
    if (!enabled.includes(pkg.id)) continue;
    const clash = (pkg.conflicts ?? []).find((c) => loaded.has(c));
    if (clash) {
      log(`package ${pkg.id} is enabled but conflicts with ${clash} (same tools); not loaded`);
      skipped.push(`${pkg.id} not loaded: it conflicts with ${clash}`);
      continue;
    }
    const entries = Array.isArray(pkg.entry) ? pkg.entry : [pkg.entry];
    const paths = entries.map((e) => nodeModules.map((d) => resolve(d, e)).find((p) => existsSync(p)));
    if (paths.some((p) => !p)) {
      log(`package ${pkg.id} is enabled but not installed`);
      continue;
    }
    try {
      pkg.setup?.(home);
      paths.forEach((path, i) => out.push({ id: entries.length > 1 ? `${pkg.id}#${i + 1}` : pkg.id, path: path! }));
      loaded.add(pkg.id);
    } catch (e) {
      log(`package ${pkg.id} setup failed: ${String((e as Error)?.message ?? e)}`);
    }
  }
  return out;
}
