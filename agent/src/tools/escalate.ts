// With the Auto model, the model answering can hand the rest of its reply to a stronger one, when it finds the
// request beyond it. chat.ts does the switch.
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { obj, str } from "@earendil-works/pi-schema";

export function escalateTool(switchUp: (reason: string) => Promise<string>): AgentTool {
  return {
    name: "use_stronger_model",
    label: "asked for a stronger model",
    description: "Hand the rest of this reply to a stronger model, with everything said and read so far. Use it early, when the request needs more than you can do well: a proof or derivation you are unsure of, a subtle comparison, code you cannot get right, or repeated tool errors. Not for work you can do.",
    parameters: obj({ reason: str() }) as any,
    executionMode: "sequential",
    async execute(_id, params: any): Promise<AgentToolResult<any>> {
      return { content: [{ type: "text", text: await switchUp(String(params.reason ?? "")) }], details: { tool: "use_stronger_model" } };
    },
  };
}
