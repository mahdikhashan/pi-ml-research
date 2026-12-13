// The app palette, taken from the app icon artwork: charcoal-slate backgrounds, silver hair neutrals, clay accent
// (skin and lips), and muted status colours. These override Mantine's scales, so color="indigo" / "red" / "teal"
// on any component stays in range. CSS variables with the same values are in styles.css.
import type { MantineColorsTuple } from '@mantine/core'

const mix = (hex: string, to: number, t: number) =>
  '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - t) + to * t).toString(16).padStart(2, '0')).join('')

/** Ten shades around `base` (shade 6): lighter below it, darker above. */
const scale = (base: string): MantineColorsTuple => [
  ...[0.92, 0.82, 0.66, 0.48, 0.32, 0.16].map((t) => mix(base, 255, t)), base,
  ...[0.18, 0.34, 0.5].map((t) => mix(base, 0, t))
] as unknown as MantineColorsTuple

const clay = scale('#ad7061') // the accent
const steel = scale('#647f9c')
const sage = scale('#5f9180')
const sand = scale('#c29a55')
const mauve = scale('#8f7396')

export const MANTINE_COLORS: Record<string, MantineColorsTuple> = {
  indigo: clay, blue: steel, cyan: scale('#5a8f9c'), teal: sage, green: scale('#719672'), lime: scale('#8c9a5f'),
  yellow: sand, orange: scale('#c07c52'), red: scale('#b94b55'), pink: scale('#b96f82'), grape: mauve, violet: scale('#7d749f'),
  dark: ['#dcdbdc', '#bbbabd', '#8a8d94', '#5c636d', '#353e48', '#2a323b', '#1f272f', '#171e24', '#11171c', '#0d1116'],
  gray: ['#f6f5f4', '#eeedec', '#e3e1e1', '#d4d2d3', '#bdbcbf', '#9a9ca2', '#6f737c', '#4a525c', '#2d353f', '#171e24']
}
