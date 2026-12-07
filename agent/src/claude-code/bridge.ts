// Tool bridge: a loopback MCP server (Streamable HTTP, bearer token) that shows the pi agent's tools
// to the Claude Code CLI. A call from the CLI is *held*: the bridge hands it to the session, which
// gives it to pi as a tool call; pi runs the tool; the session answers the held request with pi's result.
// Claude Code never executes research tools itself — pi does.
import { randomBytes, randomUUID } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import type { ImageContent, TextContent, Tool, ToolResultMessage } from "@earendil-works/pi-ai";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export const BRIDGE_NAME = "pmr";
export const BRIDGE_PREFIX = `mcp__${BRIDGE_NAME}__`;

export function stripBridgePrefix(name: string): string {
  return name.startsWith(BRIDGE_PREFIX) ? name.slice(BRIDGE_PREFIX.length) : name;
}

export interface HeldCall {
  /** The CLI's tool_use id when it sends one (`_meta["claudecode/toolUseId"]`), else a fresh id. */
  id: string;
  fromCli: boolean;
  name: string;
  args: Record<string, unknown>;
  respond(result: CallToolResult): void;
}

export function toCallToolResult(result: ToolResultMessage): CallToolResult {
  return {
    content: result.content.map((b: TextContent | ImageContent) =>
      b.type === "text" ? { type: "text" as const, text: b.text } : { type: "image" as const, data: b.data, mimeType: b.mimeType },
    ),
    isError: result.isError,
  };
}

export class ToolBridge {
  tools: Tool[] = [];
  onCall: (call: HeldCall) => void = () => {};
  private server?: http.Server;
  private token = randomBytes(32).toString("hex");
  private url = "";
  private open = new Set<HeldCall>();

  async start(): Promise<void> {
    if (this.server) return;
    this.server = http.createServer((req, res) => void this.handle(req, res));
    this.server.requestTimeout = 0; // held calls last as long as the tool runs in pi
    this.server.headersTimeout = 60_000;
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${port}/mcp`;
  }

  /** MCP config for `claude --mcp-config`. */
  mcpConfig(): object {
    return { mcpServers: { [BRIDGE_NAME]: { type: "http", url: this.url, headers: { Authorization: `Bearer ${this.token}` } } } };
  }

  /** Answer every held call with an error (abort, process restart, shutdown). */
  failAll(reason: string): void {
    for (const call of [...this.open]) call.respond({ content: [{ type: "text", text: reason }], isError: true });
  }

  async close(): Promise<void> {
    this.failAll("pi-ml-research tool bridge closed");
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = undefined;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.headers.authorization !== `Bearer ${this.token}` || !req.url?.startsWith("/mcp")) {
      res.writeHead(401).end();
      return;
    }
    let body: unknown;
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        res.writeHead(400).end();
        return;
      }
    }
    // Stateless mode: a fresh server + transport per HTTP request.
    const server = new Server({ name: BRIDGE_NAME, version: "0.1.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters as any })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const meta = (request.params._meta ?? {}) as Record<string, unknown>;
      const cliId = typeof meta["claudecode/toolUseId"] === "string" ? (meta["claudecode/toolUseId"] as string) : undefined;
      return await new Promise<CallToolResult>((resolve) => {
        const call: HeldCall = {
          id: cliId ?? `bridge_${randomUUID()}`,
          fromCli: !!cliId,
          name: request.params.name,
          args: (request.params.arguments ?? {}) as Record<string, unknown>,
          respond: (result) => {
            if (!this.open.delete(call)) return;
            resolve(result);
          },
        };
        this.open.add(call);
        res.on("close", () => {
          if (this.open.has(call) && !res.writableEnded) call.respond({ content: [{ type: "text", text: "cancelled" }], isError: true });
        });
        this.onCall(call);
      });
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }
}
