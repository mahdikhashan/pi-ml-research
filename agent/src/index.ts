// The pi service: every model call in pi-ml-research goes through here, over gRPC (proto/pi/v1/pi.proto).
//
//   Chat       Prompt (server stream of chat events), Abort, CloseChat   → chat.ts (pi-agent-core Agent)
//   Pipelines  Complete                                                  → pipeline.ts (pi-subagents child)
//   Settings   ListProviders, RefreshModels, McpStatus
//   Auth       SetCredentials, GetSignIns, BeginLogin, AnswerLogin, Logout → runtime.ts
//
// Started by the backend (dev: `node agent/dist/agent.mjs`; packaged: Electron's binary in Node mode).
// Listens on 127.0.0.1 only, on a free port, and prints `PMR_PI_READY 127.0.0.1:<port>` on stdout.
// Every call must carry `authorization: Bearer $PMR_PI_TOKEN`. Logs go to stderr and never contain
// request bodies (they carry credentials and paper text).
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";

import { abort, abortAll, close, prompt, setChatHome, steer } from "./chat.ts";
import { complete, CompleteError, hostProblems, hostReady, hostSettled, isAvailable, packageProviders, startHost, stopHost } from "./pipeline.ts";
import { answerLogin, beginLogin, getSignIns, listProviders, log, logout, models, packageProviderInfos, setCredentials } from "./runtime.ts";
import { closeMcp, mcpTools, type McpServerSpec } from "./tools/mcp.ts";
import { activePackages, enabledPackagePaths, setActivePackages } from "./packages.ts";

const VERSION = "1";
const here = dirname(fileURLToPath(import.meta.url));

/** A file next to the bundle (packaged app) or in the repo (dev), unless an env var names it. */
function locate(envName: string, ...candidates: string[]): string {
  const fromEnv = process.env[envName];
  if (fromEnv) return fromEnv;
  for (const c of candidates) if (existsSync(c)) return c;
  return candidates[0];
}

const protoPath = locate("PMR_PI_PROTO", join(here, "proto", "pi", "v1", "pi.proto"), resolve(here, "..", "..", "proto", "pi", "v1", "pi.proto"));
const token = process.env.PMR_PI_TOKEN ?? "";
if (!token) {
  log("PMR_PI_TOKEN is not set; refusing to start");
  process.exit(2);
}

const pkg = grpc.loadPackageDefinition(protoLoader.loadSync(protoPath, { keepCase: true, longs: Number, enums: String, defaults: true, oneofs: true })) as any;

