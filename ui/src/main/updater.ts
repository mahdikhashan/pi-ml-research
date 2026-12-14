// Self-updater for the macOS app.
//
// The app is not signed, so Squirrel.Mac (and electron-updater's MacUpdater) cannot install updates.
// Instead: read latest-mac.yml from the latest GitHub release, download the zip (stream to disk,
// sha512 check), extract it with ditto, check the bundle version, and when the app quits a small
// detached shell script swaps the bundle in place. Files the app downloads itself carry no
// quarantine flag, so Gatekeeper does not block the new bundle; the script still clears it.
//
// This module imports no Electron code at runtime (only types), so plain `node` can drive it in
// tests. See docs/architecture.md ("Updates").
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, createReadStream, createWriteStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { appendFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { App, IpcMain } from 'electron'

const run = promisify(execFile)

export const REPO = 'mahdikhashan/pi-ml-research'
export const APP_BUNDLE = 'pi-ml-research.app'
const GITHUB_FEED = `https://github.com/${REPO}/releases/latest/download/latest-mac.yml`
// the newest canary's feed, on a prerelease named `canary` that release.yml overwrites (docs/releasing.md)
const CANARY_FEED = `https://github.com/${REPO}/releases/download/canary/latest-mac.yml`
const HOUR = 3600_000
const DAY = 24 * HOUR
const STARTUP_DELAY = 10_000
const STALL_TIMEOUT = 60_000

export type UpdateStatus = 'idle' | 'disabled' | 'checking' | 'available' | 'downloading' | 'ready' | 'up-to-date' | 'error'

export type Channel = 'stable' | 'canary'
export const isCanary = (version: string) => /-canary\./.test(version)

export interface UpdateState {
  status: UpdateStatus
  channel: Channel
  current: string
  latest?: string
  progress?: number // 0..100 while downloading
  error?: string
  auto: boolean
  lastCheck?: number // ms since epoch
  releaseNotesUrl: string
  /** Counts of release-note items of the prepared update (`latest`), when its notes have any. */
  summary?: ReleaseSummary
}

/** Number of top-level items per section of a release-notes.md (scripts/release/notes.mjs). */
export interface ReleaseSummary {
  features: number
  fixes: number
  other: number
}

export interface WhatsNew {
  version: string
  notes: string | null
  url: string
}

// ---------------------------------------------------------------- pure helpers

/**
 * Count the top-level `- ` items under each `## ` heading of release notes: `## Features`,
 * `## Fixes` (or "Bug fixes"), and anything else as other changes. Nested bullets, items before
 * the first heading and fenced code are ignored. Null when there is nothing to count.
 */
export function summarizeNotes(md: string | null | undefined): ReleaseSummary | null {
  if (!md) return null
  const sum: ReleaseSummary = { features: 0, fixes: 0, other: 0 }
  let section: keyof ReleaseSummary | null = null
  let fence = false
  for (const line of md.split(/\r?\n/)) {
    if (/^\s{0,3}(```|~~~)/.test(line)) fence = !fence
    if (fence) continue
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/)
    if (h) {
      if (h[1].length > 2) continue // ### sub-headings stay in their section
      const t = h[2].toLowerCase()
      section = h[1].length === 1 ? null : /feature/.test(t) ? 'features' : /fix/.test(t) ? 'fixes' : 'other'
      continue
    }
    if (section && /^ ?[-*+]\s+\S/.test(line)) sum[section]++
  }
  return sum.features + sum.fixes + sum.other > 0 ? sum : null
}

/** Compare MAJOR.MINOR.PATCH versions (a leading "v" and prerelease tags are tolerated). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const s = String(v ?? '').trim().replace(/^v/i, '')
    const [core, pre = ''] = s.split('+')[0].split(/-(.*)/s)
    const nums = core.split('.').map((x) => parseInt(x, 10))
    return { nums: [0, 1, 2].map((i) => (Number.isFinite(nums[i]) ? nums[i] : 0)), pre }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1
  if (x.pre === y.pre) return 0
  if (!x.pre) return 1 // 1.0.0 > 1.0.0-beta
  if (!y.pre) return -1
  // semver: dot-separated identifiers, numbers compared as numbers (canary.10 is newer than canary.9)
  const a2 = x.pre.split('.')
  const b2 = y.pre.split('.')
  for (let i = 0; i < Math.max(a2.length, b2.length); i++) {
    const [p, q] = [a2[i], b2[i]]
    if (p === q) continue
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1
    const [m, n] = [Number(p), Number(q)]
    if (!Number.isNaN(m) && !Number.isNaN(n)) return m < n ? -1 : 1
    return p < q ? -1 : 1
  }
  return 0
}

export interface FeedFile {
  url: string
  sha512?: string
  size?: number
}
export interface Feed {
  version: string
  files: FeedFile[]
  path?: string
  sha512?: string
  releaseDate?: string
}

const unquote = (v: string) => {
  const s = v.trim()
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) return s.slice(1, -1)
  return s
}

/** Parse electron-builder's latest-mac.yml (a flat map plus a `files:` list of flat maps). */
export function parseFeed(text: string): Feed {
  const feed: Feed = { version: '', files: [] }
  let inFiles = false
  let cur: Record<string, string> | null = null
  const pushCur = () => {
    if (cur?.url) feed.files.push({ url: cur.url, sha512: cur.sha512, size: cur.size ? Number(cur.size) : undefined })
    cur = null
  }
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue
    const indented = /^\s/.test(raw)
    if (!indented) {
      pushCur()
      const m = raw.match(/^([A-Za-z0-9_]+):\s*(.*)$/)
      if (!m) continue
      inFiles = m[1] === 'files' && !m[2].trim()
      const val = unquote(m[2])
      if (m[1] === 'version') feed.version = val
      else if (m[1] === 'path') feed.path = val
      else if (m[1] === 'sha512') feed.sha512 = val
      else if (m[1] === 'releaseDate') feed.releaseDate = val
      continue
    }
    if (!inFiles) continue
    let line = raw.trim()
    if (line.startsWith('- ')) {
      pushCur()
      cur = {}
      line = line.slice(2).trim()
    }
    const m = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/)
    if (m && cur) cur[m[1]] = unquote(m[2])
  }
  pushCur()
  if (!feed.version) throw new Error('latest-mac.yml has no version')
  return feed
}

/** The zip to download: the one for this CPU if several, else any zip, else `path`. */
export function pickZip(feed: Feed, arch = process.arch): FeedFile {
  const zips = feed.files.filter((f) => f.url.toLowerCase().endsWith('.zip'))
  const f = zips.find((z) => z.url.includes(arch)) ?? zips[0]
  if (f) return { ...f, sha512: f.sha512 ?? (f.url === feed.path ? feed.sha512 : undefined) }
  if (feed.path?.toLowerCase().endsWith('.zip')) return { url: feed.path, sha512: feed.sha512 }
  throw new Error('latest-mac.yml lists no zip')
}

/** The .app bundle that contains an executable (…/X.app/Contents/MacOS/X), or null. */
export function bundleFromExe(exe: string): string | null {
  const b = resolve(exe, '..', '..', '..')
  return b.endsWith('.app') ? b : null
}

export const MOVE_TO_APPLICATIONS = 'Move pi-ml-research to Applications to enable updates.'

/** Why the bundle cannot be replaced in place, or null when it can. */
export function installBlocker(bundle: string | null): string | null {
  if (!bundle || !bundle.endsWith('.app')) return 'Cannot find the app bundle to update.'
  if (bundle.includes('/AppTranslocation/')) return `${MOVE_TO_APPLICATIONS} (It runs from a temporary, read-only location.)`
  const parent = dirname(bundle)
  try {
    accessSync(parent, constants.W_OK)
    if (existsSync(bundle)) accessSync(bundle, constants.W_OK)
  } catch {
    const where = bundle.startsWith('/Volumes/') ? 'a disk image or read-only volume' : parent
    return `${MOVE_TO_APPLICATIONS} (Cannot write to ${where}.)`
  }
  return null
}

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** The shell script that swaps the bundle after the app (and its helper processes) have exited. */
export function installScript(o: { pid: number; source: string; target: string; version: string; relaunch: boolean; log: string; failed: string }): string {
  return `#!/bin/sh
# pi-ml-research self-update, written by the app and run once after it quits.
PID=${o.pid}
SRC=${sq(o.source)}
TARGET=${sq(o.target)}
VERSION=${sq(o.version)}
RELAUNCH=${o.relaunch ? 1 : 0}
LOG=${sq(o.log)}
FAILED=${sq(o.failed)}
TS=$(date +%Y%m%d%H%M%S)
STAGE="$(dirname "$TARGET")/.$(basename "$TARGET").new-$TS"
OLD="$TARGET.old-$TS"
exec >>"$LOG" 2>&1
echo "[$(date '+%F %T')] install $VERSION into $TARGET (waiting for pid $PID)"
fail() { echo "FAILED: $1"; printf '%s\\n' "$1" > "$FAILED"; rm -rf "$STAGE"; exit 1; }

# 1. Wait for the app to exit.
i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i+1)); [ $i -gt 600 ] && fail "the app did not quit within 120 s"
  sleep 0.2
done
# 2. Wait for helper processes started from the bundle (Python backend, pi agent).
export PMR_HELPERS="$TARGET/Contents/"
i=0
while ps -axo command= | awk 'index($0, ENVIRON["PMR_HELPERS"]) { f = 1 } END { exit !f }'; do
  i=$((i+1)); [ $i -gt 100 ] && { echo "helper processes still running after 20 s; continuing"; break; }
  sleep 0.2
done

# 3. Copy the new version next to the app, then swap with two renames.
[ -d "$SRC" ] || fail "the prepared update is missing: $SRC"
/usr/bin/ditto "$SRC" "$STAGE" || fail "could not copy the new version next to the app"
/usr/bin/xattr -dr com.apple.quarantine "$STAGE" 2>/dev/null || true
if [ -e "$TARGET" ]; then
  mv "$TARGET" "$OLD" || fail "could not move the old version aside"
fi
if ! mv "$STAGE" "$TARGET"; then
  [ -e "$OLD" ] && mv "$OLD" "$TARGET"
  fail "could not move the new version into place; the old version was restored"
fi
rm -rf "$OLD" || echo "could not remove $OLD"
touch "$TARGET"
rm -rf "$SRC"
rm -f "$FAILED"
echo "[$(date '+%F %T')] installed $VERSION"
if [ "$RELAUNCH" = 1 ]; then /usr/bin/open -n "$TARGET" || echo "could not relaunch $TARGET"; fi
rm -f "$0"
exit 0
`
}

async function bundleVersion(app: string): Promise<string> {
  const plist = join(app, 'Contents', 'Info.plist')
  const { stdout } = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', plist])
  return stdout.trim()
}

export type FetchFn = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<Response>

const isUrl = (s: string) => /^https?:\/\//i.test(s)
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

// ---------------------------------------------------------------- the updater

interface Settings {
  auto: boolean
  channel?: Channel
  lastCheck?: number
  lastSeenVersion?: string
}

interface Prepared {
  version: string
  app: string // path to the extracted .app
}

export interface UpdaterOptions {
  current: string
  /** Holds updater.json and updates/. */
  stateDir: string
  /** false: updates are off (dev without PMR_UPDATE_FEED). */
  enabled: boolean
  /** Feed: undefined = GitHub releases; else an http(s) URL or a local folder holding latest-mac.yml. */
  feed?: string
  /** The bundle to replace; null = do not install (dev without PMR_UPDATE_TARGET). */
  target: string | null
  /** The process the install script waits for. */
  pid: number
  /** Defaults to global fetch; the app passes Electron's net.fetch (system proxy settings). */
  fetch?: FetchFn
  quit?: () => void
  onState?: (s: UpdateState) => void
  log?: (msg: string) => void
  /** Arm the startup/24-hour timers (off in tests). */
  timers?: boolean
}

export class Updater {
  private o: UpdaterOptions
  private settings: Settings = { auto: true }
  private state: UpdateState
  private ready: Prepared | null = null
  private busy = false
  private installing = false
  private timers: NodeJS.Timeout[] = []
  readonly updatesDir: string
  readonly settingsPath: string

  constructor(o: UpdaterOptions) {
    this.o = o
    this.updatesDir = join(o.stateDir, 'updates')
    this.settingsPath = join(o.stateDir, 'updater.json')
    try {
      this.settings = { auto: true, ...JSON.parse(readFileSync(this.settingsPath, 'utf8')) }
    } catch {
      /* first run */
    }
    // a canary install starts on the canary channel
    this.settings.channel ??= isCanary(o.current) ? 'canary' : 'stable'
    this.state = {
      status: o.enabled ? 'idle' : 'disabled',
      channel: this.settings.channel,
      current: o.current,
      auto: this.settings.auto,
      lastCheck: this.settings.lastCheck,
      releaseNotesUrl: this.releaseUrl(o.current)
    }
  }

  // ------------------------------------------------------------ public API

  /** Load a prepared update or the result of the last install, clean old files, arm the timers. */
  async init(): Promise<void> {
    if (!this.o.enabled) return
    await mkdir(this.updatesDir, { recursive: true })
    const failedPath = join(this.updatesDir, 'install-failed')
    let failed: string | null = null
    try {
      failed = (await readFile(failedPath, 'utf8')).trim()
      await rm(failedPath, { force: true })
    } catch {
      /* none */
    }
    const prepared = failed ? null : await this.findPrepared()
    if (prepared) {
      this.ready = prepared
      const summary = summarizeNotes(await this.cachedNotes(prepared.version)) ?? undefined
      this.set({ status: 'ready', latest: prepared.version, releaseNotesUrl: this.releaseUrl(prepared.version), summary })
    } else if (failed) {
      this.set({ status: 'error', error: `The last update could not be installed: ${failed}. Details: ${join(this.updatesDir, 'install.log')}` })
    }
    await this.cleanup(prepared?.version).catch((e) => this.log(`cleanup: ${errMsg(e)}`))
    if (this.o.timers !== false) {
      this.timers.push(setTimeout(() => this.settings.auto && void this.check(), STARTUP_DELAY))
      this.timers.push(setInterval(() => {
        if (this.settings.auto && Date.now() - (this.settings.lastCheck ?? 0) >= DAY) void this.check()
      }, HOUR))
    }
  }

  dispose(): void {
    for (const t of this.timers) clearTimeout(t)
    this.timers = []
  }

  getState(): UpdateState {
    return { ...this.state }
  }

  async setAuto(auto: boolean): Promise<UpdateState> {
    this.settings.auto = auto
    await this.saveSettings()
    this.set({ auto })
    if (auto && this.o.enabled && Date.now() - (this.settings.lastCheck ?? 0) >= DAY) void this.check()
    return this.getState()
  }

  /** Switching never downgrades: a canary on Stable waits for a newer stable release. */
  async setChannel(channel: Channel): Promise<UpdateState> {
    if ((channel !== 'stable' && channel !== 'canary') || channel === this.settings.channel) return this.getState()
    this.settings.channel = channel
    await this.saveSettings()
    this.set({ channel })
    if (channel === 'stable' && this.ready && isCanary(this.ready.version)) {
      this.ready = null // prepared for the other channel: not to be installed on quit
      this.set({ status: 'idle', latest: undefined, summary: undefined, releaseNotesUrl: this.releaseUrl(this.o.current) })
    }
    if (this.o.enabled) void this.check()
    return this.getState()
  }

  /** Download the version a check found. Nothing is downloaded until the user asks for it here. */
  async download(): Promise<UpdateState> {
    return this.check(true)
  }

  /** Check the feed for a newer version; with `download`, also fetch, verify and extract it. */
  async check(download = false): Promise<UpdateState> {
    if (!this.o.enabled || this.busy || this.installing) return this.getState()
    this.busy = true
    const keep = this.ready ? { latest: this.ready.version } : {}
    this.set({ status: 'checking', error: undefined, progress: undefined, ...keep })
    try {
      const channel = this.settings.channel
      const feed = await this.latestFeed()
      this.settings.lastCheck = Date.now()
      await this.saveSettings()
      this.set({ lastCheck: this.settings.lastCheck })
      const v = feed.version
      if (compareVersions(v, this.o.current) <= 0) {
        this.set({ status: 'up-to-date', latest: v, releaseNotesUrl: this.releaseUrl(this.o.current) })
        return this.getState()
      }
      if (this.ready?.version !== v) this.set({ summary: undefined }) // the summary belongs to the prepared version
      this.set({ latest: v, releaseNotesUrl: this.releaseUrl(v) })
      if (this.ready?.version === v) {
        // Notes that could not be fetched when the update was prepared: try once more.
        const summary = this.state.summary ?? summarizeNotes((await this.cachedNotes(v)) ?? (await this.fetchNotes(v))) ?? undefined
        this.set({ status: 'ready', summary })
        return this.getState()
      }
      const blocker = this.o.target ? installBlocker(this.o.target) : null
      if (blocker) {
        this.set({ status: 'error', error: `Version ${v} is available. ${blocker}` })
        return this.getState()
      }
      let prepared = await this.loadPrepared(v)
      if (!prepared) {
        if (!download) { // tell the user and stop: the download is their decision
          const notes = (await this.fetchNotes(v)) ?? (await this.cachedNotes(v))
          this.set({ status: 'available', summary: summarizeNotes(notes) ?? undefined })
          return this.getState()
        }
        this.set({ status: 'available' })
        prepared = await this.prepare(feed)
      }
      const notes = (await this.fetchNotes(v)) ?? (await this.cachedNotes(v))
      if (channel !== this.settings.channel && isCanary(v)) { // switched to Stable while this downloaded
        this.set({ status: 'idle', latest: undefined, progress: undefined })
        return this.getState()
      }
      this.ready = prepared
      await this.cleanup(v).catch((e) => this.log(`cleanup: ${errMsg(e)}`))
      this.set({ status: 'ready', progress: undefined, summary: summarizeNotes(notes) ?? undefined })
      this.log(`update ${v} is ready: ${prepared.app}`)
    } catch (e) {
      this.log(`update check failed: ${errMsg(e)}`)
      this.set({ status: 'error', progress: undefined, error: errMsg(e) })
    } finally {
      this.busy = false
    }
    return this.getState()
  }

  /** Install the prepared update now and relaunch. Returns false (and sets an error) if it cannot. */
  restart(): boolean {
    if (!this.ready) return false
    if (!this.launchInstaller(true)) return false
    this.o.quit?.()
    return true
  }

  /** Called from `before-quit`: install a prepared update once the app has exited (no relaunch). */
  installOnQuit(): boolean {
    if (!this.ready || this.installing) return false
    return this.launchInstaller(false)
  }

  /** {version, notes} the first time the app runs a newer version than last time; else null. */
  async whatsNew(): Promise<WhatsNew | null> {
    if (!this.o.enabled) return null
    const cur = this.o.current
    const seen = this.settings.lastSeenVersion
    if (seen === cur) return null
    this.settings.lastSeenVersion = cur
    await this.saveSettings()
    if (!seen || compareVersions(cur, seen) <= 0) return null // first run, or a downgrade
    let notes: string | null = null
    try {
      notes = await readFile(join(this.updatesDir, cur, 'release-notes.md'), 'utf8')
    } catch {
      notes = await this.fetchNotes(cur)
    }
    return { version: cur, notes: notes?.trim() ? notes : null, url: this.releaseUrl(cur) }
  }

  /** Release notes of the announced or prepared update (for the update bar), or null when there is none. */
  async pendingNotes(): Promise<WhatsNew | null> {
    const r = this.state.status === 'available' && this.state.latest ? { version: this.state.latest } : this.ready
    if (!r) return null
    const notes = (await this.cachedNotes(r.version)) ?? (await this.fetchNotes(r.version))
    return { version: r.version, notes: notes?.trim() ? notes : null, url: this.releaseUrl(r.version) }
  }

  // ------------------------------------------------------------ internals

  private async cachedNotes(version: string): Promise<string | null> {
    try {
      return await readFile(join(this.updatesDir, version, 'release-notes.md'), 'utf8')
    } catch {
      return null
    }
  }

  private set(p: Partial<UpdateState>): void {
    this.state = { ...this.state, ...p }
    this.o.onState?.(this.getState())
  }

  private log(msg: string): void {
    ;(this.o.log ?? ((m: string) => console.log(`[updater] ${m}`)))(msg)
  }

  private async saveSettings(): Promise<void> {
    await mkdir(dirname(this.settingsPath), { recursive: true })
    await writeFile(this.settingsPath, JSON.stringify(this.settings, null, 2))
  }

  releaseUrl(version: string): string {
    return `https://github.com/${REPO}/releases/tag/v${version.replace(/^v/, '')}`
  }

  private feedBase(): string | null {
    const f = this.o.feed
    if (!f) return null
    const s = f.startsWith('file://') ? fileURLToPath(f) : f
    return s.endsWith('.yml') ? s.slice(0, s.lastIndexOf('/')) : s.replace(/\/+$/, '')
  }

  /** The newest release of the channel. Canary also takes a stable release that is newer than its last canary. */
  private async latestFeed(): Promise<Feed> {
    const base = this.feedBase()
    const stable = async () => parseFeed(await this.readText(base === null ? GITHUB_FEED : `${base}/latest-mac.yml`))
    if (this.settings.channel !== 'canary') return stable()
    const canary = async () => parseFeed(await this.readText(base === null ? CANARY_FEED : `${base}/latest-mac-canary.yml`))
    const [s, c] = await Promise.allSettled([stable(), canary()])
    const found = [s, c].flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    if (!found.length) throw (s as PromiseRejectedResult).reason
    return found.sort((a, b) => compareVersions(b.version, a.version))[0]
  }

  /** URL (or local path) of a release asset. A custom feed holds its assets next to latest-mac.yml. */
  private assetUrl(version: string, file: string): string {
    const name = basename(file)
    if (isUrl(file)) return file
    const base = this.feedBase()
    return base === null ? `https://github.com/${REPO}/releases/download/v${version}/${encodeURIComponent(name)}` : `${base}/${name}`
  }

  private async open(src: string): Promise<{ body: AsyncIterable<Uint8Array>; length?: number; abort: () => void }> {
    if (!isUrl(src)) {
      const s = createReadStream(src)
      return { body: s, length: (await stat(src)).size, abort: () => s.destroy() }
    }
    const ctl = new AbortController()
    const res = await (this.o.fetch ?? fetch)(src, { signal: ctl.signal, headers: { 'User-Agent': 'pi-ml-research-updater' } })
    if (!res.ok || !res.body) {
      throw new Error(res.status === 404 ? `Not found: ${src}` : `HTTP ${res.status} for ${src}`)
    }
    const len = Number(res.headers.get('content-length'))
    return { body: res.body as unknown as AsyncIterable<Uint8Array>, length: len > 0 ? len : undefined, abort: () => ctl.abort() }
  }

  private async readText(src: string): Promise<string> {
    if (!isUrl(src)) return readFile(src, 'utf8')
    const { body } = await this.open(src)
    const chunks: Buffer[] = []
    for await (const c of body) chunks.push(Buffer.from(c))
    return Buffer.concat(chunks).toString('utf8')
  }

  private async fetchNotes(version: string): Promise<string | null> {
    const dest = join(this.updatesDir, version, 'release-notes.md')
    try {
      const text = await this.readText(this.assetUrl(version, 'release-notes.md'))
      await mkdir(dirname(dest), { recursive: true })
      await writeFile(dest, text)
      return text
    } catch (e) {
      this.log(`release notes for ${version}: ${errMsg(e)}`)
      return null
    }
  }

  /** Download, verify, extract and check one version. */
  private async prepare(feed: Feed): Promise<Prepared> {
    const v = feed.version
    const file = pickZip(feed)
    if (!file.sha512) throw new Error('latest-mac.yml has no sha512 for the zip')
    const dir = join(this.updatesDir, v)
    await mkdir(dir, { recursive: true })
    await rm(join(dir, 'ready.json'), { force: true })
    const zip = join(dir, basename(file.url))
    const part = `${zip}.part`

    // Download (streamed to disk, hashed on the way).
    this.set({ status: 'downloading', progress: 0 })
    const src = this.assetUrl(v, file.url)
    this.log(`downloading ${src}`)
    const { body, length, abort } = await this.open(src)
    const total = file.size ?? length
    const hash = createHash('sha512')
    const out = createWriteStream(part)
    let got = 0
    let pct = -1
    let stall: NodeJS.Timeout | undefined
    const arm = () => {
      clearTimeout(stall)
      stall = setTimeout(abort, STALL_TIMEOUT)
    }
    try {
      arm()
      for await (const chunk of body) {
        arm()
        hash.update(chunk)
        got += chunk.length
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()))
        if (total) {
          const p = Math.min(100, Math.floor((got / total) * 100))
          if (p !== pct) this.set({ progress: (pct = p) })
        }
      }
    } catch (e) {
      out.destroy()
      throw new Error(`Download failed: ${errMsg(e)}`)
    } finally {
      clearTimeout(stall)
    }
    await new Promise<void>((res, rej) => out.end((err?: Error | null) => (err ? rej(err) : res())))

    // Verify.
    if (file.size !== undefined && got !== file.size) {
      await rm(part, { force: true })
      throw new Error(`Download size mismatch: expected ${file.size} bytes, got ${got}`)
    }
    if (hash.digest('base64') !== file.sha512) {
      await rm(part, { force: true })
      throw new Error('Download checksum (sha512) mismatch; the update was discarded')
    }
    await rename(part, zip)

    // Extract and check the bundle.
    const dest = join(dir, 'app')
    await rm(dest, { recursive: true, force: true })
    await mkdir(dest, { recursive: true })
    try {
      await run('/usr/bin/ditto', ['-x', '-k', zip, dest])
    } catch (e) {
      throw new Error(`Could not extract the update: ${errMsg(e)}`)
    } finally {
      await rm(zip, { force: true })
    }
    let app = join(dest, APP_BUNDLE)
    if (!existsSync(app)) {
      const apps = (await readdir(dest)).filter((n) => n.endsWith('.app'))
      if (apps.length !== 1) throw new Error(`The update zip does not contain ${APP_BUNDLE}`)
      app = join(dest, apps[0])
    }
    const bv = await bundleVersion(app).catch((e) => {
      throw new Error(`Could not read the update's Info.plist: ${errMsg(e)}`)
    })
    if (bv !== v) throw new Error(`The update's bundle is version ${bv}, expected ${v}`)
    await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', app]).catch(() => undefined)
    await writeFile(join(dir, 'ready.json'), JSON.stringify({ version: v, app: basename(app), preparedAt: new Date().toISOString() }))
    return { version: v, app }
  }

  /** A previously prepared update for `version`, if it is complete and checks out. */
  private async loadPrepared(version: string): Promise<Prepared | null> {
    try {
      const dir = join(this.updatesDir, version)
      const meta = JSON.parse(await readFile(join(dir, 'ready.json'), 'utf8'))
      const app = join(dir, 'app', meta.app)
      if (meta.version !== version || !statSync(app).isDirectory()) return null
      if ((await bundleVersion(app)) !== version) return null
      return { version, app }
    } catch {
      return null
    }
  }

  /** The newest prepared update newer than the running version. */
  private async findPrepared(): Promise<Prepared | null> {
    let names: string[] = []
    try {
      names = await readdir(this.updatesDir)
    } catch {
      return null
    }
    const newer = names.filter((n) => /^\d+\.\d+\.\d+/.test(n) && compareVersions(n, this.o.current) > 0 && (this.settings.channel === 'canary' || !isCanary(n)))
    newer.sort((a, b) => compareVersions(b, a))
    for (const v of newer) {
      const p = await this.loadPrepared(v)
      if (p) return p
    }
    return null
  }

  /** Keep only the prepared update `keep` and the release notes of the running version. */
  private async cleanup(keep?: string): Promise<void> {
    let names: string[] = []
    try {
      names = await readdir(this.updatesDir)
    } catch {
      return
    }
    for (const n of names) {
      if (!/^\d+\.\d+\.\d+/.test(n) || n === keep) continue
      const dir = join(this.updatesDir, n)
      if (n === this.o.current) {
        for (const f of await readdir(dir)) if (f !== 'release-notes.md') await rm(join(dir, f), { recursive: true, force: true })
      } else {
        await rm(dir, { recursive: true, force: true })
      }
    }
  }

  private launchInstaller(relaunch: boolean): boolean {
    const r = this.ready
    if (!r) return false
    if (!this.o.target) {
      this.log(`dev: would install ${r.app} over the running app${relaunch ? ' and relaunch' : ''}; set PMR_UPDATE_TARGET to test the install`)
      if (relaunch) this.set({ status: 'error', error: 'Development build: the app is not replaced. Set PMR_UPDATE_TARGET to test the install.' })
      return false
    }
    const blocker = installBlocker(this.o.target)
    if (blocker) {
      this.log(`cannot install: ${blocker}`)
      this.set({ status: 'error', error: blocker })
      return false
    }
    const script = join(this.updatesDir, 'install.sh')
    const log = join(this.updatesDir, 'install.log')
    try {
      writeFileSync(
        script,
        installScript({ pid: this.o.pid, source: r.app, target: this.o.target, version: r.version, relaunch, log, failed: join(this.updatesDir, 'install-failed') }),
        { mode: 0o755 }
      )
      void appendFile(log, '').catch(() => undefined)
      spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref()
    } catch (e) {
      this.set({ status: 'error', error: `Could not start the installer: ${errMsg(e)}` })
      return false
    }
    this.installing = true
    this.log(`installer started: ${r.version} → ${this.o.target} (relaunch: ${relaunch}); log: ${log}`)
    return true
  }
}

