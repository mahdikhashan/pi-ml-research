// MCP servers the researcher has switched off are not loaded, so their tools do not crowd every request. The agent
// sees their names and descriptions, turns one on when a request needs it, calls its tools through `mcp_call`, and
// whatever it turned on is turned off again when the reply ends (chat.ts), whether or not it remembers to.
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { toLlmContent } from "@earendil-works/pi-mcp";
import { connect, prefix, type Connected, type McpServerSpec } from "./mcp.ts";

const CONNECT_TIMEOUT_MS = 180_000; // the first start may download the server

export class OnDemandMcp {
  private specs: McpServerSpec[] = [];
  private allowed = true;
  private disabled = new Set<string>();
  private open = new Map<string, Promise<Connected>>();

  constructor(private log: (m: string) => void) {}

  configure(specs: McpServerSpec[], allowed: boolean, disabled: Set<string>): void {
    this.specs = specs;
    this.allowed = allowed;
    this.disabled = disabled;
  }

  get mayTurnOn(): boolean {
    return this.allowed;
  }

  private spec(name: string): McpServerSpec {
    const s = this.specs.find((x) => x.name === name);
    if (!s) throw new Error(`no switched-off MCP server named ${name}; choose from: ${this.specs.map((x) => x.name).join(", ")}`);
    return s;
  }

  async turnOn(name: string): Promise<Connected> {
    const spec = this.spec(name);
    let c = this.open.get(name);
    if (!c) {
      const started = connect(spec, this.log);
      let timer: NodeJS.Timeout | undefined;
      c = Promise.race([
        started,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${name} did not start within ${CONNECT_TIMEOUT_MS / 1000} s`)), CONNECT_TIMEOUT_MS);
        }),
      ]).finally(() => clearTimeout(timer));
      this.open.set(name, c);
      c.catch(() => {
        this.open.delete(name);
        void started.then((x) => x.client.close()).catch(() => {}); // a late start is not left running
      });
    }
    return c;
  }

  async turnOff(name: string): Promise<boolean> {
    const c = this.open.get(name);
    if (!c) return false;
    this.open.delete(name);
    try {
      await (await c).client.close();
    } catch {
      /* already gone */
    }
    this.log(`mcp ${name}: turned off`);
    return true;
  }

  async turnOffAll(): Promise<void> {
    await Promise.all([...this.open.keys()].map((n) => this.turnOff(n))); // each entry leaves the map before its await
  }

  async call(server: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
    if (this.disabled.has(`${prefix(server)}_${tool}`)) throw new Error(`the researcher turned ${tool} of ${server} off`);
    const c = await this.turnOn(server);
    if (!c.list.some((t) => t.name === tool)) throw new Error(`${server} has no tool ${tool}; it has: ${c.list.map((t) => t.name).join(", ")}`);
    return c.client.callTool(tool, args, { signal });
  }
}

export function catalogue(specs: McpServerSpec[]): string {
  return specs.map((s) => `- ${s.name}: ${s.description || "no description"}`).join("\n");
}

const text = (value: unknown): AgentToolResult<any> => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], details: {} });
const object = (properties: Record<string, object>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false });

/** The three gateway tools. Their names and schemas do not change when a server is turned on, so every model
 *  provider (Claude Code included) can use a server in the same reply that turned it on. */
export function onDemandTools(specs: McpServerSpec[], get: () => OnDemandMcp): AgentTool[] {
  const server = { type: "string", description: "a server name from the list in mcp_turn_on" };
  return [
    {
      name: "mcp_turn_on",
      label: "turn on MCP server",
      description: `Turn on one of the researcher's switched-off MCP servers for this reply, and get its tools. Use it when a request needs what a server offers and your other tools do not. Say in one sentence which server you are using and why, then carry on without waiting. Servers:\n${catalogue(specs)}`,
      parameters: object({ server }, ["server"]),
      executionMode: "sequential",
      async execute(_id, params: any) {
        const mcp = get();
        if (!mcp.mayTurnOn) return text(`Not turned on: the researcher turns servers on themselves. Suggest ${params.server} in your reply, say what it would add, and carry on with the tools you have.`);
        const c = await mcp.turnOn(String(params.server));
        return text({ server: params.server, instructions: c.instructions, tools: c.list.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })) });
      },
    },
    {
      name: "mcp_call",
      label: "call MCP tool",
      description: "Call a tool of a server turned on with mcp_turn_on. `tool` is the name it listed; `arguments` must follow that tool's input_schema.",
      parameters: object({ server, tool: { type: "string" }, arguments: { type: "object" } }, ["server", "tool"]),
      async execute(_id, params: any, signal) {
        const mcp = get();
        if (!mcp.mayTurnOn) return text("Not turned on: the researcher turns servers on themselves.");
        const args = typeof params.arguments === "string" ? JSON.parse(params.arguments || "{}") : (params.arguments ?? {});
        const result = await mcp.call(String(params.server), String(params.tool), args, signal);
        return { content: toLlmContent(result) as any, details: { server: params.server, tool: params.tool }, isError: !!result.isError };
      },
    },
    {
      name: "mcp_turn_off",
      label: "turn off MCP server",
      description: "Turn off a server turned on with mcp_turn_on once you are done with it. (Any left on are turned off when your reply ends.)",
      parameters: object({ server }, ["server"]),
      executionMode: "sequential",
      async execute(_id, params: any) {
        return text((await get().turnOff(String(params.server))) ? `${params.server} is off` : `${params.server} was not on`);
      },
    },
  ];
}
