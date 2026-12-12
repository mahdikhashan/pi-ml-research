// A reply that failed or was stopped, said in words: what happened, what to do, and the raw message on request.
import { Button, Group, Text } from '@mantine/core'
import { useState } from 'react'
import { useStore } from '../lib/store'
import { Icon } from './Icon'

interface Explained { title: string; hint?: string; tone: 'stopped' | 'error'; settings?: 'providers' | 'agent' }

/** Plain words for the errors the chat sees most; anything else keeps its own first line as the hint. */
export function explain(message: string): Explained {
  const m = message.toLowerCase()
  if (/force-stopped|^stopped\.?$|request (was )?aborted|client aborted|cancelled by user/.test(m)) return { title: 'You stopped this reply', tone: 'stopped' }
  if (/empty reply/.test(m)) return { title: 'The model gave no answer', hint: 'It produced only its reasoning. Try again, or pick another model in the message box: small and free models often fail when they need to use tools.', tone: 'error', settings: 'agent' }
  if (/rate.?limit|429|quota|overloaded|529/.test(m)) return { title: 'The model is busy or out of quota', hint: 'Wait a moment and try again, or pick another model in the message box.', tone: 'error' }
  if (/401|403|unauthorized|forbidden|api key|not logged in|sign.?in|authentication|credential/.test(m)) return { title: 'The model provider refused the request', hint: 'Check the sign-in or API key for this provider.', tone: 'error', settings: 'providers' }
  if (/unknown model|is not available|no such model|model not found/.test(m)) return { title: 'This model is not available', hint: 'Pick another model in the message box or in Settings.', tone: 'error', settings: 'agent' }
  if (/timeout|timed out|deadline/.test(m)) return { title: 'The model took too long', hint: 'Try again, or ask for a smaller step.', tone: 'error' }
  if (/unavailable|econnrefused|econnreset|network|fetch failed|goaway/.test(m)) return { title: 'Could not reach the model', hint: 'Check your connection, then try again. If it keeps failing, restart the app.', tone: 'error' }
  if (/still answering/.test(m)) return { title: 'This chat is still answering', hint: 'Stop it, or wait for it to finish.', tone: 'error' }
  if (/context (length|window)|too many tokens|prompt is too long/.test(m)) return { title: 'The conversation is too long for this model', hint: 'Start a new chat (a new branch starts one), or pick a model with a larger context.', tone: 'error' }
  return { title: 'The reply failed', hint: firstLine(message), tone: 'error' }
}

export const firstLine = (s: string, max = 160): string => {
  const line = s.replace(/^error:\s*/i, '').split('\n')[0].trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

export function ChatError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const [open, setOpen] = useState(false)
  const e = explain(message)
  const details = e.hint !== firstLine(message) || firstLine(message) !== message.trim()
  return (
    <div className={`chat-error ${e.tone}`} role={e.tone === 'error' ? 'alert' : 'status'}>
      <Icon name={e.tone === 'error' ? 'disputed' : 'stop'} size={14} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <Text size="sm" fw={600}>{e.title}</Text>
        {e.hint && <Text size="xs" c="dimmed">{e.hint}</Text>}
        {open && <pre className="chat-tool-args" style={{ margin: '6px 0 0' }}>{message}</pre>}
        {(onRetry || e.settings || (details && e.tone === 'error')) && (
          <Group gap="xs" mt={6}>
            {onRetry && <Button size="compact-xs" variant="light" color="gray" leftSection={<Icon name="refresh" size={12} />} onClick={onRetry}>Try again</Button>}
            {e.settings && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => useStore.getState().set({ settingsSection: e.settings! })}>Open settings</Button>}
            {details && e.tone === 'error' && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setOpen((o) => !o)}>{open ? 'Hide details' : 'Details'}</Button>}
          </Group>
        )}
      </div>
    </div>
  )
}
