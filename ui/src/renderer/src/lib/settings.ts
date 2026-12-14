// Settings data for the Settings dialog: /api/settings, the chat providers (from the pi sidecar),
// Claude Code's status, and which providers have a key in the Keychain (main process).
import { create } from 'zustand'
import { api } from './api'

export interface McpServer { name: string; command: string; args: string[]; env: Record<string, string>; enabled: boolean; description?: string }
export type PipelineRole = 'extractor' | 'auditor' | 'namer' | 'synthesizer' | 'verifier' | 'strategist' | 'enricher'
export interface Settings {
  /** A role's model: `{provider, id}`, or a bare id meaning provider claude-code (the older form). */
  models: Record<PipelineRole, string | ModelRef> & { chat: string }
  /** Pipeline model calls running at once in the pi service. */
  pi_concurrency?: number
  /** pi packages shipped with the app: id -> on (missing = the package default). */
  pi_packages?: Record<string, boolean>
  chat_provider: string
  chat_reasoning: string
  providers: Record<string, boolean>
  prompts: Record<string, boolean>
  min_papers_per_question: number
  question_distance_threshold: number
  entity_link_auto: number
  entity_link_floor: number
  ingest_concurrency: number
  mcp_servers: McpServer[] | null
  /** Chat tools turned off: research tool names, or <server>_<tool> for MCP tools. */
  disabled_tools?: string[]
  /** May the agent start a switched-off MCP server without asking? Missing: no. */
  mcp_auto_on?: boolean
  neurips_mcp: boolean
  neurips_mcp_command: string[]
  /** Author of steps, comments and likes in the research trajectory. Missing on older backends. */
  user_name?: string
  extensions: Record<string, unknown>
}

/** `free`: zero input and output price on a provider that is not plan-billed (from pi's catalog). */
export interface ProviderModel { id: string; name: string; reasoning: boolean; thinking_levels: string[]; free?: boolean }
/** A model's label in pickers: its name, marked "(free)" when free. */
export const modelLabel = (m: ProviderModel) => {
  const name = m.name || m.id
  return m.free && !/\(free\)\s*$/i.test(name) ? `${name} (free)` : name
}
export interface ProviderInfo {
  id: string
  name: string
  /** Takes an API key (all but claude-code). */
  api_key: boolean
  /** pi can authenticate: a key from the app, an environment variable, or the Claude Code login. */
  configured: boolean
  /** "app" for a key from Settings, else pi's label such as ANTHROPIC_API_KEY. */
  auth_source?: string
  /** The app pushed a key for this provider. */
  key_set: boolean
  models: ProviderModel[]
  /** How many of its models are free. */
  free_models?: number
  /** Offers a subscription sign-in in the app (e.g. Kimi Code). */
  sign_in?: boolean
  sign_in_label?: string | null
  signed_in?: boolean
}

export interface ModelRef {
  provider: string
  id: string
}

/** A pipeline role's model as {provider, id}. */
export function roleRef(s: Settings, role: PipelineRole): ModelRef {
  const m = s.models[role]
  return typeof m === 'string' ? { provider: CLAUDE_CODE, id: m } : m
}
export interface ClaudeStatus {
  installed: boolean
  path?: string
  version?: string
  min_version: string
  meets_minimum?: boolean
  error?: string
  /** null: this CLI cannot report its login (installation and version only). */
  auth?: { logged_in: boolean; method?: string; email?: string; plan?: string } | null
}

export const CLAUDE_CODE = 'claude-code'
/** The model that is chosen per request by the pi service's router (provider and id are both "auto"). */
export const AUTO = 'auto'
export const AUTO_HINT = 'The cheapest model that is strong enough, chosen for each request'
export const CLAUDE_MODELS = ['sonnet', 'opus', 'haiku']

interface State {
  settings: Settings | null
  providers: ProviderInfo[] | null
  providersError: string | null
  claude: ClaudeStatus | null
  /** Providers with a key in the Keychain (desktop app only). */
  storedKeys: string[]
  loadSettings: () => Promise<void>
  /** Merges into the latest settings on the server (so edits elsewhere, e.g. prompt switches, survive). */
  saveSettings: (patch: Partial<Settings>) => Promise<void>
  loadProviders: () => Promise<void>
  loadClaude: (refresh?: boolean) => Promise<void>
  loadStoredKeys: () => Promise<void>
}

export const useSettings = create<State>((set) => ({
  settings: null,
  providers: null,
  providersError: null,
  claude: null,
  storedKeys: [],
  loadSettings: async () => set({ settings: await api.get<Settings>('/api/settings') }),
  saveSettings: async (patch) => {
    const latest = await api.get<Settings>('/api/settings')
    const next: Settings = { ...latest, ...patch, models: { ...latest.models, ...(patch.models ?? {}) } }
    set({ settings: next })
    set({ settings: await api.put<Settings>('/api/settings', next) })
  },
  loadProviders: async () => {
    try {
      const r = await api.get<{ providers: ProviderInfo[] }>('/api/agent/providers')
      set({ providers: r.providers, providersError: null })
    } catch (e) {
      set({ providersError: String((e as Error)?.message ?? e).replace(/^GET \S+: \d+ /, '') })
    }
  },
  loadClaude: async (refresh = false) => set({ claude: await api.get<ClaudeStatus>(`/api/agent/claude-code${refresh ? '?refresh=true' : ''}`) }),
  loadStoredKeys: async () => {
    const b = window.pmr?.secrets
    if (b) set({ storedKeys: await b.list() })
  }
}))

/** The author name used for trajectory steps and annotations (Settings → General). */
export const userName = () => useSettings.getState().settings?.user_name || 'you'

export const providerEnabled = (s: Settings | null, id: string) => (s?.providers?.[id] ?? true) !== false

/** Providers the chat may use: switched on and able to authenticate. */
export function chatProviders(s: Settings | null, providers: ProviderInfo[] | null): ProviderInfo[] {
  return (providers ?? []).filter((p) => p.configured && providerEnabled(s, p.id))
}
