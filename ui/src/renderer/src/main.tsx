import '@mantine/core/styles.css'
import '@mantine/notifications/styles.css'
import '@xyflow/react/dist/style.css'
import './styles.css'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initTelemetry } from './lib/telemetry'

void initTelemetry()

createRoot(document.getElementById('root')!).render(<App />)
