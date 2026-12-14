// Self-updater state mirrored from the main process. In a plain browser (no window.pmr) it stays null.
import { create } from 'zustand'
import type { ReleaseSummary, UpdateState } from './api'

const DISMISSED_KEY = 'pmr.updateBar.dismissed'

interface Updates {
  state: UpdateState | null
  /** Version whose update bar the user closed (remembered across launches; a newer version shows again). */
  dismissed: string | null
  /** Last version seen as "ready": the bar stays up while a later check runs for that same version. */
  lastReady: string | null
  /** Version whose download bar the user closed (this session only; the "ready" bar still shows). */
  hiddenDownload: string | null
}

const storedDismissed = (): string | null => {
  try {
    return localStorage.getItem(DISMISSED_KEY)
  } catch {
    return null
  }
}

export const useUpdates = create<Updates>(() => ({ state: null, dismissed: storedDismissed(), lastReady: null, hiddenDownload: null }))

export const updatesBridge = () => window.pmr?.updates

let started = false
export function initUpdates(): void {
  const b = updatesBridge()
  if (started || !b) return
  started = true
  const apply = (state: UpdateState) =>
    useUpdates.setState((s) => ({ state, lastReady: state.status === 'ready' && state.latest ? state.latest : s.lastReady }))
  b.onState(apply)
  b.getState().then(apply)
}

/** Hide the update bar for this version (it comes back for a newer one). */
export function dismissUpdate(version: string): void {
  try {
    localStorage.setItem(DISMISSED_KEY, version)
  } catch {
    /* storage unavailable: dismiss for this session only */
  }
  useUpdates.setState({ dismissed: version })
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** "a", "a and b", "a, b, and c". */
const joinParts = (p: string[]) => (p.length < 3 ? p.join(' and ') : `${p.slice(0, -1).join(', ')}, and ${p[p.length - 1]}`)

/** The update bar's sentence: "pi-ml-research v1.2.0 is out with 3 new features and 1 bug fix." */
export function updateSentence(version: string, summary?: ReleaseSummary | null): string {
  const v = `pi-ml-research v${version.replace(/^v/, '')}`
  const parts = summary
    ? [
        summary.features ? plural(summary.features, 'new feature', 'new features') : '',
        summary.fixes ? plural(summary.fixes, 'bug fix', 'bug fixes') : '',
        summary.other ? plural(summary.other, 'other change', 'other changes') : ''
      ].filter(Boolean)
    : []
  return parts.length ? `${v} is out with ${joinParts(parts)}.` : `${v} is available.`
}

export function updateStatusText(u: UpdateState): string {
  switch (u.status) {
    case 'disabled':
      return 'Updates are available in the installed app only.'
    case 'checking':
      return 'Checking for updates…'
    case 'available':
      return `Version ${u.latest} is available.`
    case 'downloading':
      return `Downloading ${u.latest}… ${u.progress ?? 0}%`
    case 'ready':
      return `Version ${u.latest} is ready. It will install when you quit the app.`
    case 'up-to-date':
      return 'pi-ml-research is up to date.'
    case 'error':
      return u.error || 'The update failed.'
    default:
      return u.lastCheck ? `Last checked ${new Date(u.lastCheck).toLocaleString()}.` : 'Not checked yet.'
  }
}

export const downloadUpdate = () => updatesBridge()?.download()
export const restartToUpdate = () => updatesBridge()?.restart()
export const openExternal = (url: string) => (window.pmr ? window.pmr.openExternal(url) : window.open(url, '_blank'))
