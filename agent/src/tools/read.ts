// The `read` tool the context-compression package tells the model to use: it saves long results and recalled
// context to files in the temporary folder. Only those files can be read; the chat has no other file access.
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { relative, sep } from "node:path";

const MAX_CHARS = 60_000;

/** The file's text, from line `offset`, if it is one the package saved. */
export function readSaved(path: string, offset = 1, limit = 2000, root = tmpdir()): string {
  const refused = new Error(`${path} cannot be read. \`read\` opens only the files context compression saved (acp-*); code files are read with read_code.`);
  let real: string;
  try {
    real = realpathSync(path); // links resolved, so none can lead elsewhere
  } catch {
    throw refused;
  }
  const inside = relative(realpathSync(root), real);
  if (!/^acp-(decompress-[^/\\]+\.txt$|delegate(-[^/\\]+)?[/\\])/.test(inside) || inside.split(sep).includes("..")) throw refused;
  const lines = readFileSync(real, "utf8").split("\n");
  const from = Math.max(1, offset);
  const text = lines.slice(from - 1, from - 1 + limit).join("\n");
  if (text.length > MAX_CHARS) return `${text.slice(0, MAX_CHARS)}\n… (cut: ask for fewer lines)`;
  const left = lines.length - (from - 1 + limit);
  return left > 0 ? `${text}\n… (${left} more lines; continue with offset ${from + limit})` : text;
}

export function readTool(): AgentTool {
  return {
    name: "read",
    label: "read",
    description: "Read a saved file that context compression (decompress, delegated runs) named, by its path. Only those files; for code files of the research use read_code.",
    parameters: obj({ path: str(), offset: opt(int({ minimum: 1 })), limit: opt(int({ minimum: 1 })) }) as any,
    executionMode: "parallel",
    async execute(_id, params: any): Promise<AgentToolResult<any>> {
      return { content: [{ type: "text", text: readSaved(String(params.path), params.offset, params.limit) }], details: { tool: "read" } };
    },
  };
}
