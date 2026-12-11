// Cards the guided review (Review mode) puts in the chat feed. They are tool calls drawn as cards:
//   quiz            a question with options, a confidence slider and a thinking box (answered here)
//   probe_done      the edge report: what the researcher can reason from and where it runs out
//   plan_set        the lesson map, with Start and Change
//   offer_mode_switch   a button that switches Review and Research (never done by the chat itself)
// Each card is read from the tool call's input (and, for a quiz, its output), so a reloaded chat shows them too.
import { Badge, Button, Group, Radio, Slider, Stack, Text, Textarea } from '@mantine/core'
import { useMemo, useState } from 'react'
import { api } from '../../lib/api'
import { sendChat, useStore } from '../../lib/store'
import type { ChatPart, LearnerState } from '../../lib/types'
import { Icon } from '../../components/Icon'
import { askChat } from '../../components/PaperDrawer'

type ToolPart = Extract<ChatPart, { kind: 'tool' }>

export const REVIEW_CARDS = new Set(['quiz', 'probe_done', 'plan_set', 'offer_mode_switch'])

/** How a node's state is shown (graph marks, strands, the plan). */
export const STATE_STYLE: Record<LearnerState, { label: string; color: string; glyph: string }> = {
  held: { label: 'held', color: 'teal', glyph: '✓' },
  edge: { label: 'at your edge', color: 'yellow', glyph: '◐' },
  not_yet: { label: 'not yet', color: 'orange', glyph: '○' },
  not_tested: { label: 'not tested', color: 'gray', glyph: '·' }
}

function parse(output?: string): any {
  try {
    return output ? JSON.parse(output) : null
  } catch {
    return null
  }
}

export function ReviewCard({ t }: { t: ToolPart }) {
  if (t.name === 'quiz') return <QuizCard t={t} />
  if (t.name === 'probe_done') return <EdgeReportCard t={t} />
  if (t.name === 'plan_set') return <PlanCard t={t} />
  return <ModeOfferCard t={t} />
}

/** The options in a fixed shuffled order per question (seeded by the tool call id), so the right answer is not always first.
 * The answer sent back is the index in the agent's original order. */
function shuffled(n: number, seed: string): number[] {
  let h = 2166136261
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  const rnd = () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0) / 4294967296
  const order = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]] }
  return order
}

const ROLE_LABEL: Record<string, string> = { probe: 'Question', predict: 'Predict', check: 'Check your understanding' }

function QuizCard({ t }: { t: ToolPart }) {
  const slug = useStore((s) => s.slug)
  const q = t.input ?? {}
  const options: string[] = Array.isArray(q.options) ? q.options : []
  const order = useMemo(() => shuffled(options.length, t.id), [options.length, t.id])
  const [picked, setPicked] = useState<string | null>(null)
  const [confidence, setConfidence] = useState(50)
  const [thinking, setThinking] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const result = t.done ? parse(t.output) : null
  const submit = async (extra: { dont_know?: boolean; skipped?: boolean } = {}) => {
    setSending(true); setError('')
    try {
      await api.post(`/api/r/${slug}/quiz/${encodeURIComponent(t.id)}/answer`, {
        picked: extra.dont_know || extra.skipped || picked === null ? null : Number(picked),
        confidence: extra.skipped ? null : confidence, thinking: thinking.trim(), dont_know: !!extra.dont_know, skipped: !!extra.skipped
      })
    } catch (e) {
      setError(String((e as Error)?.message ?? e))
      setSending(false)
    }
  }
  return (
    <div className="review-card quiz">
      <Group gap={6} mb={4}>
        <Badge size="xs" variant="light" color={q.role === 'check' ? 'teal' : q.role === 'predict' ? 'violet' : 'blue'} tt="none">{ROLE_LABEL[q.role] ?? 'Question'}</Badge>
      </Group>
      <Text size="sm" fw={500} mb={8} style={{ whiteSpace: 'pre-wrap' }}>{q.question}</Text>
      {!t.done ? (
        <Stack gap={8}>
          <Radio.Group value={picked} onChange={setPicked}>
            <Stack gap={6}>
              {order.map((i) => <Radio key={i} value={String(i)} label={options[i]} size="xs" />)}
            </Stack>
          </Radio.Group>
          <div>
            <Text size="xs" c="dimmed">How sure are you? {confidence}% <Text span size="xs" c="dimmed">(50 is a coin flip)</Text></Text>
            <Slider size="xs" min={0} max={100} step={5} value={confidence} onChange={setConfidence} label={null} />
          </div>
          <Textarea size="xs" autosize minRows={2} placeholder="Think out loud: why this one, what are you unsure about?" value={thinking}
            onChange={(e) => setThinking(e.currentTarget.value)} />
          {error && <Text size="xs" c="red">{error}</Text>}
          <Group gap={6}>
            <Button size="compact-sm" loading={sending} disabled={picked === null} onClick={() => submit()}>Answer</Button>
            <Button size="compact-sm" variant="default" disabled={sending} onClick={() => submit({ dont_know: true })}>I don't know</Button>
            <Button size="compact-sm" variant="subtle" color="gray" disabled={sending} onClick={() => submit({ skipped: true })}>Skip</Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap={4}>
          {order.map((i) => {
            const o = options[i]
            const mine = result?.picked === i
            const right = typeof q.correct === 'number' && q.correct === i
            return (
              <Text key={i} size="xs" c={right ? 'teal' : mine ? undefined : 'dimmed'} fw={mine ? 600 : 400}>
                {mine ? '● ' : '○ '}{o}{right ? '  ✓ correct' : ''}
              </Text>
            )
          })}
          <Text size="xs" c="dimmed">
            {result?.skipped ? 'Skipped.' : result?.dont_know ? "You said you don't know." : result ? `${result.confidence ?? '–'}% sure${result.verdict && result.verdict !== 'ungraded' ? ` · ${result.verdict}` : ''}` : t.is_error ? 'The question was not answered.' : ''}
          </Text>
          {result?.thinking && <Text size="xs" c="dimmed" fs="italic">“{result.thinking}”</Text>}
          {q.explanation && result && !result.skipped && <Text size="xs">{q.explanation}</Text>}
        </Stack>
      )}
    </div>
  )
}

