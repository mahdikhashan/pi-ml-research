// External MCP servers (e.g. neurips-2026) as pi AgentTools, through pi-mcp's client.
// One client per server config, shared by all chats; tools are prefixed with the server's short name.
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { McpClient, StdioTransport, normalizeMcpInputSchema, toLlmContent } from "@earendil-works/pi-mcp";

export interface McpServerSpec {
  name: string; // e.g. "neurips-2026"
  command: string;
  args?: string[];
  env?: Record<string, string>;
  description?: string;
}

export interface Connected {
  client: McpClient;
  tools: AgentTool[];
  /** The server's own tool list (names without the server prefix), and its usage instructions. */
  list: { name: string; description?: string; inputSchema: unknown }[];
  instructions?: string;
}

const servers = new Map<string, Promise<Connected>>();

export function prefix(name: string): string {
  return name.replace(/[^a-zA-Z0-9]+/g, "_").replace(/_?\d+$/, "").toLowerCase(); // neurips-2026 → neurips
}

export async function connect(spec: McpServerSpec, log: (m: string) => void): Promise<Connected> {
  const client = new McpClient({ name: "pi-ml-research", version: "0.1.0" });
  const transport = new StdioTransport({ command: spec.command, args: spec.args ?? [], env: spec.env, inheritEnv: true, stderr: "pipe", onStderr: () => {} });
  await client.connect(transport);
  const list = await client.listTools();
  const p = prefix(spec.name);
  const tools: AgentTool[] = list.map((t) => ({
    name: `${p}_${t.name}`.slice(0, 64),
    label: `${spec.name}: ${t.title ?? t.name}`,
    description: `[${spec.name}] ${t.description ?? t.name}`,
    parameters: normalizeMcpInputSchema(t.inputSchema as any) as object,
    async execute(_id, params, signal) {
      const result = await client.callTool(t.name, (params ?? {}) as Record<string, unknown>, { signal });
      return { content: toLlmContent(result) as any, details: { server: spec.name, tool: t.name }, isError: !!result.isError };
    },
  }));
  log(`mcp ${spec.name}: ${tools.length} tools`);
  return { client, tools, list, instructions: client.instructions };
}

/** Tools of every reachable server, and each server's status. A failing server is reported, not fatal. */
export async function mcpTools(specs: McpServerSpec[], log: (m: string) => void): Promise<{ tools: AgentTool[]; status: Record<string, string> }> {
  const status: Record<string, string> = {};
  const tools: AgentTool[] = [];
  for (const spec of specs) {
    const key = JSON.stringify(spec);
    if (!servers.has(key)) servers.set(key, connect(spec, log));
    try {
      const c = await servers.get(key)!;
      tools.push(...c.tools);
      status[spec.name] = "connected";
    } catch (e) {
      servers.delete(key);
      status[spec.name] = "failed";
      log(`mcp ${spec.name} failed: ${String((e as Error)?.message ?? e)}`);
    }
  }
  return { tools, status };
}

export async function closeMcp(): Promise<void> {
  for (const p of servers.values()) {
    try {
      await (await p).client.close();
    } catch {
      /* already gone */
    }
  }
  servers.clear();
}
