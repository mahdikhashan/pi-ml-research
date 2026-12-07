import { contextBridge, ipcRenderer, webUtils } from 'electron'

contextBridge.exposeInMainWorld('pmr', {
  apiBase: (): Promise<{ apiBase: string; error: string }> => ipcRenderer.invoke('api-base'),
  pickPdfs: (): Promise<string[]> => ipcRenderer.invoke('pick-pdfs'),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  pathForFile: (f: File): string => webUtils.getPathForFile(f),
  updates: {
    getState: () => ipcRenderer.invoke('updates:get-state'),
    check: () => ipcRenderer.invoke('updates:check'),
    restart: () => ipcRenderer.invoke('updates:restart'),
    setAuto: (on: boolean) => ipcRenderer.invoke('updates:set-auto', on),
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
