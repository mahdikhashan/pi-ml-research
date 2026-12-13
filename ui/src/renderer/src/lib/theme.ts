// Appearance (Settings → Appearance): the theme (or System, which follows macOS between the two Silver themes), colour
// overrides on top of it, imported themes and the reading options. Kept in localStorage; the main process gets the
// mode and background for the native window.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { cssVariables } from './palette'
import { PRESETS, type ColorKey, type Theme } from './themes'

export interface Reading {
  font: 'inter' | 'system' | 'serif' | 'mono'
  size: number
  ligatures: boolean
  headingWeight: number
  /** Width of the chat transcript in px; 0 = the whole pane. */
  width: number
  expandThinking: boolean
  expandTools: boolean
}

export const READING: Reading = { font: 'inter', size: 14, ligatures: false, headingWeight: 700, width: 780, expandThinking: false, expandTools: false }

export const FONTS: Record<Reading['font'], string> = {
  inter: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  system: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  serif: '"Source Serif 4", Charter, "Iowan Old Style", Georgia, serif',
  mono: '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace'
}

interface Appearance {
  choice: string // 'system' or a theme id
  overrides: Partial<Record<ColorKey, string>>
  custom: Theme[]
  reading: Reading
}

const KEY = 'pmr.appearance'
function load(): Appearance {
  const empty: Appearance = { choice: 'system', overrides: {}, custom: [], reading: READING }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null') as Partial<Appearance> | null
    if (saved) return { ...empty, ...saved, reading: { ...READING, ...saved.reading } }
    // the Black / White choice of earlier versions
    const old = localStorage.getItem('pmr.color-scheme')
    if (old === 'dark' || old === 'light') return { ...empty, choice: old === 'dark' ? 'silver' : 'silver-light' }
  } catch {
    /* unreadable: start over */
  }
  return empty
}

export const useAppearance = create<Appearance & { update: (patch: Partial<Appearance>) => void }>((set, get) => ({
  ...load(),
  update: (patch) => {
    set(patch)
    const { choice, overrides, custom, reading } = get()
    localStorage.setItem(KEY, JSON.stringify({ choice, overrides, custom, reading }))
  }
}))

const media = window.matchMedia('(prefers-color-scheme: dark)')
const subscribe = (f: () => void) => { media.addEventListener('change', f); return () => media.removeEventListener('change', f) }
const useSystemDark = () => useSyncExternalStore(subscribe, () => media.matches)

/** The theme on screen: the chosen one with the colour overrides applied. */
export function useTheme(): Theme {
  const choice = useAppearance((s) => s.choice)
  const overrides = useAppearance((s) => s.overrides)
  const custom = useAppearance((s) => s.custom)
  const systemDark = useSystemDark()
  return useMemo(() => {
    const id = choice === 'system' ? (systemDark ? 'silver' : 'silver-light') : choice
    const base = [...PRESETS, ...custom].find((t) => t.id === id) ?? PRESETS[0]
    return { ...base, colors: { ...base.colors, ...overrides } }
  }, [choice, overrides, custom, systemDark])
}

export const useIsDark = () => useTheme().mode === 'dark'

/** Puts the theme and reading options on <html> (popout windows copy it) and tells the main process. */
export function ThemeSync() {
  const theme = useTheme()
  const system = useAppearance((s) => s.choice === 'system')
  const reading = useAppearance((s) => s.reading)
  useEffect(() => {
    const vars: Record<string, string> = {
      ...cssVariables(theme),
      '--pmr-read-font': FONTS[reading.font], '--pmr-read-size': `${reading.size}px`,
      '--pmr-heading-weight': String(reading.headingWeight), '--pmr-feed-width': reading.width ? `${reading.width}px` : '100%',
      '--pmr-ligatures': reading.ligatures ? 'normal' : 'none'
    }
    for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v)
  }, [theme, reading])
  useEffect(() => {
    void window.pmr?.setTheme?.(system ? 'system' : theme.mode, theme.colors.background)
  }, [system, theme.mode, theme.colors.background])
  return null
}
