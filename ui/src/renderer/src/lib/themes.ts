// Themes (Settings → Appearance). A theme is a mode plus twelve named colours; everything else (Mantine's scales,
// the CSS variables, the map canvas) is derived from them in palette.ts. Imported themes use the same JSON shape.

export const COLOR_KEYS = ['background', 'surface', 'border', 'text', 'muted', 'success', 'accent', 'bold', 'italic', 'code', 'error', 'warning'] as const
export type ColorKey = (typeof COLOR_KEYS)[number]
export type ThemeColors = Record<ColorKey, string>
export interface Theme { id: string; name: string; mode: 'light' | 'dark'; colors: ThemeColors }

export const COLOR_LABEL: Record<ColorKey, string> = {
  background: 'Background', surface: 'Surface', border: 'Border', text: 'Text', muted: 'Muted text', success: 'Success',
  accent: 'Accent', bold: 'Bold', italic: 'Italic', code: 'Inline code', error: 'Error', warning: 'Warning'
}

// colours in the order of COLOR_KEYS
const theme = (id: string, name: string, mode: Theme['mode'], list: string): Theme => {
  const hex = list.split(' ')
  return { id, name, mode, colors: Object.fromEntries(COLOR_KEYS.map((k, i) => [k, '#' + hex[i]])) as ThemeColors }
}

export const PRESETS: Theme[] = [
  // the app icon's colours: the default
  theme('silver', 'Silver', 'dark', '11171c 171e24 2d353f dcdbdc 8a8d94 6fa597 c08272 e8c5bb b9c2cf e0c083 c4565c c8a25e'),
  theme('silver-light', 'Silver Light', 'light', 'f6f4f3 fdfcfb e3e1e1 171e24 6f737c 4f8a76 ad7061 171e24 4a525c 925b4f b94b55 a87f33'),
  theme('black', 'Black', 'dark', '111111 181818 2e2e2e e6e6e6 8a8a8a 22c55e 9a9a9a ffffff bdbdbd d4d4d4 ef4444 eab308'),
  theme('catppuccin-latte', 'Catppuccin Latte', 'light', 'e6e9ef eff1f5 ccd0da 4c4f69 6c6f85 40a02b 8839ef 4c4f69 7287fd fe640b d20f39 df8e1d'),
  theme('catppuccin-frappe', 'Catppuccin Frappé', 'dark', '292c3c 303446 51576d c6d0f5 838ba7 a6d189 ca9ee6 ca9ee6 babbf1 e5c890 e78284 e5c890'),
  theme('catppuccin-macchiato', 'Catppuccin Macchiato', 'dark', '1e2030 24273a 494d64 cad3f5 8087a2 a6da95 c6a0f6 c6a0f6 b7bdf8 eed49f ed8796 eed49f'),
  theme('catppuccin-mocha', 'Catppuccin Mocha', 'dark', '181825 1e1e2e 45475a cdd6f4 7f849c a6e3a1 cba6f7 cba6f7 b4befe f9e2af f38ba8 f9e2af'),
  theme('rose-pine', 'Rosé Pine', 'dark', '191724 1f1d2e 403d52 e0def4 908caa 9ccfd8 c4a7e7 ebbcba 9ccfd8 f6c177 eb6f92 f6c177'),
  theme('rose-pine-dawn', 'Rosé Pine Dawn', 'light', 'faf4ed fffaf3 dfdad9 575279 797593 56949f 907aa9 b4637a 56949f ea9d34 b4637a ea9d34'),
  theme('gruvbox-dark', 'Gruvbox Dark', 'dark', '1d2021 282828 504945 ebdbb2 928374 b8bb26 fe8019 fabd2f 83a598 8ec07c fb4934 fabd2f'),
  theme('ivory', 'Ivory', 'light', 'f5f3ee faf9f5 e5e2da 2b2a27 77746c 438a67 d97757 2b2a27 5a5852 a4532f bf3b3b b8862b'),
  theme('pastel', 'Pastel', 'light', 'eeeadf f4f1e8 dedacb 3f4238 74776a 4f8a46 4f8a46 2f4a2a 6b7f5e a2553f c0553f b8862b'),
  theme('onedark', 'NvChad Onedark', 'dark', '1e222a 282c34 42464e abb2bf 737a86 98c379 61afef c882e7 a3b8ef e7c787 e06c75 e7c787')
]

export const HEX = /^#[0-9a-f]{6}$/i

/** A theme from imported JSON: `{ name, mode, colors }`. Colours left out come from the Silver theme of that mode. */
export function parseTheme(text: string): Theme {
  const t = JSON.parse(text) as { name?: unknown; mode?: unknown; colors?: Record<string, unknown> }
  if (typeof t?.name !== 'string' || !t.name.trim()) throw new Error('The theme needs a "name".')
  if (t.mode !== 'light' && t.mode !== 'dark') throw new Error('"mode" must be "light" or "dark".')
  if (!t.colors || typeof t.colors !== 'object') throw new Error('The theme needs "colors".')
  const colors = { ...PRESETS[t.mode === 'dark' ? 0 : 1].colors }
  for (const k of COLOR_KEYS) {
    const v = t.colors[k]
    if (v === undefined) continue
    if (typeof v !== 'string' || !HEX.test(v)) throw new Error(`"${k}" must be a colour like #1e222a.`)
    colors[k] = v.toLowerCase()
  }
  const name = t.name.trim().slice(0, 60)
  return { id: `custom:${name.toLowerCase()}`, name, mode: t.mode, colors }
}
