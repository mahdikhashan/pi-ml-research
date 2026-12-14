// The "claude-code" provider: Claude Code's models by their aliases, run by the pi-claude-bridge package
// (https://pi.dev/packages/pi-claude-bridge), which drives Claude Code through the Claude Agent SDK with the
// user's own Claude Code login and billing. The package registers its own "claude-bridge" provider with full
// model ids; this one keeps the app's names (claude-code/sonnet, …), so settings and records do not change,
// and hands each call to the newest model of that family.
import {
  createAssistantMessageEventStream,
  createProvider,
  type Api,
  type Model,
  type Provider,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";

export const CLAUDE_CODE_PROVIDER = "claude-code";
export const CLAUDE_CODE_API = "claude-code-cli";
/** The package's own provider id: an implementation detail, never offered to the researcher. */
export const BRIDGE_PROVIDER = "claude-bridge";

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

function failed(model: Model<Api>, message: string) {
  const out = createAssistantMessageEventStream();
  const error: any = {
    role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, stopReason: "error", errorMessage: message,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    timestamp: Date.now(),
  };
  queueMicrotask(() => out.push({ type: "error", reason: "error", error }));
  return out;
}

/** `bridge` finds the package's provider in the runtime the call is made in (loaded with its extension). */
export function claudeCodeProvider(bridge: () => Provider | undefined = () => undefined): Provider {
  const stream = (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => {
    const provider = bridge();
    // the package lists a family's newest model first
    const target = provider?.getModels().find((m) => m.id.startsWith(`claude-${model.id}-`));
    if (!provider || !target) return failed(model, "Claude Code could not start: pi-claude-bridge is not loaded (see agent.log).");
    return provider.streamSimple(target, context, options);
  };
  return createProvider({
    id: CLAUDE_CODE_PROVIDER,
    name: "Claude Code",
    auth: { apiKey: { name: "Claude Code CLI login", resolve: async () => ({ auth: {}, source: "claude CLI" }) } },
    models: CLAUDE_CODE_MODELS,
    api: { stream, streamSimple: stream },
  });
}
