import { contextBridge, ipcRenderer, webUtils } from 'electron'

contextBridge.exposeInMainWorld('pmr', {
  apiBase: (): Promise<{ apiBase: string; error: string }> => ipcRenderer.invoke('api-base'),
  pickPdfs: (): Promise<string[]> => ipcRenderer.invoke('pick-pdfs'),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  pathForFile: (f: File): string => webUtils.getPathForFile(f)
})
