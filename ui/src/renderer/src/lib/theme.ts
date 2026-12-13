// Appearance (Settings → Appearance): Black, White or System, on top of Mantine's color scheme.
// The choice is kept in localStorage by Mantine's color scheme manager and mirrored to the main process
// (native title bar, window background). CSS reads it through [data-mantine-color-scheme] (styles.css);
// canvas code (the maps, React Flow) reads useIsDark().
import { localStorageColorSchemeManager, useComputedColorScheme, useMantineColorScheme } from '@mantine/core'
import { useEffect } from 'react'

export type Appearance = 'dark' | 'light' | 'system'

export const colorSchemeManager = localStorageColorSchemeManager({ key: 'pmr.color-scheme' })

export function useAppearance(): [Appearance, (a: Appearance) => void] {
  const { colorScheme, setColorScheme } = useMantineColorScheme()
  const current: Appearance = colorScheme === 'auto' ? 'system' : colorScheme
  const set = (a: Appearance) => {
    setColorScheme(a === 'system' ? 'auto' : a)
    void window.pmr?.setTheme?.(a)
  }
  return [current, set]
}

export const useIsDark = () => useComputedColorScheme('light', { getInitialValueInEffect: false }) === 'dark'

/** Tells the main process the stored choice once at startup (it may differ after a reset). */
export function ThemeSync() {
  const [appearance] = useAppearance()
  useEffect(() => {
    void window.pmr?.setTheme?.(appearance)
  }, [])
  return null
}
