import { contextBridge, ipcRenderer, webUtils } from 'electron'

contextBridge.exposeInMainWorld('pmr', {
  // pages moved to their own window; an empty name means the main window
  popout: {
    focus: (name: string): Promise<void> => ipcRenderer.invoke('popout:focus', name),
    pin: (name: string, on: boolean): Promise<void> => ipcRenderer.invoke('popout:pin', name, on)
  },
  apiBase: (): Promise<{ apiBase: string; error: string }> => ipcRenderer.invoke('api-base'),
  pickPdfs: (): Promise<string[]> => ipcRenderer.invoke('pick-pdfs'),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  pathForFile: (f: File): string => webUtils.getPathForFile(f),
  setTheme: (theme: 'system' | 'light' | 'dark', background?: string) => ipcRenderer.invoke('theme:set', theme, background),
  openDataFolder: (): Promise<string> => ipcRenderer.invoke('open-data-folder'),
  // Provider API keys: the renderer can list providers with a key, set and delete; it never reads a key.
  secrets: {
    list: (): Promise<string[]> => ipcRenderer.invoke('secrets:list'),
    set: (provider: string, key: string): Promise<string[]> => ipcRenderer.invoke('secrets:set', provider, key),
    delete: (provider: string): Promise<string[]> => ipcRenderer.invoke('secrets:delete', provider),
    syncSignIns: (): Promise<void> => ipcRenderer.invoke('secrets:sync-sign-ins')
  },
  // Environment variables (Settings → Environment); secret-looking values are never returned.
  env: {
    list: (): Promise<{ name: string; value: string | null }[]> => ipcRenderer.invoke('env:list'),
    set: (name: string, value: string): Promise<{ name: string; value: string | null }[]> => ipcRenderer.invoke('env:set', name, value),
    delete: (name: string): Promise<{ name: string; value: string | null }[]> => ipcRenderer.invoke('env:delete', name)
  },
  // Diagnostics (Settings → General): Sentry crash reports, usage events and troubleshooting mode.
  telemetry: {
    get: () => ipcRenderer.invoke('telemetry:get'),
    set: (patch: { enabled?: boolean; troubleshoot?: boolean }) => ipcRenderer.invoke('telemetry:set', patch),
    relaunch: () => ipcRenderer.invoke('telemetry:relaunch')
  },
  updates: {
    getState: () => ipcRenderer.invoke('updates:get-state'),
    check: () => ipcRenderer.invoke('updates:check'),
    download: () => ipcRenderer.invoke('updates:download'),
    restart: () => ipcRenderer.invoke('updates:restart'),
    setAuto: (on: boolean) => ipcRenderer.invoke('updates:set-auto', on),
    setChannel: (channel: 'stable' | 'canary') => ipcRenderer.invoke('updates:set-channel', channel),
    whatsNew: () => ipcRenderer.invoke('updates:whats-new'),
    notes: () => ipcRenderer.invoke('updates:notes'),
    onState: (cb: (s: unknown) => void) => {
      const h = (_e: unknown, s: unknown) => cb(s)
      ipcRenderer.on('updates:state', h)
      return () => {
        ipcRenderer.removeListener('updates:state', h)
      }
    }
  }
})
