// Everything the app paints, derived from a theme's twelve colours: Mantine's colour scales (so color="indigo",
// "red" or "teal" on any component follows the theme) and the CSS variables of styles.css.
import type { CSSVariablesResolver, MantineColorsTuple, MantineThemeOverride } from '@mantine/core'
import type { Theme } from './themes'

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
/** `a` moved the share `t` of the way to `b`. */
export const mix = (a: string, b: string, t: number) => {
  const to = rgb(b)
  return '#' + rgb(a).map((v, i) => Math.round(v * (1 - t) + to[i] * t).toString(16).padStart(2, '0')).join('')
}
export const rgba = (hex: string, a: number) => `rgba(${rgb(hex).join(', ')}, ${a})`

/** Ten shades around `base` (shade 6): lighter below it, darker above. */
const scale = (base: string) => [
  ...[0.92, 0.82, 0.66, 0.48, 0.32, 0.16].map((t) => mix(base, '#ffffff', t)), base,
  ...[0.18, 0.34, 0.5].map((t) => mix(base, '#000000', t))
] as unknown as MantineColorsTuple

export function mantineColors({ mode, colors: c }: Theme): MantineThemeOverride {
  const dark = mode === 'dark'
  // Mantine reads dark[0] as text, dark[2] as dimmed, dark[4] as border, dark[6] as inputs and dark[7] as the body
  const darkScale = [c.text, mix(c.text, c.muted, 0.35), c.muted, mix(c.muted, c.border, 0.5), c.border,
    mix(c.surface, c.border, 0.5), mix(c.surface, c.border, 0.2), c.surface, c.background, mix(c.background, '#000000', 0.2)]
  const gray = dark
    ? [mix(c.text, '#ffffff', 0.6), mix(c.text, '#ffffff', 0.3), c.text, mix(c.text, c.muted, 0.3), mix(c.text, c.muted, 0.6),
      c.muted, mix(c.muted, c.border, 0.35), mix(c.muted, c.border, 0.65), c.border, c.surface]
    : [mix(c.background, c.surface, 0.5), c.background, c.border, c.border, mix(c.border, c.muted, 0.5),
      mix(c.muted, c.border, 0.25), c.muted, mix(c.muted, c.text, 0.4), mix(c.muted, c.text, 0.7), c.text]
  const accent = scale(c.accent)
  const success = scale(c.success)
  return {
    colors: {
      indigo: accent, red: scale(c.error), teal: success, green: success, yellow: scale(c.warning),
      blue: scale('#647f9c'), cyan: scale('#5a8f9c'), lime: scale('#8c9a5f'), orange: scale('#c07c52'),
      pink: scale('#b96f82'), grape: scale('#8f7396'), violet: scale('#7d749f'),
      dark: (dark ? darkScale : scale(c.muted)) as unknown as MantineColorsTuple,
      gray: gray as unknown as MantineColorsTuple
    },
    white: dark ? '#fdfcfb' : c.surface,
    black: dark ? c.background : c.text
  }
}

export function cssVariables({ mode, colors: c }: Theme): Record<string, string> {
  const dark = mode === 'dark'
  return {
    '--pmr-bg': c.background, '--pmr-surface': c.surface, '--pmr-border': c.border, '--pmr-muted': c.muted,
    '--pmr-accent': c.accent, '--pmr-bold': c.bold, '--pmr-italic': c.italic, '--pmr-code': c.code,
    '--pmr-hover': mix(c.surface, c.text, 0.07), '--pmr-faint': mix(c.surface, c.text, 0.07),
    '--pmr-selected': rgba(c.accent, dark ? 0.2 : 0.14), '--pmr-code-bg': mix(c.background, c.surface, 0.3),
    '--pmr-text-2': mix(c.text, c.muted, 0.45), '--pmr-evidence': mix(c.accent, c.surface, 0.65),
    '--pmr-tint': mix(c.surface, c.accent, 0.08), '--pmr-overlay': rgba(c.surface, 0.92),
    '--pmr-shadow': dark ? 'rgba(0, 0, 0, .45)' : 'rgba(0, 0, 0, .1)'
  }
}

/** Mantine's own surface and text variables, which its scales alone do not set exactly. */
export const resolver = ({ colors: c }: Theme): CSSVariablesResolver => () => {
  const vars = {
    '--mantine-color-body': c.surface, '--mantine-color-text': c.text, '--mantine-color-dimmed': c.muted,
    '--mantine-color-default': c.surface, '--mantine-color-default-hover': mix(c.surface, c.text, 0.07),
    '--mantine-color-default-border': c.border, '--mantine-color-default-color': c.text,
    '--mantine-color-anchor': c.accent, '--mantine-color-error': c.error, '--mantine-color-placeholder': mix(c.muted, c.surface, 0.25)
  }
  return { variables: {}, light: vars, dark: vars }
}
