// MCP servers the researcher has switched off are not loaded, so their tools do not crowd every request. The agent
// sees their names and descriptions and suggests one when a request needs it. Nothing is started, so nothing is
// downloaded, until the researcher agrees (or has allowed the agent to do it itself). A server started this way is
// used through `mcp_call` and turned off again when the reply ends (chat.ts). Only servers already in the app's
// list can be named; the agent cannot add or install others.
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { toLlmContent } from "@earendil-works/pi-mcp";
import { connect, prefix, type Connected, type McpServerSpec } from "./mcp.ts";

const CONNECT_TIMEOUT_MS = 180_000; // the first start may download the server

export class OnDemandMcp {
  private specs: McpServerSpec[] = [];
  private auto = false;
  private approved = new Set<string>();
  private disabled = new Set<string>();
  private open = new Map<string, Promise<Connected>>();

  constructor(private log: (m: string) => void) {}

  configure(specs: McpServerSpec[], auto: boolean, approved: Set<string>, disabled: Set<string>): void {
    this.specs = specs;
    this.auto = auto;
    this.approved = approved;
    this.disabled = disabled;
  }

  mayTurnOn(name: string): boolean {
    return this.auto || this.approved.has(name);
  }

  /** What the model is told instead of starting a server. The chat UI offers the button on this result. */
  notTurnedOn(name: string): string {
    const spec = this.spec(name); // only a server in the researcher's list can be suggested
    return `Not turned on: ${name} is switched off and needs the researcher's approval. In your reply, suggest it and say what it would add; they are asked below your reply whether to turn it on. Answer as far as you can with the tools you have; do not call it again in this reply. It offers: ${spec.description || "no description"}`;
  }

  private spec(name: string): McpServerSpec {
    const s = this.specs.find((x) => x.name === name);
    if (!s) throw new Error(`no switched-off MCP server named ${name}; choose from: ${this.specs.map((x) => x.name).join(", ")}`);
    return s;
  }

  async turnOn(name: string): Promise<Connected> {
    const spec = this.spec(name);
    if (!this.mayTurnOn(name)) throw new Error(this.notTurnedOn(name));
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
      description: `Ask for one of the researcher's switched-off MCP servers, when a request needs what it offers and your other tools do not. Say in one sentence which server and why. If the researcher has not approved it, nothing starts and they get a button to approve it; if they have, you get its tools for this reply. These are the only servers there are; never suggest installing others. Servers:\n${catalogue(specs)}`,
      parameters: object({ server }, ["server"]),
      executionMode: "sequential",
      async execute(_id, params: any) {
        const mcp = get();
        if (!mcp.mayTurnOn(String(params.server))) return text(mcp.notTurnedOn(String(params.server)));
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
        if (!mcp.mayTurnOn(String(params.server))) return text(mcp.notTurnedOn(String(params.server)));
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
