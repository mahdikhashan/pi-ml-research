// An AIP procedure's `approve` step (a review's checks, a literature review's papers, ...): the researcher accepts it or
// asks for a new one, with a note.
// Only this card can accept a plan; the agent's own answer to that step is refused by the backend.
import { Button, Group, List, Paper, Stack, Text, Textarea } from '@mantine/core'
import { useState } from 'react'
import { api } from '../../lib/api'
import { useStore } from '../../lib/store'
import type { ChatPart } from '../../lib/types'
import { judgeWaitOf } from './JudgeAsk'

const WORDS = {
  checks: { title: 'Review plan', accept: 'Accept plan', what: 'review plan', again: 'Plan the review again' },
  papers: { title: 'Literature review papers', accept: 'Accept papers', what: 'paper set for the literature review', again: 'Propose the papers for the literature review again' },
  cells: { title: 'Gap cells to check', accept: 'Accept cells', what: 'gap cells', again: 'Pick the gap cells again' },
  points: { title: 'Contested points', accept: 'Accept points', what: 'contested points', again: 'Find the contested points again' },
  selection: { title: 'Results to compare', accept: 'Accept selection', what: 'comparison selection', again: 'Pick what to compare again' },
  claims: { title: 'Claimed contributions', accept: 'Accept claims', what: 'claimed contributions', again: 'List the claimed contributions again' },
  experiments: { title: 'Experiments to audit', accept: 'Accept experiments', what: 'experiments to audit', again: 'List the experiments again' },
  targets: { title: 'Results to reproduce', accept: 'Accept targets', what: 'results to reproduce', again: 'List the results to reproduce again' },
  statements: { title: 'Citations to check', accept: 'Accept citations', what: 'citations to check', again: 'Pick the citations to check again' }
}
export interface Plan { run: string; kind: keyof typeof WORDS; items: string[] }

/** What the reply shows when it waits on a plan or judge card: whatever the agent wrote after pausing is left out. */
export function cardOnly(parts: ChatPart[]): ChatPart[] {
  const call = planOf(parts)?.call ?? judgeWaitOf(parts)?.call
  if (!call) return parts
  const at = parts.findIndex((p) => p.kind === 'tool' && p.id === call)
  return parts.filter((p, i) => i < at || p.kind !== 'text')
}

/** The plan a tool call of this reply paused on, if it did. */
export function planOf(parts: ChatPart[]): (Plan & { call: string }) | null {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]
    if (p.kind !== 'tool' || !/(paper_review|procedure)_(start|answer)$/.test(p.name) || !p.output) continue
    try {
      const out = JSON.parse(p.output)
      if (!out.run_id) continue // a refused answer: look at the call before it
      if (out.step !== 'approve') return null
      const state = out.tasks?.[0]?.state ?? {}
      const kind = (Object.keys(WORDS) as Plan['kind'][]).find((k) => state[`proposed_${k}`]) ?? 'checks'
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
              <Button size="xs" loading={busy} disabled={!plan.items.length} onClick={() => void accept()}>{words.accept}</Button>
              <Button size="xs" variant="default" disabled={busy} onClick={() => void again()}>Replan</Button>
            </Group>
          </>
        )}
        {error && <Text size="xs" c="red">{error}</Text>}
      </Stack>
    </Paper>
  )
}