// ---------------------------------------------------------------- Electron wiring

/**
 * Build the updater from the app and the environment.
 * Packaged: GitHub feed, replaces the running bundle. Dev: off unless PMR_UPDATE_FEED is set;
 * PMR_UPDATE_CURRENT_VERSION overrides the version and PMR_UPDATE_TARGET names a folder (or .app)
 * to install into. The dev app's own bundle is never touched.
 */
export function createUpdater(app: App, o: { fetch?: FetchFn; onState: (s: UpdateState) => void }): Updater {
  const env = process.env
  const feed = env.PMR_UPDATE_FEED || undefined
  const dev = !app.isPackaged
  const enabled = process.platform === 'darwin' && (!dev || !!feed)
  let target: string | null = null
  if (env.PMR_UPDATE_TARGET) target = env.PMR_UPDATE_TARGET.endsWith('.app') ? resolve(env.PMR_UPDATE_TARGET) : join(resolve(env.PMR_UPDATE_TARGET), APP_BUNDLE)
  else if (!dev) target = bundleFromExe(app.getPath('exe'))
  return new Updater({
    current: (dev && env.PMR_UPDATE_CURRENT_VERSION) || app.getVersion(),
    // Dev runs share userData with the installed app: keep their update state apart.
    stateDir: dev ? join(app.getPath('userData'), 'updater-dev') : app.getPath('userData'),
    enabled,
    feed,
    target,
    pid: process.pid,
    fetch: o.fetch,
    quit: () => app.quit(),
    onState: o.onState
  })
}

export function registerUpdaterIpc(ipcMain: IpcMain, u: Updater): void {
  ipcMain.handle('updates:get-state', () => u.getState())
  ipcMain.handle('updates:check', () => {
    void u.check()
    return u.getState()
  })
  ipcMain.handle('updates:download', () => {
    void u.download()
    return u.getState()
  })
  ipcMain.handle('updates:restart', () => u.restart())
  ipcMain.handle('updates:set-auto', (_e, on: boolean) => u.setAuto(!!on))
  ipcMain.handle('updates:set-channel', (_e, channel: Channel) => u.setChannel(channel))
  ipcMain.handle('updates:whats-new', () => u.whatsNew())
  ipcMain.handle('updates:notes', () => u.pendingNotes())
}