function EdgeReportCard({ t }: { t: ToolPart }) {
  const q = t.input ?? {}
  const strands: { label: string; state: LearnerState; can_reason_from?: string; ran_out_at?: string }[] = Array.isArray(q.strands) ? q.strands : []
  return (
    <div className="review-card">
      <Group gap={6} mb={4}><Icon name="learn" size={14} /><Text size="sm" fw={600}>Where your understanding ends</Text></Group>
      {q.goal && <Text size="xs" c="dimmed" mb={6}>Goal: {q.goal}</Text>}
      {q.summary && <Text size="sm" mb={8}>{q.summary}</Text>}
      <Stack gap={6}>
        {strands.map((s, i) => {
          const st = STATE_STYLE[s.state] ?? STATE_STYLE.not_tested
          return (
            <div key={i}>
              <Group gap={6} wrap="nowrap"><Badge size="xs" variant="light" color={st.color} tt="none">{st.glyph} {st.label}</Badge><Text size="xs" fw={500}>{s.label}</Text></Group>
              {s.can_reason_from && <Text size="xs" c="dimmed" ml={4}>You can reason from: {s.can_reason_from}</Text>}
              {s.ran_out_at && <Text size="xs" c="dimmed" ml={4}>Your reasoning ran out at: {s.ran_out_at}</Text>}
            </div>
          )
        })}
      </Stack>
    </div>
  )
}

function PlanCard({ t }: { t: ToolPart }) {
  const slug = useStore((s) => s.slug)
  const learner = useStore((s) => s.learner)
  const busy = useStore((s) => s.chat.busy)
  const q = t.input ?? {}
  const nodes: { id: string; title: string; node_id?: string; requires?: string[] }[] = Array.isArray(q.nodes) ? q.nodes : []
  const title = (id: string) => nodes.find((n) => n.id === id)?.title ?? id
  const confirmed = !!learner?.plan?.confirmed && learner.plan.goal === q.goal && learner.plan.nodes.length === nodes.length
  const graphIds = nodes.map((n) => n.node_id).filter((x): x is string => !!x)
  const start = async () => {
    await api.post(`/api/r/${slug}/learner/plan/confirm`)
    await sendChat('The plan looks good. Start with the first step.')
  }
  return (
    <div className="review-card">
      <Group gap={6} mb={4}><Icon name="plan" size={14} /><Text size="sm" fw={600}>Plan: {q.goal}</Text></Group>
      {q.approach && <Text size="sm" mb={8}>{q.approach}</Text>}
      <Stack gap={3} mb={8}>
        {nodes.map((n, i) => {
          const st = learner?.nodes[n.node_id || n.id]?.state
          const style = st ? STATE_STYLE[st] : null
          return (
            <Text key={n.id} size="xs">
              <Text span c="dimmed">{i + 1}. </Text>{style ? `${style.glyph} ` : ''}{n.title}
              {!!n.requires?.length && <Text span c="dimmed"> ← {n.requires.map(title).join(', ')}</Text>}
            </Text>
          )
        })}
      </Stack>
      <Group gap={6}>
        {confirmed ? <Badge size="sm" variant="light" color="teal" tt="none">Plan confirmed</Badge> : (
          <>
            <Button size="compact-sm" disabled={busy} onClick={start}>Start</Button>
            <Button size="compact-sm" variant="default" disabled={busy} onClick={() => askChat('I would like to change the plan: ')}>Change the plan…</Button>
          </>
        )}
        {graphIds.length > 0 && <Button size="compact-sm" variant="subtle" color="gray" onClick={() => useStore.getState().showLineage(graphIds, 1, 'both')}>Show on the graph</Button>}
      </Group>
    </div>
  )
}

function ModeOfferCard({ t }: { t: ToolPart }) {
  const mode = useStore((s) => s.chatMode)
  const [dismissed, setDismissed] = useState(false)
  const to: 'research' | 'review' = t.input?.to === 'review' ? 'review' : 'research'
  const label = to === 'research' ? 'Research' : 'Review'
  if (mode === to) return <div className="review-card slim"><Text size="xs" c="dimmed">Switched to {label} mode.</Text></div>
  if (dismissed) return null
  return (
    <div className="review-card">
      <Text size="sm" mb={6}>{t.input?.reason}</Text>
      <Group gap={6}>
        <Button size="compact-sm" leftSection={<Icon name={to === 'research' ? 'opportunity' : 'learn'} size={13} />} onClick={() => useStore.getState().set({ chatMode: to })}>Switch to {label}</Button>
        <Button size="compact-sm" variant="subtle" color="gray" onClick={() => setDismissed(true)}>Not now</Button>
      </Group>
    </div>
  )
}
