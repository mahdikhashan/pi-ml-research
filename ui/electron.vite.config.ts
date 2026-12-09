import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { sentryVitePlugin } from '@sentry/vite-plugin'

// Source maps for Sentry (issue #50): uploaded for the main process and the renderer when a build has
// SENTRY_AUTH_TOKEN (CI release builds), then deleted so they are not shipped. The release name matches
// the one the app reports (src/main/telemetry.ts): pi-ml-research@<version>.
const version = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')).version
const upload = Boolean(process.env.SENTRY_AUTH_TOKEN)
const sentry = () =>
  upload
    ? [
        sentryVitePlugin({
          org: process.env.SENTRY_ORG || 'pi-ml-research',
          project: process.env.SENTRY_PROJECT || 'pi-ml-research-electron',
          authToken: process.env.SENTRY_AUTH_TOKEN,
          release: { name: `pi-ml-research@${version}` },
          sourcemaps: { filesToDeleteAfterUpload: ['**/*.map'] },
          telemetry: false
        })
      ]
    : []
const sourcemap = upload ? 'hidden' : false

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin(), ...sentry()], build: { sourcemap } },
  preload: { plugins: [externalizeDepsPlugin()] },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: { sourcemap, rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } },
    plugins: [react(), ...sentry()]
  }
})
