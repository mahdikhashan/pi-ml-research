// The Claude Code provider for pi-ai: models are Claude Code's aliases; the stream function runs the
// CLI (see session.ts). The CLI uses the user's own Claude Code login and billing; costs reported here
// come from the CLI's result, not from a price table.
import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type TranscriptContext } from "@earendil-works/pi-ai";

import { claudeSession } from "./session.ts";

export const CLAUDE_CODE_PROVIDER = "claude-code";
export const CLAUDE_CODE_API = "claude-code-cli";

const base = {
  api: CLAUDE_CODE_API,
  provider: CLAUDE_CODE_PROVIDER,
  baseUrl: "",
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: true,
  thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  contextWindow: 200_000,
  maxTokens: 64_000,
} satisfies Omit<Model<Api>, "id" | "name">;

export const CLAUDE_CODE_MODELS: Model<Api>[] = [
  { ...base, id: "sonnet", name: "Claude Sonnet (Claude Code)" },
  { ...base, id: "opus", name: "Claude Opus (Claude Code)" },
  { ...base, id: "haiku", name: "Claude Haiku (Claude Code)" },
];

function streamSimple(model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) {
  return claudeSession(options?.sessionId ?? "default").stream(model, context, options);
}

export function claudeCodeProvider(): Provider {
  return createProvider({
    id: CLAUDE_CODE_PROVIDER,
    name: "Claude Code",
    auth: { apiKey: { name: "Claude Code CLI login", resolve: async () => ({ auth: {}, source: "claude CLI" }) } },
    models: CLAUDE_CODE_MODELS,
    api: { stream: streamSimple, streamSimple },
  });
}
