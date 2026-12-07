// Render build/icon.svg into the app icons: build/icon.png (1024, full-bleed, for the window and docs)
// and build/icon.icns (macOS, art on the 824/1024 grid so it matches other Dock icons).
// Run: node scripts/make-icons.mjs   (needs macOS `iconutil` for the .icns)
import { Resvg } from '@resvg/resvg-js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const svg = readFileSync(join(root, 'build', 'icon.svg'), 'utf8')

const render = (size, art = size) => {
  // Draw the art at `art` px, centred on a transparent `size` px canvas.
  const pad = (size - art) / 2
  const inner = svg.replace(/<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
  const wrapped = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<svg x="${pad}" y="${pad}" width="${art}" height="${art}" viewBox="0 0 720 720" fill="none">${inner}</svg></svg>`
  return new Resvg(wrapped, { fitTo: { mode: 'width', value: size }, background: 'rgba(0,0,0,0)' }).render().asPng()
}

writeFileSync(join(root, 'build', 'icon.png'), render(1024))
writeFileSync(join(root, 'src', 'renderer', 'public', 'icon-256.png'), render(256))

const set = join(root, 'build', 'icon.iconset')
rmSync(set, { recursive: true, force: true })
mkdirSync(set)
for (const s of [16, 32, 128, 256, 512]) {
  writeFileSync(join(set, `icon_${s}x${s}.png`), render(s, Math.round(s * 0.805)))
  writeFileSync(join(set, `icon_${s}x${s}@2x.png`), render(s * 2, Math.round(s * 2 * 0.805)))
}
execFileSync('iconutil', ['-c', 'icns', set, '-o', join(root, 'build', 'icon.icns')])
rmSync(set, { recursive: true, force: true })
console.log('wrote build/icon.png, build/icon.icns, src/renderer/public/icon-256.png')
