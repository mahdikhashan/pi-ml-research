// Electron main process: spawns the Python backend sidecar, opens the window, small IPC surface.
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'

let backend: ChildProcess | null = null
let apiBase = ''
let backendError = ''

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => res(port))
    })
    s.on('error', rej)
  })
}

function backendCommand(port: number): { cmd: string; args: string[]; cwd?: string } {
  const override = process.env.MRH_BACKEND_CMD
  if (override) {
    const [cmd, ...args] = override.split(' ')
    return { cmd, args: [...args, 'serve', '--port', String(port)] }
  }
  if (app.isPackaged) {
    const bin = join(process.resourcesPath, 'backend', 'mrh-backend')
    return { cmd: bin, args: ['serve', '--port', String(port)] }
  }
  const py = resolve(__dirname, '../../../backend/python')
  const venvMrh = join(py, '.venv', 'bin', 'mrh')
  if (existsSync(venvMrh)) return { cmd: venvMrh, args: ['serve', '--port', String(port)], cwd: py }
  return { cmd: 'uv', args: ['run', '--project', py, 'mrh', 'serve', '--port', String(port)], cwd: py }
}

async function startBackend(): Promise<string> {
  if (process.env.MRH_API) return process.env.MRH_API
  const port = await freePort()
  const { cmd, args, cwd } = backendCommand(port)
  const PATH = [process.env.PATH, `${process.env.HOME}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':')
  return new Promise((res, rej) => {
    backend = spawn(cmd, args, { cwd, env: { ...process.env, PATH, PYTHONUNBUFFERED: '1' } })
    const timer = setTimeout(() => rej(new Error('backend did not start within 90 s')), 90_000)
    backend.stdout?.on('data', (b: Buffer) => {
      const s = b.toString()
      process.stdout.write(`[backend] ${s}`)
      const m = s.match(/MRH_READY (\S+)/)
      if (m) {
        clearTimeout(timer)
        res(m[1])
      }
    })
    backend.stderr?.on('data', (b: Buffer) => process.stderr.write(`[backend] ${b.toString()}`))
    backend.on('exit', (code) => {
      backendError = `backend exited with code ${code}`
      clearTimeout(timer)
      rej(new Error(backendError))
    })
  })
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 480,
    title: 'Research Harness',
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#f8f9fa',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

ipcMain.handle('api-base', () => ({ apiBase, error: backendError }))
ipcMain.handle('pick-pdfs', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF', extensions: ['pdf'] }] })
  return r.canceled ? [] : r.filePaths
})
ipcMain.handle('open-external', (_e, url: string) => shell.openExternal(url))

app.whenReady().then(async () => {
  try {
    apiBase = await startBackend()
  } catch (e) {
    backendError = String(e)
  }
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', () => {
  backend?.kill()
})
