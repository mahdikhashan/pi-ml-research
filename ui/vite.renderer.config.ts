// Renderer-only dev server for working on the UI in a normal browser:
//   (backend) pi-ml-research serve --port 8765   then   npx vite --config vite.renderer.config.ts
//   open http://localhost:5173/?api=http://127.0.0.1:8765
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({ root: resolve(__dirname, 'src/renderer'), plugins: [react()], server: { port: 5173 } })
