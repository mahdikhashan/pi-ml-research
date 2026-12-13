// Electron main process: spawns the Python backend sidecar, opens the window, small IPC surface,
// and runs the self-updater (updater.ts).
// Sentry first, so it sees everything after it (telemetry.ts).
import { registerTelemetryIpc, telemetryEnv, trackLaunch } from './telemetry'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, net, safeStorage, shell } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve, delimiter } from 'node:path'
import { homedir } from 'node:os'
import { createSecrets, registerSecretsIpc } from './secrets'
import { createUpdater, registerUpdaterIpc, type UpdateState } from './updater'

let backend: ChildProcess | null = null
let apiBase = ''
let backendError = ''

// Provider API keys (Keychain-encrypted, see secrets.ts).
const secrets = createSecrets(app.getPath('userData'), safeStorage, (m) => process.stderr.write(`[main] ${m}\n`))

// Appearance (Settings → Appearance): the renderer's choice, mirrored here so the native title bar and
// the window background match from the first frame.
type ThemeSource = 'system' | 'light' | 'dark'
const THEME_FILE = join(app.getPath('userData'), 'theme.json')
let themeBackground = '' // the theme's background colour, once the renderer has said
function readTheme(): ThemeSource {
  try {
    const { theme: t, background } = JSON.parse(readFileSync(THEME_FILE, 'utf8'))
    if (isColor(background)) themeBackground = background
    if (t === 'light' || t === 'dark' || t === 'system') return t
  } catch {
    /* first run */
  }
  return 'system'
}
const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)
const windowBackground = () => themeBackground || (nativeTheme.shouldUseDarkColors ? '#11171c' : '#f6f4f3')
nativeTheme.themeSource = readTheme()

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
  const override = process.env.PMR_BACKEND_CMD
  if (override) {
    const [cmd, ...args] = override.split(' ')
    return { cmd, args: [...args, 'serve', '--port', String(port)] }
  }
  if (app.isPackaged) {
    const bin = join(process.resourcesPath, 'backend', `pi-ml-research-backend${process.platform === 'win32' ? '.exe' : ''}`)
    return { cmd: bin, args: ['serve', '--port', String(port)] }
  }
  const py = resolve(__dirname, '../../../backend/python')
  const venvBin = process.platform === 'win32' ? join(py, '.venv', 'Scripts', 'pi-ml-research.exe') : join(py, '.venv', 'bin', 'pi-ml-research')
  if (existsSync(venvBin)) return { cmd: venvBin, args: ['serve', '--port', String(port)], cwd: py }
  return { cmd: 'uv', args: ['run', '--project', py, 'pi-ml-research', 'serve', '--port', String(port)], cwd: py }
}

