// Self-updater state mirrored from the main process. In a plain browser (no window.pmr) it stays null.
import { create } from 'zustand'
import type { UpdateState } from './api'

interface Updates {
  state: UpdateState | null
  /** Version whose "ready" toast the user closed. */
  dismissed: string | null
}

export const useUpdates = create<Updates>(() => ({ state: null, dismissed: null }))

export const updatesBridge = () => window.pmr?.updates

let started = false
export function initUpdates(): void {
  const b = updatesBridge()
  if (started || !b) return
  started = true
  b.onState((state) => useUpdates.setState({ state }))
  b.getState().then((state) => useUpdates.setState({ state }))
}

export function updateStatusText(u: UpdateState): string {
  switch (u.status) {
    case 'disabled':
      return 'Updates are available in the installed app only.'
    case 'checking':
      return 'Checking for updates…'
    case 'available':
      return `Version ${u.latest} is available. Preparing the download…`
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

export const restartToUpdate = () => updatesBridge()?.restart()
export const openExternal = (url: string) => (window.pmr ? window.pmr.openExternal(url) : window.open(url, '_blank'))
