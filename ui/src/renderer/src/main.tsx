import '@mantine/core/styles.css'
import '@mantine/notifications/styles.css'
import '@xyflow/react/dist/style.css'
import 'katex/dist/katex.min.css'
import './styles.css'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initTelemetry } from './lib/telemetry'

void initTelemetry()

// the top bar leaves room for macOS's traffic lights; other systems have their own title bar
if (!/Mac/i.test(navigator.platform)) document.documentElement.classList.add('not-mac')

createRoot(document.getElementById('root')!).render(<App />)
