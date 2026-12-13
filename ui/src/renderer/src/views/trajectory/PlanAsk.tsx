// An AIP procedure's `approve` step (a review's checks, a literature review's papers): the researcher accepts it or
// asks for a new one, with a note.
// Only this card can accept a plan; the agent's own answer to that step is refused by the backend.
import { Button, Group, List, Paper, Stack, Text, Textarea } from '@mantine/core'
import { useState } from 'react'
import { api } from '../../lib/api'
import { useStore } from '../../lib/store'
import type { ChatPart } from '../../lib/types'

export interface Plan { run: string; kind: 'checks' | 'papers'; items: string[] }

const WORDS = {
  checks: { title: 'Review plan', what: 'review plan', again: 'Plan the review again' },
  papers: { title: 'Literature review papers', what: 'paper set for the literature review', again: 'Propose the papers for the literature review again' }
}

/** The plan a tool call of this reply paused on, if it did. */
export function planOf(parts: ChatPart[]): (Plan & { call: string }) | null {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]
    if (p.kind !== 'tool' || !/(paper|literature)_review_(start|answer)$/.test(p.name) || !p.output) continue
    try {
      const out = JSON.parse(p.output)
      if (!out.run_id) continue // a refused answer: look at the call before it
      if (out.step !== 'approve') return null
      const state = out.tasks?.[0]?.state ?? {}
      const kind = state.proposed_papers ? 'papers' : 'checks'
      return { call: p.id, run: out.run_id, kind, items: (state[`proposed_${kind}`] ?? []).map((c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c))) }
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
  const [state, setState] = useState(() => decided()[plan.run])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const asking = open && !state
  const added = note.trim()
  const decide = (what: string) => { remember(plan.run, what); setState(what) }

  const words = WORDS[plan.kind]

  const accept = async () => {
    setBusy(true); setError('')
    try {
      const next = await api.post<{ error?: string; message?: string }>(`/api/r/${slug}/review/${plan.run}/plan`, { [plan.kind]: plan.items })
      if (next.error) throw new Error(next.message || next.error)
      decide('accepted')
      await send(`I accepted the ${words.what}. Carry on.${added ? `\n\nMy note: ${added}` : ''}`, { review_step: next })
    } catch (e) {
      setError(String((e as Error)?.message ?? e).slice(0, 300))
    } finally {
      setBusy(false)
    }
  }
  const again = async () => {
    decide('replanned')
    await send(`${words.again}${added ? `: ${added}` : '.'}`)
  }

  return (
    <Paper withBorder radius="md" p="sm" mt={8}>
      <Stack gap={6}>
        <Text size="sm" fw={600}>{words.title}{state ? ` · ${state}` : ''}</Text>
        <List type="ordered" size="sm" spacing={4}>
          {plan.items.map((c, i) => <List.Item key={i}>{c}</List.Item>)}
        </List>
        {asking && (
          <>
            <Textarea size="xs" autosize minRows={2} maxRows={6} value={note} onChange={(e) => setNote(e.currentTarget.value)}
              placeholder="Your input: something to take into account, or what a new plan should change" aria-label="Your input on the plan" />
            <Group gap="xs">
              <Button size="xs" loading={busy} disabled={!plan.items.length} onClick={() => void accept()}>{plan.kind === 'papers' ? 'Accept papers' : 'Accept plan'}</Button>
              <Button size="xs" variant="default" disabled={busy} onClick={() => void again()}>Replan</Button>
            </Group>
          </>
        )}
        {error && <Text size="xs" c="red">{error}</Text>}
      </Stack>
    </Paper>
  )
}