async function startBackend(): Promise<string> {
  const preset = process.env.PMR_API || process.env.MRH_API
  if (preset) return preset
  const port = await freePort()
  const { cmd, args, cwd } = backendCommand(port)
  const PATH = [process.env.PATH, `${homedir()}/.local/bin`, ...(process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin'])].filter(Boolean).join(delimiter)
  return new Promise((res, rej) => {
    // The chat agent (pi sidecar) runs on Node: packaged, that is Electron's own binary in Node mode.
    const agentEnv: Record<string, string> = app.isPackaged
      ? { PMR_NODE: process.execPath, PMR_NODE_IS_ELECTRON: '1', PMR_AGENT: join(process.resourcesPath, 'agent', 'agent.mjs') }
      : {}
    backend = spawn(cmd, args, { cwd, env: { ...process.env, ...agentEnv, PATH, PYTHONUNBUFFERED: '1', PMR_SECRETS_TOKEN: secrets.token, ...telemetryEnv() } })
    const timer = setTimeout(() => rej(new Error('backend did not start within 90 s')), 90_000)
    backend.stdout?.on('data', (b: Buffer) => {
      const s = b.toString()
      process.stdout.write(`[backend] ${s}`)
      const m = s.match(/(?:PMR|PIR|MRH)_READY (\S+)/)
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

// App icon (build/icon.png). The packaged macOS app uses build/icon.icns via electron-builder;
// in dev the Dock would show Electron's icon, so set it here.
const ICON = app.isPackaged ? join(process.resourcesPath, 'icon.png') : resolve(__dirname, '../../build/icon.png')

// Side-panel pages moved to their own window (window.open from the renderer), by frame name.
const popouts = new Map<string, BrowserWindow>()
let mainWindow: BrowserWindow | null = null
ipcMain.handle('popout:focus', (_e, name: string) => {
  const w = name ? popouts.get(name) : mainWindow
  if (w && !w.isDestroyed()) { w.show(); w.focus() }
})
ipcMain.handle('popout:pin', (_e, name: string, on: boolean) => popouts.get(name)?.setAlwaysOnTop(!!on, 'floating'))

function createWindow(): void {
  const win = new BrowserWindow({
    icon: existsSync(ICON) ? ICON : undefined,
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 480,
    title: 'pi-ml-research',
    // macOS draws its traffic lights into our top bar; elsewhere the system's own title bar is kept
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : {}),
    backgroundColor: windowBackground(),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true }
  })
  mainWindow = win
  const external = ({ url }: { url: string }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url)
    return { action: 'deny' as const }
  }
  win.webContents.setWindowOpenHandler((details) => {
    if (details.url !== 'about:blank' || !details.frameName.startsWith('pmr-page:')) return external(details)
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 900, height: 760, minWidth: 380, minHeight: 320, backgroundColor: windowBackground(),
        ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : { autoHideMenuBar: true })
      }
    }
  })
  win.webContents.on('did-create-window', (child, { frameName }) => {
    popouts.set(frameName, child)
    child.webContents.setWindowOpenHandler(external)
    child.on('closed', () => popouts.delete(frameName))
  })
  // a page's window is drawn by the main one: it cannot outlive it
  win.on('closed', () => {
    mainWindow = null
    for (const w of popouts.values()) if (!w.isDestroyed()) w.close()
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
ipcMain.handle('theme:set', (_e, theme: ThemeSource, background?: string) => {
  if (theme !== 'light' && theme !== 'dark' && theme !== 'system') return
  nativeTheme.themeSource = theme
  if (isColor(background)) themeBackground = background
  try {
    writeFileSync(THEME_FILE, JSON.stringify({ theme, background: themeBackground }))
  } catch {
    /* not fatal */
  }
  for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(windowBackground())
})
// Opens the backend's data folder (asked from the backend, not taken from the renderer).
ipcMain.handle('open-data-folder', async () => {
  if (!apiBase) return 'The backend is not running.'
  const r = await fetch(`${apiBase}/api/health`)
  const dir = (await r.json()).data_dir
  return typeof dir === 'string' ? shell.openPath(dir) : 'No data folder.'
})
registerSecretsIpc(ipcMain, secrets)
registerTelemetryIpc()

const updater = createUpdater(app, {
  fetch: (url, init) => net.fetch(url, init),
  onState: (s: UpdateState) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('updates:state', s)
  }
})
registerUpdaterIpc(ipcMain, updater)

app.whenReady().then(() => {
  void updater.init()
  trackLaunch()
  if (process.platform === 'darwin' && !app.isPackaged && existsSync(ICON)) app.dock?.setIcon(nativeImage.createFromPath(ICON))
  // Open the window right away: the renderer shows the boot screen (big blinking app icon) while the
  // backend sidecar starts, instead of leaving the app windowless during startup.
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
  startBackend().then((base) => {
    apiBase = base
    void secrets.push(apiBase, 40)
  }).catch((e) => {
    backendError = String(e)
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', () => {
  backend?.kill()
  // A prepared update is installed by a detached script that waits for this process and the
  // backend/agent helpers to exit, then swaps the bundle (no relaunch).
  updater.installOnQuit()
  updater.dispose()
})
