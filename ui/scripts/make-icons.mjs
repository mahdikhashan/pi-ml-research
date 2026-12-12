// Render build/icon-source.png (the app icon artwork, 1024 px square) into the app icons, resized in
// advance at every size the app needs:
//   build/icon.png   (512, rounded, standard margin: the window icon and the packaged resource)
//   build/icon.icns  (macOS Dock/dmg; 16 to 512 px, no 1024 px layer, to keep the app small)
//   src/renderer/public/icon-256.png (favicon, welcome, boot screen: rounded, no margin)
// macOS does not round an app icon for us (Electron apps ship a flat icns), so the shape is baked in like
// Apple's template: the artwork fills an 824 px rounded square centred on a 1024 px canvas (about 10 % margin
// on every side, corner radius 22.4 %), the size other Dock icons have.
// Run: node scripts/make-icons.mjs   (needs macOS `iconutil` for the .icns)
import { Resvg } from '@resvg/resvg-js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dataUri = `data:image/png;base64,${readFileSync(join(root, 'build', 'icon-source.png')).toString('base64')}`

// The artwork at `size` px, clipped to a rounded square of `body` px centred on the canvas (body = size: no margin).
const render = (size, margin = 0.1) => {
  const body = size * (1 - 2 * margin)
  const off = size * margin
  const r = body * 0.2237
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<clipPath id="c"><rect x="${off}" y="${off}" width="${body}" height="${body}" rx="${r}" ry="${r}"/></clipPath>` +
    `<image href="${dataUri}" x="${off}" y="${off}" width="${body}" height="${body}" preserveAspectRatio="xMidYMid slice" clip-path="url(#c)"/></svg>`
  return new Resvg(svg, { fitTo: { mode: 'width', value: size }, background: 'rgba(0,0,0,0)' }).render().asPng()
}

writeFileSync(join(root, 'build', 'icon.png'), render(512))
writeFileSync(join(root, 'src', 'renderer', 'public', 'icon-256.png'), render(256, 0))

const set = join(root, 'build', 'icon.iconset')
rmSync(set, { recursive: true, force: true })
mkdirSync(set)
for (const s of [16, 32, 128, 256, 512]) {
  writeFileSync(join(set, `icon_${s}x${s}.png`), render(s))
  if (s < 512) writeFileSync(join(set, `icon_${s}x${s}@2x.png`), render(s * 2)) // no 1024 px layer
}
execFileSync('iconutil', ['-c', 'icns', set, '-o', join(root, 'build', 'icon.icns')])
rmSync(set, { recursive: true, force: true })
console.log('wrote build/icon.png, build/icon.icns, src/renderer/public/icon-256.png (from build/icon-source.png)')
