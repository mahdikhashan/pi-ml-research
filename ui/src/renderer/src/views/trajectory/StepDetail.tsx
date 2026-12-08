// Bottom pane of the Trajectory view: the selected step (Step / Changes / Snapshot), like a git client's
// commit pane. Step: summary, refs that focus their node, links with basis badges, comments and likes.
import { Anchor, Badge, Button, Divider, Group, Loader, ScrollArea, Stack, Table, Tabs, Text } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import { Annotations } from '../../components/Annotations'
import { api, enc } from '../../lib/api'
import { useStore } from '../../lib/store'
import { BASIS_COLOR, KIND_ICON, KIND_LABEL, branchColors, fullTime, shortId } from '../../lib/trajectory'
import type { Snapshot, StepDetail as Detail } from '../../lib/types'
import { Icon } from '../../components/Icon'

export function StepDetail({ stepId }: { stepId: string | null }) {
  const slug = useStore((s) => s.slug)
  const t = useStore((s) => s.trajectory)
  const [tab, setTab] = useState<string>('step')
  const [d, setD] = useState<Detail | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    setErr('')
    if (!slug || !stepId) return setD(null)
    let live = true
    api.get<Detail>(`/api/r/${slug}/steps/${enc(stepId)}`).then((r) => live && setD(r), (e) => live && (setD(null), setErr(String(e?.message ?? e))))
    return () => { live = false }
  }, [slug, stepId, t])
  const step = t?.steps.find((x) => x.id === stepId)
  if (!stepId || !step) return <div className="detail-empty"><Text size="sm" c="dimmed">Select a step to see what it changed.</Text></div>
  const colors = branchColors(t)
  return (
    <div className="step-detail">
      <Tabs value={tab} onChange={(v) => setTab(v || 'step')} variant="pills" radius="sm" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <Group gap={8} px="sm" py={6} wrap="nowrap" style={{ borderBottom: '1px solid var(--pmr-border)' }}>
          <Tabs.List style={{ flexShrink: 0 }}>
            <Tabs.Tab value="step">Step</Tabs.Tab>
            <Tabs.Tab value="changes">Changes</Tabs.Tab>
            <Tabs.Tab value="snapshot">Snapshot</Tabs.Tab>
          </Tabs.List>
          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>{step.author}</Text>
          <Text size="xs" ff="monospace" c="dimmed" style={{ flexShrink: 0 }}>{shortId(step.id)}</Text>
          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>{fullTime(step.at)}</Text>
          <Text size="sm" fw={600} truncate style={{ minWidth: 0 }}>{step.title}</Text>
        </Group>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div style={{ padding: '10px 14px 16px' }}>
            {err && <Text size="xs" c="red" mb={6}>{err}</Text>}
            <Tabs.Panel value="step">
              <StepTab d={d} stepId={stepId} color={colors[step.branch]} />
            </Tabs.Panel>
            <Tabs.Panel value="changes">{!d ? <Loader size="xs" /> : <Changes d={d} />}</Tabs.Panel>
            <Tabs.Panel value="snapshot"><SnapshotTab stepId={stepId} /></Tabs.Panel>
          </div>
        </ScrollArea>
      </Tabs>
    </div>
  )
}

function useLabel(d: Detail | null) {
  const papers = useStore((s) => s.papers)
  const nodes = useStore((s) => s.nodes)
  const questions = useStore((s) => s.questions)
  return useMemo(() => {
    const extra = new Map<string, string>()
    if (d) {
      for (const x of [...d.diff.papers_added, ...d.diff.papers_removed, ...d.diff.opportunities_added]) extra.set(x.id, x.title)
      for (const x of [...d.diff.methods_added, ...d.diff.methods_removed, ...d.diff.questions_added]) extra.set(x.id, x.label)
    }
    return (id: string) => papers[id]?.title || nodes[id]?.label || questions.find((q) => q.id === id)?.label || extra.get(id) || id
  }, [d, papers, nodes, questions])
}

