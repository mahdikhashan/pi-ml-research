// Sentry for the Electron main process (issue #50): crash reports, native crashes, release health,
// install/update/launch events and, in troubleshooting mode, full logs, tracing and profiling.
// Imported first in index.ts so it initialises before anything else runs.
//
// Settings → General → Diagnostics writes telemetry.json in userData:
//   enabled       crash reports and usage events (default on); off = nothing is sent by any process
//   troubleshoot  full logs, traces, replay, profiling (default off)
// Changes apply at the next start. Two Sentry projects: pi-ml-research-electron (this process and the
// renderer) and pi-ml-research-backend (Python backend and pi service). The DSNs are baked in at build
// time (MAIN_VITE_SENTRY_DSN / MAIN_VITE_SENTRY_BACKEND_DSN, from the SENTRY_DSN / SENTRY_BACKEND_DSN
// secrets in CI); PMR_SENTRY_DSN / PMR_SENTRY_BACKEND_DSN override them in development. No DSN → off.
import * as Sentry from '@sentry/electron/main'
import { app, ipcMain, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface TelemetryConfig {
  enabled: boolean
  troubleshoot: boolean
  installId: string
  lastVersion?: string
}

const FILE = join(app.getPath('userData'), 'telemetry.json')
const DSN = process.env.PMR_SENTRY_DSN || import.meta.env.MAIN_VITE_SENTRY_DSN || ''
const BACKEND_DSN = process.env.PMR_SENTRY_BACKEND_DSN || import.meta.env.MAIN_VITE_SENTRY_BACKEND_DSN || DSN

function load(): { config: TelemetryConfig; fresh: boolean } {
  try {
    const c = JSON.parse(readFileSync(FILE, 'utf8'))
    if (typeof c.installId === 'string' && c.installId) {
      return { config: { enabled: c.enabled !== false, troubleshoot: c.troubleshoot === true, installId: c.installId, lastVersion: c.lastVersion }, fresh: false }
    }
  } catch {
    /* first run */
  }
  return { config: { enabled: true, troubleshoot: false, installId: randomUUID() }, fresh: true }
}

function save(c: TelemetryConfig): void {
  try {
    writeFileSync(FILE, JSON.stringify(c, null, 2))
  } catch {
    /* not fatal */
  }
}

const { config, fresh } = load()
/** What this run started with (the settings page may have changed the file since). */
export const telemetry = { ...config, active: Boolean(DSN) && config.enabled }
export const release = `pi-ml-research@${app.getVersion()}`
export const environment = app.isPackaged ? 'production' : 'development'

/** Our own structured events (task.*, app.*) are always kept; other logs only in troubleshooting mode. */
const isOwnLog = (msg: unknown) => typeof msg === 'string' && /^(app|task)\./.test(msg)

if (telemetry.active) {
  Sentry.init({
    dsn: DSN,
    release,
    environment,
    // Release health: one session per launch, crash-free users per release (the install id is the user).
    initialScope: { user: { id: config.installId }, tags: { troubleshoot: String(config.troubleshoot) } },
    // Tracing only in troubleshooting mode: every trace then (it is a deliberate, short session).
    tracesSampleRate: config.troubleshoot ? 1.0 : 0,
    enableRendererProfiling: config.troubleshoot,
    integrations: (defaults) => [
      ...defaults,
      ...(config.troubleshoot
        ? [Sentry.startupTracingIntegration(), Sentry.consoleLoggingIntegration({ levels: ['log', 'info', 'warn', 'error'] })]
        : [])
    ],
    beforeSendLog: (log) => (config.troubleshoot || isOwnLog(log.message) ? log : null),
    // Secrets never leave the machine: drop anything that looks like a key or token from extra data.
    beforeSend: (event) => scrub(event),
    beforeBreadcrumb: (b) => (config.troubleshoot || b.category !== 'console' ? b : null)
  })
}

const SECRET = /(sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|api[_-]?key["'=:\s]+[A-Za-z0-9._-]{16,})/gi
function scrub<T>(event: T): T {
  try {
    return JSON.parse(JSON.stringify(event).replace(SECRET, '[redacted]'))
  } catch {
    return event
  }
}

/** Install, update and launch events. Call once the app is ready. */
export function trackLaunch(): void {
  const version = app.getVersion()
  if (telemetry.active) {
    const attrs = { version, install_id: config.installId, platform: process.platform, arch: process.arch }
    if (fresh) {
      Sentry.logger.info('app.installed', attrs)
      Sentry.metrics.count('app.installed', 1, { attributes: attrs })
    } else if (config.lastVersion && config.lastVersion !== version) {
      Sentry.logger.info('app.updated', { ...attrs, from: config.lastVersion })
      Sentry.metrics.count('app.updated', 1, { attributes: { ...attrs, from: config.lastVersion } })
    }
    Sentry.logger.info('app.launch', attrs)
    Sentry.metrics.count('app.launch', 1, { attributes: attrs })
    // Feedback screenshots (Report a problem) capture the window itself.
    if (config.troubleshoot) session.defaultSession.setDisplayMediaRequestHandler((request, cb) => cb(request.frame ? { video: request.frame } : {}))
  }
  save({ ...config, lastVersion: version })
}

/** Environment for the backend (and, through it, the pi service). */
export function telemetryEnv(): Record<string, string> {
  if (!telemetry.active) return { PMR_TELEMETRY: 'off' }
  return {
    PMR_TELEMETRY: config.troubleshoot ? 'troubleshoot' : 'basic',
    PMR_SENTRY_DSN: BACKEND_DSN,
    PMR_SENTRY_RELEASE: release,
    PMR_SENTRY_ENVIRONMENT: environment,
    PMR_INSTALL_ID: config.installId
  }
}

export function registerTelemetryIpc(): void {
  ipcMain.handle('telemetry:get', () => {
    const now = load().config
    return { enabled: now.enabled, troubleshoot: now.troubleshoot, installId: now.installId, available: Boolean(DSN), running: { active: telemetry.active, troubleshoot: telemetry.active && telemetry.troubleshoot } }
  })
  ipcMain.handle('telemetry:set', (_e, patch: { enabled?: boolean; troubleshoot?: boolean }) => {
    const now = load().config
    if (typeof patch?.enabled === 'boolean') now.enabled = patch.enabled
    if (typeof patch?.troubleshoot === 'boolean') now.troubleshoot = patch.troubleshoot
    save(now)
    return { enabled: now.enabled, troubleshoot: now.troubleshoot }
  })
  ipcMain.handle('telemetry:relaunch', () => {
    app.relaunch()
    app.quit()
  })
}
