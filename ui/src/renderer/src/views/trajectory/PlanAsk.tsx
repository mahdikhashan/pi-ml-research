// The review plan (an AIP procedure's `approve` step): the researcher accepts it, edits it or asks for a new one.
// Only this card can accept a plan; the agent's own answer to that step is refused by the backend.
import { ActionIcon, Button, Checkbox, Group, Paper, Stack, Text, TextInput } from '@mantine/core'
import { useState } from 'react'
import { api } from '../../lib/api'
import { useStore } from '../../lib/store'
import type { ChatPart } from '../../lib/types'
import { Icon } from '../../components/Icon'

export interface Plan { run: string; checks: string[] }

/** The plan a tool call of this reply paused on, if it did. */
export function planOf(parts: ChatPart[]): (Plan & { call: string }) | null {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]
    if (p.kind !== 'tool' || !p.name.endsWith('paper_review_start') && !p.name.endsWith('paper_review_answer') || !p.output) continue
    try {
      const out = JSON.parse(p.output)
      if (!out.run_id) continue // a refused answer: look at the call before it
      if (out.step !== 'approve') return null
      return { call: p.id, run: out.run_id, checks: (out.tasks?.[0]?.state?.proposed_checks ?? []).map((c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c))) }
    } catch {
      continue // an error message, not a pause
    }
  }
  return null
}

const KEY = 'pmr.reviewPlans'
const decided = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') } catch { return {} } }
const remember = (run: string, what: string) => localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...Object.entries(decided()).slice(-99), [run, what]])))

export function PlanAsk({ plan, open, send }: {
  plan: Plan
  /** Still the last reply: an older plan is shown, not asked. */
  open: boolean
  send: (text: string, extra?: Record<string, unknown>) => Promise<void>
}) {
  const slug = useStore((s) => s.slug)
  const [items, setItems] = useState(() => plan.checks.map((text, id) => ({ id, text, on: true })))
  const [state, setState] = useState(() => decided()[plan.run])
  const [replan, setReplan] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const asking = open && !state
  const chosen = items.filter((c) => c.on && c.text.trim())
  const decide = (what: string) => { remember(plan.run, what); setState(what) }

  const accept = async () => {
    setBusy(true); setError('')
    try {
      const next = await api.post<{ error?: string; message?: string }>(`/api/r/${slug}/review/${plan.run}/plan`, { checks: chosen.map((c) => c.text) })
      if (next.error) throw new Error(next.message || next.error)
      decide('accepted')
      await send(`I accepted the review plan (${chosen.length} checks). Carry on.`, { review_step: next })
    } catch (e) {
      setError(String((e as Error)?.message ?? e).slice(0, 300))
    } finally {
      setBusy(false)
    }
  }
  const again = async () => {
    decide('replanned')
    await send(`Plan the review again${replan?.trim() ? `: ${replan.trim()}` : '.'}`)
  }

  return (
    <Paper withBorder radius="md" p="sm" mt={8}>
      <Stack gap={6}>
        <Text size="sm" fw={600}>Review plan{state ? ` · ${state}` : ''}</Text>
        {items.map((c, i) => (
          <Group key={c.id} gap={8} wrap="nowrap">
            <Checkbox size="xs" checked={c.on} disabled={!asking} aria-label={`Check ${i + 1}`}
              onChange={(e) => { const on = e.currentTarget.checked; setItems((all) => all.map((x) => (x.id === c.id ? { ...x, on } : x))) }} />
            {asking ? (
              <TextInput size="xs" style={{ flex: 1 }} value={c.text} title={c.text} aria-label={`Text of check ${i + 1}`}
                onChange={(e) => { const text = e.currentTarget.value; setItems((all) => all.map((x) => (x.id === c.id ? { ...x, text } : x))) }} />
            ) : <Text size="sm" td={c.on ? undefined : 'line-through'}>{c.text}</Text>}
          </Group>
        ))}
        {asking && (
          <>
            <Group gap={4}>
              <Button size="compact-xs" variant="subtle" color="gray" leftSection={<Icon name="add" size={12} />}
                onClick={() => setItems((all) => [...all, { id: all.length, text: '', on: true }])}>Add a check</Button>
            </Group>
            {replan !== null && (
              <Group gap={4} wrap="nowrap">
                <TextInput size="xs" style={{ flex: 1 }} autoFocus placeholder="What should the new plan do differently?" value={replan}
                  onChange={(e) => setReplan(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') void again() }} aria-label="What to change" />
                <Button size="xs" variant="default" onClick={() => void again()}>Send</Button>
                <ActionIcon variant="subtle" color="gray" onClick={() => setReplan(null)} aria-label="Cancel replan"><Icon name="close" size={12} /></ActionIcon>
              </Group>
            )}
            <Group gap="xs">
              <Button size="xs" loading={busy} disabled={!chosen.length} onClick={() => void accept()}>Accept plan ({chosen.length})</Button>
              <Button size="xs" variant="default" disabled={busy || replan !== null} onClick={() => setReplan('')}>Replan</Button>
            </Group>
          </>
        )}
        {error && <Text size="xs" c="red">{error}</Text>}
      </Stack>
    </Paper>
  )
}