/** Opens a referenced item: papers and questions in the Explorer, methods and other nodes in the Graph. */
export function openRef(type: 'papers' | 'methods' | 'questions' | 'opportunities' | 'node', id: string) {
  const s = useStore.getState()
  if (type === 'papers') s.set({ view: 'explorer', tab: 'papers', focused: id, selection: [id] })
  else if (type === 'questions') s.set({ view: 'explorer', tab: 'questions', focusedQuestion: id.replace(/^q:/, '') })
  else if (type === 'opportunities') s.set({ view: 'explorer', tab: 'opportunities' })
  else { s.showLineage([id], 1, 'both'); s.set({ lineageTab: 'graph' }) }
}

function StepTab({ d, stepId, color }: { d: Detail | null; stepId: string; color?: string }) {
  const t = useStore((s) => s.trajectory)
  const selectStep = useStore((s) => s.selectStep)
  const label = useLabel(d)
  const step = t?.steps.find((x) => x.id === stepId)!
  const heads = t?.branches.filter((b) => b.head === stepId) ?? []
  const refs = step.refs
  const p = step.payload || {}
  return (
    <Stack gap={10}>
      <Group gap={6}>
        <Badge variant="light" color="gray" tt="none" leftSection={<Icon name={KIND_ICON[step.kind] ?? 'note'} size={12} />}>{KIND_LABEL[step.kind] ?? step.kind}</Badge>
        <Badge variant="outline" color="gray" tt="none" leftSection={<span className="dot" style={{ background: color }} />}>{step.branch}</Badge>
        {step.status === 'verified' && <Badge color="teal" variant="light" leftSection={<Icon name="verified" size={12} />}>verified</Badge>}
        {step.status === 'disputed' && <Badge color="red" variant="light" leftSection={<Icon name="disputed" size={12} />}>disputed</Badge>}
        {step.parents.length > 0 && <Text size="xs" c="dimmed">parent{step.parents.length > 1 ? 's' : ''} {step.parents.map((x, i) => (
          <span key={x}>{i > 0 && ', '}<Anchor size="xs" ff="monospace" onClick={() => selectStep(x)}>{shortId(x)}</Anchor></span>
        ))}</Text>}
      </Group>
      {(p.question || p.description || p.formalization) && (
        <Stack gap={4}>
          {p.question && <Text size="sm">{p.question}</Text>}
          {p.description && <Text size="sm">{p.description}</Text>}
          {p.formalization && <pre className="formalization">{p.formalization}</pre>}
        </Stack>
      )}
      {(['papers', 'methods', 'questions', 'opportunities'] as const).filter((k) => refs?.[k]?.length).map((k) => (
        <Group key={k} gap={6} align="flex-start" wrap="nowrap">
          <Text size="xs" c="dimmed" w={86} style={{ flexShrink: 0, textTransform: 'capitalize' }}>{k}</Text>
          <Group gap={4}>
            {refs[k].map((id) => <Badge key={id} variant="default" tt="none" style={{ cursor: 'pointer', maxWidth: 420 }} onClick={() => openRef(k, id)} title={id}>{label(id)}</Badge>)}
          </Group>
        </Group>
      ))}
      {d && d.links.length > 0 && (
        <>
          <Divider label="Links" labelPosition="left" />
          <Table withRowBorders={false} verticalSpacing={2} fz="xs">
            <Table.Tbody>
              {d.links.slice(0, 80).map((l, i) => (
                <Table.Tr key={i}>
                  <Table.Td style={{ maxWidth: 260 }}><Anchor size="xs" onClick={() => openRef('node', l.src)} lineClamp={1}>{label(l.src)}</Anchor></Table.Td>
                  <Table.Td c="dimmed" style={{ whiteSpace: 'nowrap' }}>{l.kind.replace('_', ' ')} →</Table.Td>
                  <Table.Td style={{ maxWidth: 260 }}><Anchor size="xs" onClick={() => openRef('node', l.dst)} lineClamp={1}>{label(l.dst)}</Anchor></Table.Td>
                  <Table.Td><Badge size="xs" variant="light" color={BASIS_COLOR[l.basis] ?? 'gray'}>{l.basis}</Badge></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          {d.links.length > 80 && <Text size="xs" c="dimmed">{d.links.length - 80} more links</Text>}
        </>
      )}
      {heads.map((b) => (
        <Stack key={b.name} gap={6}>
          <Divider label={<span>Branch <b>{b.name}</b>{b.title ? ` — ${b.title}` : ''}</span>} labelPosition="left" />
          <Annotations type="branch" id={b.name} />
        </Stack>
      ))}
      <Divider label="This step" labelPosition="left" />
      <Annotations type="step" id={stepId} />
    </Stack>
  )
}

function Changes({ d }: { d: Detail }) {
  const rows: { sign: '+' | '−'; type: 'papers' | 'methods' | 'questions' | 'opportunities'; id: string; text: string }[] = [
    ...d.diff.papers_added.map((x) => ({ sign: '+' as const, type: 'papers' as const, id: x.id, text: x.title })),
    ...d.diff.papers_removed.map((x) => ({ sign: '−' as const, type: 'papers' as const, id: x.id, text: x.title })),
    ...d.diff.methods_added.map((x) => ({ sign: '+' as const, type: 'methods' as const, id: x.id, text: x.label })),
    ...d.diff.methods_removed.map((x) => ({ sign: '−' as const, type: 'methods' as const, id: x.id, text: x.label })),
    ...d.diff.questions_added.map((x) => ({ sign: '+' as const, type: 'questions' as const, id: x.id, text: x.label })),
    ...d.diff.opportunities_added.map((x) => ({ sign: '+' as const, type: 'opportunities' as const, id: x.id, text: x.title }))
  ]
  if (!rows.length) return <Text size="sm" c="dimmed">No change to papers, methods, questions or opportunities (vs the first parent).</Text>
  return (
    <Stack gap={2}>
      <Text size="xs" c="dimmed" mb={4}>vs the first parent</Text>
      {rows.map((r, i) => (
        <Group key={i} gap={8} wrap="nowrap" className="change-row">
          <span className={r.sign === '+' ? 'chg-add' : 'chg-del'}>{r.sign}</span>
          <Badge size="xs" variant="light" color="gray" w={86}>{r.type.replace(/s$/, '')}</Badge>
          <Anchor size="sm" onClick={() => openRef(r.type === 'methods' ? 'node' : r.type, r.id)} lineClamp={1}>{r.text}</Anchor>
        </Group>
      ))}
    </Stack>
  )
}

function SnapshotTab({ stepId }: { stepId: string }) {
  const slug = useStore((s) => s.slug)
  const t = useStore((s) => s.trajectory)
  const preview = useStore((s) => s.preview)
  const previewStep = useStore((s) => s.previewStep)
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    setSnap(null); setErr('')
    if (!slug) return
    api.get<Snapshot>(`/api/r/${slug}/snapshot?step=${enc(stepId)}`).then(setSnap, (e) => setErr(String(e?.message ?? e)))
  }, [slug, stepId])
  const isTip = t?.tip === stepId
  return (
    <Stack gap={8}>
      <Group gap={8}>
        <Button size="xs" variant="light" disabled={isTip} onClick={async () => { await previewStep(stepId); useStore.getState().set({ view: 'explorer', tab: 'papers' }) }}>
          Preview in Explorer
        </Button>
        {preview?.step === stepId && <Button size="xs" variant="subtle" onClick={() => previewStep(null)}>Exit preview</Button>}
        <Text size="xs" c="dimmed">{isTip ? 'This step is the tip: the Explorer already shows it.' : 'Read-only: the research stays at the tip until you check out.'}</Text>
      </Group>
      {err && <Text size="xs" c="red">{err}</Text>}
      {!snap ? !err && <Loader size="xs" /> : (
        <>
          <Group gap={6}>
            {Object.entries(snap.counts).map(([k, v]) => <Badge key={k} variant="default" tt="none">{v} {k}</Badge>)}
          </Group>
          <Stack gap={2}>
            {snap.papers.slice(0, 60).map((p) => <Text key={p.id} size="xs" truncate>• {p.title}{p.year ? ` (${p.year})` : ''}</Text>)}
            {snap.papers.length > 60 && <Text size="xs" c="dimmed">{snap.papers.length - 60} more papers</Text>}
          </Stack>
        </>
      )}
    </Stack>
  )
}
