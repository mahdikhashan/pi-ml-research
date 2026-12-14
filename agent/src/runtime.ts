// Shared model access for the pi service: one credential store for the chat (pi-ai Models) and the
// pipelines (the pi-coding-agent host that runs pi-subagents), provider listing, and subscription sign-in.
//
// Credentials live in memory only. The app keeps them in the Keychain and sends them with SetCredentials;
// sign-ins made here (and token refreshes by pi) are read back with GetSignIns so the app can store them.
import { randomUUID } from "node:crypto";

import {
  getSupportedThinkingLevels,
  InMemoryCredentialStore,
  type AuthOperationOptions,
  type AuthPrompt,
  type Credential,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";

import { BRIDGE_PROVIDER, CLAUDE_CODE_PROVIDER, claudeCodeProvider } from "./claude-code/provider.ts";
import { Stats, type Candidate } from "./router.ts";

export const log = (msg: string) => process.stderr.write(`[pi] ${msg}\n`);

/**
 * Providers whose subscription sign-in the app offers. Only sign-ins the provider allows in third-party
 * apps belong here. Claude subscriptions are used through the official CLI (the claude-code provider),
 * never through an OAuth token in this app.
 */
export const SIGN_IN_PROVIDERS = new Set(["kimi-coding"]);

/** In-memory store that counts sign-in changes, so the app can tell when to store them again. */
class TrackingStore extends InMemoryCredentialStore {
  version = 0;
  override async modify(providerId: string, fn: (c: Credential | undefined) => Promise<Credential | undefined>, options?: AuthOperationOptions) {
    const before = await super.read(providerId);
    const after = await super.modify(providerId, fn, options);
    if ((before?.type === "oauth" || after?.type === "oauth") && JSON.stringify(before) !== JSON.stringify(after)) this.version++;
    return after;
  }
  override async delete(providerId: string, options?: AuthOperationOptions) {
    const before = await super.read(providerId);
    await super.delete(providerId, options);
    if (before?.type === "oauth") this.version++;
  }
}

export const credentials = new TrackingStore();

/** Called after any credential change (keys, sign-in, sign-out), e.g. to refresh the subagent host's models. */
const credentialListeners: (() => void | Promise<void>)[] = [];
export function onCredentialsChanged(fn: () => void | Promise<void>): void {
  credentialListeners.push(fn);
}
async function credentialsChanged(): Promise<void> {
  for (const fn of credentialListeners) {
    try {
      await fn();
    } catch (e) {
      log(`credential listener failed: ${String((e as Error)?.message ?? e)}`);
    }
  }
}
export const models = builtinModels({ credentials });
models.setProvider(claudeCodeProvider());

const apiKeys = new Map<string, string>();
export const apiKeyFor = (provider: string) => apiKeys.get(provider);

/** Replace the app's API keys and sign-ins. Sign-ins are only replaced when the app sends them. */
export async function setCredentials(keys: Record<string, string>, signIns: Record<string, string>): Promise<void> {
  for (const id of [...apiKeys.keys()]) {
    if (!keys[id]) {
      apiKeys.delete(id);
      const c = await credentials.read(id);
      if (c?.type === "api_key") await credentials.delete(id);
    }
  }
  for (const [id, key] of Object.entries(keys)) {
    if (!key || apiKeys.get(id) === key) continue;
    apiKeys.set(id, key);
    const c = await credentials.read(id);
    if (c?.type !== "oauth") await credentials.modify(id, async () => ({ type: "api_key", key }));
  }
  for (const [id, json] of Object.entries(signIns)) {
    if (!SIGN_IN_PROVIDERS.has(id) || !json) continue;
    try {
      const cred = JSON.parse(json) as Credential;
      if (cred?.type !== "oauth") continue;
      const cur = await credentials.read(id);
      // A newer refresh made here wins over an older copy the app sent back.
      if (cur?.type === "oauth" && Number(cur.expires ?? 0) > Number(cred.expires ?? 0)) continue;
      await credentials.modify(id, async () => cred);
    } catch {
      log(`ignored an unreadable sign-in for ${id}`);
    }
  }
  await credentialsChanged();
}

export async function getSignIns(): Promise<{ sign_ins: Record<string, string>; version: number }> {
  const out: Record<string, string> = {};
  for (const id of SIGN_IN_PROVIDERS) {
    const c = await credentials.read(id);
    if (c?.type === "oauth") out[id] = JSON.stringify(c);
  }
  return { sign_ins: out, version: credentials.version };
}

/**
 * Providers whose $0 models are covered by a paid plan (token or coding plans, subscriptions): never "free".
 * A model is free when its input and output price are both zero and its provider is not listed here.
 */
const PLAN_BILLED = [/token-plan/, /coding/, /^openai-codex$/, /^github-copilot$/, /^zai$/, /^claude-code$/];
const isPlanBilled = (provider: string) => PLAN_BILLED.some((re) => re.test(provider));
export const isFreeModel = (provider: string, m: any) => !isPlanBilled(provider) && m?.cost?.input === 0 && m?.cost?.output === 0;

/** pi models as the Auto router sees them, without the providers switched off in Settings. */
export function routerCandidates(list: readonly any[], excluded: string[] = []): Candidate[] {
  return list.filter((m) => m.provider !== BRIDGE_PROVIDER && !excluded.includes(m.provider)).map((m) => ({
    provider: m.provider, id: m.id, name: m.name ?? m.id, cost: { input: m.cost?.input ?? 0, output: m.cost?.output ?? 0 },
    input: m.input ?? ["text"], contextWindow: m.contextWindow ?? 0, reasoning: !!m.reasoning, planBilled: isPlanBilled(m.provider),
  }));
}
/** One memory of durations and failures for the chat and the pipelines. */
export const routerStats = new Stats();

/** Display names of providers that packages register (they have no pi-ai provider record). */
const PACKAGE_PROVIDER_NAMES: Record<string, string> = { "opencode-cli": "OpenCode (CLI)" };

/** Providers registered by pi packages, as ListProviders entries; configured = their models are usable. */
export function packageProviderInfos(list: { id: string; models: any[] }[], available: (p: string, id: string) => boolean) {
  return list.map(({ id, models: ms }) => ({
    id,
    name: PACKAGE_PROVIDER_NAMES[id] ?? id,
    api_key: false,
    configured: ms.some((m) => available(id, m.id)),
    auth_source: "package",
    models: ms.map((m) => ({ id: m.id, name: m.name ?? m.id, reasoning: !!m.reasoning, thinking_levels: getSupportedThinkingLevels(m), free: isFreeModel(id, m) })),
    free_models: ms.filter((m) => isFreeModel(id, m)).length,
    sign_in: false,
    sign_in_label: "",
    signed_in: false,
  }));
}

export async function listProviders() {
  const out = [];
  for (const p of models.getProviders()) {
    const signIn = SIGN_IN_PROVIDERS.has(p.id) && !!p.auth.oauth;
    if (!p.auth.apiKey && p.id !== CLAUDE_CODE_PROVIDER && !signIn) continue;
    let check: { source?: string; type?: string } | undefined;
    try {
      check = await models.checkAuth(p.id);
    } catch {
      check = undefined;
    }
    const stored = await credentials.read(p.id);
    out.push({
      id: p.id,
      name: p.name,
      api_key: !!p.auth.apiKey && p.id !== CLAUDE_CODE_PROVIDER,
      configured: !!check,
      auth_source: stored?.type === "oauth" ? "sign-in" : apiKeys.has(p.id) ? "app" : (check?.source ?? ""),
      models: models.getModels(p.id).map((m) => ({ id: m.id, name: m.name, reasoning: !!m.reasoning, thinking_levels: getSupportedThinkingLevels(m), free: isFreeModel(p.id, m) })),
      free_models: models.getModels(p.id).filter((m) => isFreeModel(p.id, m)).length,
      sign_in: signIn,
      sign_in_label: signIn ? (p.auth.oauth as any)?.loginLabel ?? `Sign in to ${p.name}` : "",
      signed_in: stored?.type === "oauth",
    });
  }
  return out;
}

// ---- sign-in ---------------------------------------------------------------------------------------

export interface LoginEvent {
  kind: string;
  login_id?: string;
  message?: string;
  url?: string;
  user_code?: string;
  prompt_id?: string;
  secret?: boolean;
}

interface Login {
  id: string;
  abort: AbortController;
  answers: Map<string, (value: string) => void>;
}

const logins = new Map<string, Login>();

/** Run pi's own sign-in for `provider`; events go to `emit` until done or error. */
export async function beginLogin(provider: string, emit: (e: LoginEvent) => void, signal: AbortSignal): Promise<void> {
  if (!SIGN_IN_PROVIDERS.has(provider)) throw new Error(`Sign-in is not offered for ${provider}.`);
  const login: Login = { id: randomUUID(), abort: new AbortController(), answers: new Map() };
  signal.addEventListener("abort", () => login.abort.abort());
  logins.set(login.id, login);
  emit({ kind: "started", login_id: login.id });
  try {
    await models.login(provider, "oauth", {
      signal: login.abort.signal,
      notify(e) {
        if (e.type === "auth_url") emit({ kind: "auth_url", url: e.url, message: e.instructions ?? "" });
        else if (e.type === "device_code") emit({ kind: "device_code", user_code: e.userCode, url: e.verificationUri });
        else emit({ kind: e.type, message: e.message });
      },
      prompt(p: AuthPrompt) {
        const prompt_id = randomUUID();
        const message = p.type === "select" ? `${p.message} (${p.options.map((o) => o.id).join(", ")})` : p.message;
        emit({ kind: "prompt", prompt_id, message, secret: p.type === "secret" });
        return new Promise<string>((resolve, reject) => {
          login.answers.set(prompt_id, resolve);
          login.abort.signal.addEventListener("abort", () => reject(new Error("Sign-in cancelled.")));
        });
      },
    });
    await credentialsChanged();
    emit({ kind: "done" });
  } finally {
    logins.delete(login.id);
  }
}

export function answerLogin(loginId: string, promptId: string, value: string): void {
  const answer = logins.get(loginId)?.answers.get(promptId);
  if (!answer) throw new Error("No such sign-in prompt.");
  answer(value);
}

export async function logout(provider: string): Promise<void> {
  if (!SIGN_IN_PROVIDERS.has(provider)) throw new Error(`Sign-in is not offered for ${provider}.`);
  await models.logout(provider);
  await credentialsChanged();
}
