// Render build/icon-source.png (the app icon artwork, 1024 px square) into the app icons, resized in
// advance at every size the app needs: build/icon.png (1024, window + packaged resource), build/icon.icns
// (macOS Dock/dmg, full-bleed — macOS applies the squircle mask itself) and
// src/renderer/public/icon-256.png (favicon, top bar, welcome, boot screen).
// Run: node scripts/make-icons.mjs   (needs macOS `iconutil` for the .icns)
import { Resvg } from '@resvg/resvg-js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dataUri = `data:image/png;base64,${readFileSync(join(root, 'build', 'icon-source.png')).toString('base64')}`

// Downscale the source to `size` px, full-bleed square.
const render = (size) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<image href="${dataUri}" x="0" y="0" width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice"/></svg>`
  return new Resvg(svg, { fitTo: { mode: 'width', value: size }, background: 'rgba(0,0,0,0)' }).render().asPng()
}

writeFileSync(join(root, 'build', 'icon.png'), render(1024))
writeFileSync(join(root, 'src', 'renderer', 'public', 'icon-256.png'), render(256))

const set = join(root, 'build', 'icon.iconset')
rmSync(set, { recursive: true, force: true })
mkdirSync(set)
for (const s of [16, 32, 128, 256, 512]) {
  writeFileSync(join(set, `icon_${s}x${s}.png`), render(s))
  writeFileSync(join(set, `icon_${s}x${s}@2x.png`), render(s * 2))
}
execFileSync('iconutil', ['-c', 'icns', set, '-o', join(root, 'build', 'icon.icns')])
rmSync(set, { recursive: true, force: true })
console.log('wrote build/icon.png, build/icon.icns, src/renderer/public/icon-256.png (from build/icon-source.png)')
