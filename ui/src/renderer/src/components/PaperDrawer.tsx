// Paper details (NeurIPS-style fields + methods with lineage + datasets + results), with actions.
import { cite } from '../views/CitationsPage'
import { Anchor, Badge, Button, Divider, Drawer, Group, Loader, ScrollArea, SegmentedControl, Stack, Table, Text, Title } from '@mantine/core'
import { useEffect, useState } from 'react'
import { api, enc } from '../lib/api'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../lib/store'
import { Icon } from './Icon'

export function askChat(text: string) {
  // Focus the chat: the PR-style chat view of the center, with the question prefilled.
  useStore.setState((st) => ({ chat: { ...st.chat, draft: text }, centerView: 'chat' }))
}

export function PaperDrawer() {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ focused: st.focused, nodes: st.nodes, openPdf: st.openPdf, papers: st.papers, removeNode: st.removeNode, rev: st.rev, set: st.set, showLineage: st.showLineage, slug: st.slug })))
  const id = s.focused
  const [p, setP] = useState<any>(null)
  const [similar, setSimilar] = useState<any[]>([])
  const [eli, setEli] = useState<'summary' | 'eli5' | 'technical'>('summary')
  const isPaper = !!id && (s.papers[id] || s.nodes[id]?.kind === 'paper')
  useEffect(() => {
    setP(null); setSimilar([])
    if (!id || !s.slug || !isPaper) return
    api.get(`/api/r/${s.slug}/papers/${enc(id)}`).then(setP).catch(() => setP({ error: true }))
    api.get<{ similar: any[] }>(`/api/r/${s.slug}/similar?id=${enc(id)}&k=6`).then((r) => setSimilar(r.similar)).catch(() => {})
  }, [id, s.slug, s.rev])
  if (!id || !isPaper) return null
  return (
    <Drawer opened onClose={() => s.set({ focused: null })} position="right" size={520} withOverlay={false} lockScroll={false} trapFocus={false}
      title={<Text fw={600} size="sm">Paper</Text>} scrollAreaComponent={ScrollArea.Autosize} shadow="lg">
      {!p ? <Loader size="sm" /> : p.error ? <Text c="red">Could not load {id}</Text> : (
        <Stack gap="sm">
          <Title order={4}>{p.title}</Title>
          <Text size="xs" c="dimmed">{p.authors?.slice(0, 8).join(', ')}{p.year ? ` · ${p.year}` : ''}{p.venue ? ` · ${p.venue}` : ''}</Text>
          <Group gap={4}>
            <Badge variant="light">{p.paper_type}</Badge>
            {p.secondary_types?.map((t: string) => <Badge key={t} variant="outline" size="xs">{t}</Badge>)}
            {p.category && <Badge variant="dot" color="gray" tt="none">{p.category}</Badge>}
            {Object.entries(p.urls || {}).map(([k, v]) => <Anchor key={k} size="xs" href={String(v)} target="_blank">{k}</Anchor>)}
          </Group>
          <Group gap={6}>
            <Button size="compact-xs" variant="light" onClick={() => s.showLineage([id], 2, 'up')}>Lineage (ancestors)</Button>
            <Button size="compact-xs" variant="light" onClick={() => s.showLineage([id], 2, 'down')}>Descendants</Button>
            <Button size="compact-xs" variant="default" leftSection={<Icon name="corpus" size={12} />} onClick={() => s.openPdf(id)}>PDF</Button>
            <Button size="compact-xs" variant="default" leftSection={<Icon name="cite" size={12} />} onClick={() => void cite({ paper_id: id })}>Cite</Button>
            <Button size="compact-xs" variant="default" onClick={() => askChat(`About "${p.title}" (${id}): what does it leave open, and what could extend it?`)}>Ask chat</Button>
            <Button size="compact-xs" variant="subtle" color="red" onClick={() => s.removeNode(id)}>Remove</Button>
          </Group>
          <SegmentedControl size="xs" value={eli} onChange={(v) => setEli(v as any)} data={[{ value: 'summary', label: 'Summary' }, { value: 'eli5', label: 'Explain like I’m 5' }, { value: 'technical', label: 'Technical' }]} />
          <Text size="sm">{eli === 'summary' ? p.summary : eli === 'eli5' ? p.explain_to_a_5_year_old : p.explain_to_a_technical_audience}</Text>
          {[['Problem', p.problem_statement], ['Method', p.methodology], ['Results', p.results], ['Contributions', p.contributions], ['Limitations', p.limitations_assumptions], ['Practical relevance', p.practical_relevance]]
            .filter(([, v]) => v).map(([k, v]) => (<div key={k}><Text size="xs" fw={600} c="dimmed" tt="uppercase">{k}</Text><Text size="sm">{v}</Text></div>))}
          {p.methods?.length > 0 && (<>
            <Divider label="Methods" labelPosition="left" />
            <Table fz="xs" verticalSpacing={4} striped>
              <Table.Tbody>
                {p.methods.map((m: any) => (
                  <Table.Tr key={m.key}>
                    <Table.Td><Text size="xs" fw={600}>{m.name}</Text><Text size="xs" c="dimmed" lineClamp={2}>{m.description}</Text>
                      {m.evidence?.[0] && <div className="evidence">“{m.evidence[0].quote}”{m.evidence[0].section ? ` (§${m.evidence[0].section})` : ''}</div>}</Table.Td>
                    <Table.Td><Badge size="xs" variant="light" color={m.role === 'introduced' ? 'teal' : m.role === 'extended' ? 'indigo' : 'gray'}>{m.role}</Badge></Table.Td>
                    <Table.Td>{m.source?.ref_id ? (
                      <Anchor size="xs" onClick={() => (s.nodes[m.source.ref_id]?.kind === 'paper' ? s.set({ focused: m.source.ref_id }) : s.showLineage([`m:${m.key}`], 2, 'both'))}>{m.source.title || m.source.ref_id}{m.source.year ? ` (${m.source.year})` : ''}</Anchor>
                    ) : <Text size="xs" c="dimmed">{m.role === 'introduced' ? 'this paper' : m.source?.citation || '—'}</Text>}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </>)}
          {p.datasets?.length > 0 && (<>
            <Divider label="Datasets" labelPosition="left" />
            <Group gap={4}>{p.datasets.map((d: any) => <Badge key={d.key} size="sm" variant="light" color="orange" tt="none" title={d.description}>{d.name} · {d.role}</Badge>)}</Group>
          </>)}
          {p.metrics?.length > 0 && (<>
            <Divider label="Headline results" labelPosition="left" />
            <Table fz="xs" verticalSpacing={2}><Table.Tbody>{p.metrics.map((r: any, i: number) => (
              <Table.Tr key={i}><Table.Td>{r.method_key}</Table.Td><Table.Td>{r.dataset_key}</Table.Td><Table.Td>{r.metric}</Table.Td><Table.Td fw={600}>{r.value}{r.is_sota_claim && <Icon name="like" size={11} fill="currentColor" style={{ marginLeft: 4, verticalAlign: -1 }} aria-label="SOTA claim" />}</Table.Td></Table.Tr>
            ))}</Table.Tbody></Table>
          </>)}
          {[['Limitations', p.limitations], ['Future work', p.future_work], ['Assumptions', p.assumptions]].filter(([, v]) => (v as any[])?.length).map(([k, v]) => (
            <div key={k as string}><Divider label={k as string} labelPosition="left" />
              {(v as any[]).map((n, i) => <Text key={i} size="xs" mt={4}>• {n.text}</Text>)}</div>
          ))}
          {similar.length > 0 && (<>
            <Divider label="Similar papers" labelPosition="left" />
            {similar.map((x) => <Anchor key={x.id} size="xs" onClick={() => s.set({ focused: x.id, selection: [x.id] })}>{x.label} <Text span size="xs" c="dimmed">({x.score})</Text></Anchor>)}
          </>)}
          <Text size="xs" c="dimmed">id: {p.id}{p.provenance?.model ? ` · extracted by ${p.provenance.backend} (${p.provenance.model})` : ''}</Text>
        </Stack>
      )}
    </Drawer>
  )
}
