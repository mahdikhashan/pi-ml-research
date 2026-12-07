// Provider API keys for the chat agent, encrypted with Electron's safeStorage (the macOS Keychain
// holds the encryption key) in userData/secrets.json. Keys never go to the renderer: it can list which
// providers have one, set one and delete one. The decrypted set is pushed to the backend (loopback,
// PUT /api/secrets with a per-launch token), which keeps it in memory only and hands it to the pi agent.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { IpcMain, SafeStorage } from 'electron'

interface SecretsFile {
  version: 1
  /** provider id -> base64 of safeStorage.encryptString(key) */
  keys: Record<string, string>
}

const PROVIDER_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/

export interface Secrets {
  /** Shared with the backend through its environment; required on PUT /api/secrets. */
  token: string
  list(): string[]
  set(provider: string, key: string): void
  delete(provider: string): void
  /** Send every key to the backend (apiBase '' = the last one); resolves false if it could not. */
  push(apiBase: string, attempts?: number): Promise<boolean>
}

export function createSecrets(userData: string, safeStorage: SafeStorage, log: (m: string) => void = () => {}): Secrets {
  const file = join(userData, 'secrets.json')
  const token = randomBytes(24).toString('hex')
  let apiBase = ''

  const read = (): SecretsFile => {
    try {
      if (existsSync(file)) {
        const f = JSON.parse(readFileSync(file, 'utf8')) as SecretsFile
        if (f && f.version === 1 && f.keys && typeof f.keys === 'object') return f
      }
    } catch (e) {
      log(`secrets: could not read ${file}: ${String(e)}`)
    }
    return { version: 1, keys: {} }
  }
  const write = (f: SecretsFile) => {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(f, null, 1), { mode: 0o600 })
    renameSync(tmp, file)
  }
  const decryptAll = (): Record<string, string> => {
    const out: Record<string, string> = {}
    if (!safeStorage.isEncryptionAvailable()) return out
    for (const [provider, blob] of Object.entries(read().keys)) {
      try {
        out[provider] = safeStorage.decryptString(Buffer.from(blob, 'base64'))
      } catch {
        log(`secrets: could not decrypt the key for ${provider}`)
      }
    }
    return out
  }

  const s: Secrets = {
    token,
    list: () => Object.keys(read().keys).sort(),
    set(provider, key) {
      if (!PROVIDER_RE.test(provider)) throw new Error('Invalid provider id.')
      const k = key.trim()
      if (!k) throw new Error('The key is empty.')
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage (Keychain) is not available, so the key was not saved.')
      const f = read()
      f.keys[provider] = safeStorage.encryptString(k).toString('base64')
      write(f)
    },
    delete(provider) {
      const f = read()
      delete f.keys[provider]
      write(f)
    },
    async push(base, attempts = 1) {
      if (base) apiBase = base
      if (!apiBase) return false
      // The backend prints its ready line just before it listens, so the first push may need retries.
      for (let i = 1; i <= attempts; i++) {
        try {
          const r = await fetch(`${apiBase}/api/secrets`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-PMR-Secrets-Token': token },
            body: JSON.stringify(decryptAll())
          })
          if (!r.ok) log(`secrets: backend answered ${r.status}`)
          return r.ok
        } catch (e) {
          if (i === attempts) log(`secrets: could not reach the backend: ${String((e as Error)?.message ?? e)}`)
          else await new Promise((res) => setTimeout(res, 250))
        }
      }
      return false
    }
  }
  return s
}

export function registerSecretsIpc(ipc: IpcMain, s: Secrets): void {
  ipc.handle('secrets:list', () => s.list())
  ipc.handle('secrets:set', async (_e, provider: string, key: string) => {
    s.set(String(provider), String(key))
    await s.push('')
    return s.list()
  })
  ipc.handle('secrets:delete', async (_e, provider: string) => {
    s.delete(String(provider))
    await s.push('')
    return s.list()
  })
}
