// HTTP + WebSocket client for the Python backend.
import type { ReleaseSummary, UpdateState, WhatsNew } from '../../../main/updater'

export type { ReleaseSummary, UpdateState, WhatsNew }

/** The self-updater in the main process (ui/src/main/updater.ts). */
export interface UpdatesBridge {
  getState: () => Promise<UpdateState>
  /** Starts a check; it downloads nothing. */
  check: () => Promise<UpdateState>
  /** Downloads the version a check found; progress arrives through onState. */
  download: () => Promise<UpdateState>
  /** Installs the ready update and relaunches; false if it cannot (the state then holds the error). */
  restart: () => Promise<boolean>
  setAuto: (on: boolean) => Promise<UpdateState>
  setChannel: (channel: 'stable' | 'canary') => Promise<UpdateState>
  /** Release notes of the running version, once, after an update; else null. */
  whatsNew: () => Promise<WhatsNew | null>
  /** Release notes of the announced or prepared update; null when there is none. */
  notes: () => Promise<WhatsNew | null>
  onState: (cb: (s: UpdateState) => void) => () => void
}

export interface Bridge {
  popout?: { focus: (name: string) => Promise<void>; pin: (name: string, on: boolean) => Promise<void> }
  apiBase: () => Promise<{ apiBase: string; error: string }>
  pickPdfs: () => Promise<string[]>
  openExternal: (url: string) => Promise<void>
  pathForFile: (f: File) => string
  updates?: UpdatesBridge
  /** Native title bar and window background follow the app's appearance. */
  setTheme?: (theme: 'system' | 'light' | 'dark', background?: string) => Promise<void>
  /** Opens the backend's data folder in Finder; resolves to an error message or ''. */
  openDataFolder?: () => Promise<string>
  /** Provider API keys, kept encrypted by the main process. Keys are write-only from here. */
  secrets?: SecretsBridge
  /** Environment variables kept by the desktop app. */
  env?: {
    list: () => Promise<{ name: string; value: string | null }[]>
    set: (name: string, value: string) => Promise<{ name: string; value: string | null }[]>
    delete: (name: string) => Promise<{ name: string; value: string | null }[]>
  }
  /** Diagnostics (Sentry): read and change the switches; changes apply at the next start. */
  telemetry?: TelemetryBridge
}

export interface TelemetryState {
  enabled: boolean
  troubleshoot: boolean
  installId: string
  /** False when the build has no Sentry DSN (local builds): nothing is ever sent. */
  available: boolean
  /** What this run started with. */
  running: { active: boolean; troubleshoot: boolean }
}

export interface TelemetryBridge {
  get: () => Promise<TelemetryState>
  set: (patch: { enabled?: boolean; troubleshoot?: boolean }) => Promise<{ enabled: boolean; troubleshoot: boolean }>
  /** Restart the app so the new switches take effect. */
  relaunch: () => Promise<void>
}

export interface SecretsBridge {
  /** Provider ids that have a stored key. */
  list: () => Promise<string[]>
  set: (provider: string, key: string) => Promise<string[]>
  delete: (provider: string) => Promise<string[]>
  /** Store the pi service's current sign-ins in the Keychain (after a sign-in or sign-out). */
  syncSignIns?: () => Promise<void>
}
declare global {
  interface Window {
    pmr?: Bridge
  }
}

let BASE = ''

export async function initApi(): Promise<{ base: string; error?: string }> {
  if (window.pmr) {
    // The window opens before the backend sidecar is up (boot screen): poll api-base until it answers
    // or reports a startup error.
    const deadline = Date.now() + 95_000
    for (;;) {
      const r = await window.pmr.apiBase()
      if (r.apiBase) {
        BASE = r.apiBase
        return { base: BASE }
      }
      if (r.error) return { base: '', error: r.error }
      if (Date.now() > deadline) return { base: '', error: 'backend did not start within 95 s' }
      await new Promise((res) => setTimeout(res, 400))
    }
  }
  // Plain browser (renderer dev / checks): ?api=http://127.0.0.1:8765
  const params = new URLSearchParams(location.search)
  BASE = params.get('api') || 'http://127.0.0.1:8765'
  // Renderer-only dev: ?mock=trajectory answers the trajectory endpoints from fixtures
  // (views/trajectory/mock.ts). Never in the app (window.pmr is set there).
  if (params.get('mock') === 'trajectory') {
    const m = await import('../views/trajectory/mock')
    mockRoute = m.mockRoute
  }
  return { base: BASE }
}

export const apiBase = () => BASE

/** Set only in renderer-only dev with ?mock=…; returns undefined for requests it does not handle. */
let mockRoute: ((method: string, path: string, body: unknown) => Promise<unknown> | undefined) | null = null

/** Plain request to the backend, bypassing any mock (the mock uses it to reach real endpoints). */
export async function rawReq<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${(await r.text()).slice(0, 300)}`)
  return r.json() as Promise<T>
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (mockRoute) {
    const m = mockRoute(method, path, body)
    if (m !== undefined) return m as Promise<T>
  }
  return rawReq<T>(method, path, body)
}

export const api = {
  get: <T>(p: string) => req<T>('GET', p),
  post: <T>(p: string, b?: unknown) => req<T>('POST', p, b ?? {}),
  put: <T>(p: string, b?: unknown) => req<T>('PUT', p, b ?? {}),
  patch: <T>(p: string, b?: unknown) => req<T>('PATCH', p, b ?? {}),
  del: <T>(p: string) => req<T>('DELETE', p),
  upload: async <T>(p: string, files: File[], field = 'files'): Promise<T> => {
    const fd = new FormData()
    for (const f of files) fd.append(field, f, f.name)
    const r = await fetch(`${BASE}${p}`, { method: 'POST', body: fd })
    if (!r.ok) throw new Error(`upload ${p}: ${r.status}`)
    return r.json() as Promise<T>
  }
}

export const enc = encodeURIComponent

export function connectWs(onEvent: (e: any) => void): () => void {
  let ws: WebSocket | null = null
  let closed = false
  let retry = 500
  const open = () => {
    ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws')
    ws.onopen = () => {
      retry = 500
    }
    ws.onmessage = (m) => onEvent(JSON.parse(m.data))
    ws.onclose = () => {
      if (!closed) setTimeout(open, (retry = Math.min(retry * 2, 8000)))
    }
  }
  open()
  return () => {
    closed = true
    ws?.close()
  }
}
