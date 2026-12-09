// Sentry in the renderer (issue #50). Events go through the main process, which holds the DSN,
// release and install id (src/main/telemetry.ts); nothing is set up outside the app or when the
// user turned diagnostics off. Troubleshooting mode adds tracing, session replay (typed text masked),
// profiling and console logs.
import * as Sentry from '@sentry/electron/renderer'

let ready = false

export async function initTelemetry(): Promise<void> {
  const bridge = window.pmr?.telemetry
  if (!bridge) return
  const t = await bridge.get().catch(() => null)
  if (!t?.running.active) return
  const deep = t.running.troubleshoot
  Sentry.init({
    integrations: [
      Sentry.feedbackIntegration({ autoInject: false, colorScheme: 'system', showBranding: false, enableScreenshot: deep }),
      ...(deep
        ? [
            Sentry.browserTracingIntegration(),
            Sentry.replayIntegration({ maskAllText: false, maskAllInputs: true, blockAllMedia: false }),
            Sentry.browserProfilingIntegration(),
            Sentry.consoleLoggingIntegration({ levels: ['log', 'info', 'warn', 'error'] })
          ]
        : [])
    ],
    enableLogs: true,
    tracesSampleRate: deep ? 1.0 : 0,
    tracePropagationTargets: deep ? [/^http:\/\/127\.0\.0\.1:/] : [],
    profileSessionSampleRate: deep ? 1.0 : 0,
    profileLifecycle: 'trace',
    replaysSessionSampleRate: deep ? 1.0 : 0,
    replaysOnErrorSampleRate: deep ? 1.0 : 0
  })
  ready = true
}

/** A structured event from the renderer (only names starting with app. or task. are kept outside troubleshooting). */
export function track(name: string, attrs: Record<string, string | number | boolean> = {}): void {
  if (ready) Sentry.logger.info(name, attrs)
}

/** Opens Sentry's "Report a problem" form; false when diagnostics are off. */
export async function reportProblem(): Promise<boolean> {
  const feedback = ready ? Sentry.getFeedback() : undefined
  if (!feedback) return false
  const form = await feedback.createForm({ formTitle: 'Report a problem', messagePlaceholder: 'What happened? What did you expect?' })
  form.appendToDom()
  form.open()
  return true
}