function authorized(call: grpc.ServerUnaryCall<any, any> | grpc.ServerWritableStream<any, any>): boolean {
  const got = String(call.metadata.get("authorization")[0] ?? "");
  const want = `Bearer ${token}`;
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

const deny = { code: grpc.status.UNAUTHENTICATED, details: "missing or wrong token" };

/** Wrap a unary handler: auth, errors as gRPC status, never log the request. */
function unary<Req, Res>(name: string, fn: (req: Req, call: grpc.ServerUnaryCall<Req, Res>) => Promise<Res>) {
  return (call: grpc.ServerUnaryCall<Req, Res>, cb: grpc.sendUnaryData<Res>) => {
    if (!authorized(call)) return cb(deny);
    fn(call.request, call).then(
      (res) => cb(null, res),
      (e: any) => {
        const status = e instanceof CompleteError
          ? e.status === "invalid_request" ? grpc.status.INVALID_ARGUMENT
            : e.status === "unavailable" ? grpc.status.UNAVAILABLE
            : e.status === "cancelled" ? grpc.status.CANCELLED
            : e.status === "timed_out" ? grpc.status.DEADLINE_EXCEEDED
            : grpc.status.INTERNAL
          : grpc.status.INTERNAL;
        log(`${name} failed: ${String(e?.message ?? e).slice(0, 300)}`);
        cb({ code: status, details: String(e?.message ?? e).slice(0, 2000) });
      },
    );
  };
}

const specs = (servers: any[]): McpServerSpec[] => (servers ?? []).map((s) => ({ name: s.name, command: s.command, args: s.args ?? [], env: s.env ?? {}, description: s.description ?? "" }));

function cancelSignal(call: grpc.ServerUnaryCall<any, any> | grpc.ServerWritableStream<any, any>): AbortSignal {
  const ac = new AbortController();
  call.on("cancelled", () => ac.abort());
  return ac.signal;
}

/** pi-ai's providers plus the ones pi packages register in the subagent host (e.g. opencode-cli). */
async function allProviders() {
  const base = await listProviders();
  await hostSettled();
  return [...base, ...packageProviderInfos(packageProviders(new Set(base.map((p) => p.id))), isAvailable)];
}

const service = {
  Complete: unary("Complete", async (req: any, call) => {
    const out = await complete({
      agent: req.agent, system_prompt: req.system_prompt, content: req.content, json_schema: req.json_schema,
      model: { provider: req.model?.provider, id: req.model?.id, reasoning: req.model?.reasoning, excluded_providers: req.model?.excluded_providers ?? [] },
      allowed_tools: req.allowed_tools ?? [], research: req.research, api: req.api, run_id: req.run_id, timeout_ms: Number(req.timeout_ms ?? 0),
    }, cancelSignal(call));
    return out;
  }),

  Prompt(call: grpc.ServerWritableStream<any, any>) {
    if (!authorized(call)) {
      call.destroy(Object.assign(new Error(deny.details), deny));
      return;
    }
    const r = call.request;
    const emit = (event: Record<string, unknown>) => {
      if (!call.writable) return;
      call.write({ kind: String(event.kind ?? ""), json: JSON.stringify(event) });
    };
    call.on("cancelled", () => abort(r.chat_id));
    void prompt({
      chat_id: r.chat_id, research: r.research, api: r.api, system_prompt: r.system_prompt,
      model: { provider: r.model?.provider, id: r.model?.id, reasoning: r.model?.reasoning, excluded_providers: r.model?.excluded_providers ?? [] },
      text: r.text, images: (r.images ?? []).map((i: any) => ({ mimeType: i.mime_type, data: Buffer.from(i.data).toString("base64") })),
      state_path: r.state_path, cwd: r.cwd, mcp_servers: specs(r.mcp_servers), claude_path: r.claude_path,
      disabled_tools: r.disabled_tools ?? [],
      on_demand_mcp_servers: specs(r.on_demand_mcp_servers), mcp_auto_on: !!r.mcp_auto_on, approved_mcp_servers: r.approved_mcp_servers ?? [],
    }, emit).finally(() => call.end());
  },

  Steer: unary("Steer", async (req: any) => ({ accepted: await steer(req.chat_id, req.text) })),
  Abort: unary("Abort", async (req: any) => (abort(req.chat_id), {})),
  CloseChat: unary("CloseChat", async (req: any) => (await close(req.chat_id), {})),

  ListProviders: unary("ListProviders", async () => ({ providers: await allProviders() })),
  RefreshModels: unary("RefreshModels", async () => {
    const r = await models.refresh({ allowNetwork: true, force: true });
    const errors: Record<string, string> = {};
    for (const [id, e] of r.errors) errors[id] = String((e as any)?.message ?? e);
    return { errors, providers: await allProviders() };
  }),
  McpStatus: unary("McpStatus", async (req: any) => {
    const { tools, status } = await mcpTools(specs(req.servers), log);
    const counts: Record<string, number> = {};
    const names: Record<string, { names: string[] }> = {};
    for (const t of tools) {
      const server = (t.label ?? "").split(":")[0];
      counts[server] = (counts[server] ?? 0) + 1;
      (names[server] ??= { names: [] }).names.push(t.name);
    }
    return { status, tools: counts, tool_names: names };
  }),

  SetCredentials: unary("SetCredentials", async (req: any) => (await setCredentials(req.api_keys ?? {}, req.sign_ins ?? {}), {})),
  GetSignIns: unary("GetSignIns", async () => getSignIns()),
  BeginLogin(call: grpc.ServerWritableStream<any, any>) {
    if (!authorized(call)) {
      call.destroy(Object.assign(new Error(deny.details), deny));
      return;
    }
    beginLogin(call.request.provider, (e) => call.writable && call.write(e), cancelSignal(call))
      .catch((e) => call.writable && call.write({ kind: "error", message: String(e?.message ?? e).slice(0, 1000) }))
      .finally(() => call.end());
  },
  AnswerLogin: unary("AnswerLogin", async (req: any) => (answerLogin(req.login_id, req.prompt_id, req.value), {})),
  Logout: unary("Logout", async (req: any) => (await logout(req.provider), {})),

  Health: unary("Health", async () => ({ ok: true, version: VERSION, subagents: hostReady(), problems: hostProblems() })),
};

const server = new grpc.Server({ "grpc.max_receive_message_length": 64 * 1024 * 1024, "grpc.max_send_message_length": 64 * 1024 * 1024 });
server.addService(pkg.pi.v1.Pi.service, service as any);

async function shutdown(): Promise<void> {
  abortAll();
  stopHost();
  await closeMcp();
  server.forceShutdown();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
process.stdin.on("end", () => void shutdown()); // the backend went away
process.stdin.resume();

server.bindAsync("127.0.0.1:0", grpc.ServerCredentials.createInsecure(), (err, port) => {
  if (err) {
    log(`could not listen: ${err.message}`);
    process.exit(1);
  }
  const home = process.env.PMR_PI_HOME ?? join(process.cwd(), ".pi-service");
  // pi's own config folder (settings, models.json, subagent agents) is the service's, never ~/.pi.
  process.env.PI_CODING_AGENT_DIR = home;
  setActivePackages(
    enabledPackagePaths(
      // pi-claude-bridge runs the claude-code provider, so it is always loaded; the rest are the user's choice
      [...(process.env.PMR_PI_PACKAGES ?? "").split(",").map((s) => s.trim()).filter(Boolean), "pi-claude-bridge"],
      home,
      [join(here, "node_modules"), resolve(here, "..", "node_modules")],
    ),
  );
  setChatHome(home);
  startHost({
    home,
    subagentsPath: locate("PMR_PI_SUBAGENTS", join(here, "node_modules", "pi-subagents", "bundle", "index.js"), resolve(here, "..", "node_modules", "pi-subagents", "bundle", "index.js")),
    childToolsPath: locate("PMR_PI_CHILD_TOOLS", join(here, "child-tools.mjs")),
    concurrency: Number(process.env.PMR_PI_CONCURRENCY ?? 4),
    packages: activePackages(),
  }).catch((e) => log(`subagent host did not start: ${String(e?.message ?? e)}`));
  process.stdout.write(`PMR_PI_READY 127.0.0.1:${port}\n`);
  log(`listening on 127.0.0.1:${port}`);
});
