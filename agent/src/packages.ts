// pi packages the app ships and can turn on (Settings → Packages). Each one is a pi extension loaded into
// the subagent host and into every pipeline child. The list is fixed here: packages are pinned in
// package.json and shipped with the app, never installed or updated at runtime.
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { log } from "./runtime.ts";

export interface PiPackage {
  id: string;
  /** The pi extension entry, relative to node_modules. */
  entry: string;
  /** Prepare the environment before the extension loads (state folder, switches). */
  setup?: (home: string) => void;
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
];

function findOnPath(bin: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, bin);
    if (dir && existsSync(p)) return p;
  }
  return undefined;
}

let active: { id: string; path: string }[] = [];
/** The enabled packages of this service run (set once at start): loaded into chats and pipeline agents. */
export const activePackages = () => active;
export function setActivePackages(list: { id: string; path: string }[]): void {
  active = list;
}

/** Extension paths of the enabled packages (PMR_PI_PACKAGES: comma-separated ids), after their setup. */
export function enabledPackagePaths(enabled: string[], home: string, nodeModules: string[]): { id: string; path: string }[] {
  const out: { id: string; path: string }[] = [];
  for (const pkg of PACKAGES) {
    if (!enabled.includes(pkg.id)) continue;
    const path = nodeModules.map((d) => resolve(d, pkg.entry)).find((p) => existsSync(p));
    if (!path) {
      log(`package ${pkg.id} is enabled but not installed`);
      continue;
    }
    try {
      pkg.setup?.(home);
      out.push({ id: pkg.id, path });
    } catch (e) {
      log(`package ${pkg.id} setup failed: ${String((e as Error)?.message ?? e)}`);
    }
  }
  return out;
}
