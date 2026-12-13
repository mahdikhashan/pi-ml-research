// A research question with its checked answer (NeurIPS answer shape).
import { Anchor, Badge, Button, Card, Divider, Group, Loader, ScrollArea, Stack, Text, Title } from '@mantine/core'
import { useEffect, useState } from 'react'
import { Annotations } from '../components/Annotations'
import { askChat } from '../components/PaperDrawer'
import { api } from '../lib/api'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../lib/store'
import { Icon } from '../components/Icon'

export function QuestionDetail({ qid, onBack }: { qid: string; onBack: () => void }) {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ openPage: st.openPage, papers: st.papers, questions: st.questions, set: st.set, showLineage: st.showLineage, slug: st.slug })))
  const [d, setD] = useState<any>(null)
  useEffect(() => { setD(null); if (s.slug) api.get(`/api/r/${s.slug}/questions/${qid}`).then(setD).catch(() => setD({ error: true })) }, [qid, s.slug, s.questions])
  const P = ({ id }: { id: string }) => <Anchor size="xs" onClick={() => { s.openPage('papers'); s.set({ focused: id, selection: [id] }) }}>{d?.papers?.[id] || s.papers[id]?.title || id}</Anchor>
  const saveGap = async (gap: string) => {
    await api.post(`/api/r/${s.slug}/opportunities`, { title: gap.slice(0, 120), kind: 'fix_limitation', rationale: `Gap from research question “${d.question.label}”: ${gap}`,
      supporting_evidence: [], from: { saved_by: 'user', question_id: qid } })
  }
  return (
    <ScrollArea style={{ flex: 1 }} p="md">
      <Button size="compact-xs" variant="subtle" onClick={onBack} mb="sm" leftSection={<Icon name="back" size={14} />}>All questions</Button>
      {!d ? <Loader size="sm" /> : d.error ? <Text c="red">Could not load question.</Text> : (
        <Stack gap="sm" maw={900}>
          <Group gap={6}>
            {d.answer?.status && <Badge color={d.answer.status === 'verified' ? 'teal' : d.answer.status === 'no_consensus' ? 'red' : 'yellow'} variant="light">{d.answer.status.replace('_', ' ')}</Badge>}
            {d.question.origin === 'corpus' && <Badge variant="outline" color="gray">NeurIPS 2026</Badge>}
            <Text size="xs" c="dimmed">{Object.keys(d.papers).length} papers</Text>
          </Group>
          <Title order={4}>{d.question.label}</Title>
          <Text size="sm">{d.question.question}</Text>
          <Group gap={6}>
            <Button size="compact-xs" variant="light" onClick={() => s.showLineage(Object.keys(d.papers), 1, 'both')}>Lineage of these papers</Button>
            <Button size="compact-xs" variant="default" onClick={() => askChat(`Research question ${qid} (“${d.question.label}”): which of its gaps is most worth pursuing, and what is the smallest experiment?`)}>Ask chat</Button>
          </Group>
          <Annotations type="question" id={qid} compact />
          {d.question.approaches?.length > 0 && <Group gap={4}>{d.question.approaches.map((a: string) => <Badge key={a} variant="light" color="gray" tt="none">{a}</Badge>)}</Group>}
          {!d.answer ? <Text size="sm" c="dimmed">No checked answer yet.</Text> : (() => {
            const a = d.answer.answer
            return (<>
              <Card withBorder padding="sm" bg="var(--pmr-tint)"><Text size="xs" fw={600} c="dimmed" tt="uppercase">Bottom line</Text><Text size="sm">{a.bottom_line}</Text></Card>
              {a.gaps?.length > 0 && (<>
                <Divider label="Gaps — what none of these papers tests" labelPosition="left" color="indigo" />
                {a.gaps.map((g: string, i: number) => (
                  <Group key={i} justify="space-between" wrap="nowrap" align="flex-start">
                    <Text size="sm">• {g}</Text>
                    <Group gap={4} wrap="nowrap">
                      <Button size="compact-xs" variant="subtle" onClick={() => askChat(`Is this a real gap, and is it covered elsewhere (check NeurIPS 2026)? Gap from ${qid}: "${g}"`)}>Ask</Button>
                      <Button size="compact-xs" variant="subtle" onClick={() => saveGap(g)}>Make opportunity</Button>
                    </Group>
                  </Group>
                ))}
              </>)}
              {a.convergence?.length > 0 && <Divider label="Where papers agree" labelPosition="left" />}
              {a.convergence?.map((c: any, i: number) => (
                <div key={i}>
                  <Text size="sm" fw={500}>{c.claim} <Text span size="xs" c="dimmed">({c.n_supporting || c.supports?.length} papers)</Text></Text>
                  {c.supports?.map((sp: any, j: number) => <div key={j} className="evidence"><P id={sp.paper} />: “{sp.evidence}”</div>)}
                  {c.qualifies?.map((q: any, j: number) => <div key={`q${j}`} className="evidence" style={{ borderColor: '#e0bd7a' }}><P id={q.paper} /> <Badge size="xs" color="yellow" variant="light">{q.flag}</Badge> {q.note}</div>)}
                </div>
              ))}
              {a.contested?.length > 0 && <Divider label="Where papers disagree" labelPosition="left" />}
              {a.contested?.map((c: any, i: number) => (
                <Card key={i} withBorder padding="sm">
                  <Text size="sm" fw={600}>{c.topic}</Text>
                  <Group grow align="flex-start" mt={4}>
                    <div><Text size="xs" c="dimmed">Side A</Text><Text size="xs">{c.side_a.position}</Text>{c.side_a.papers.map((p: string) => <div key={p}><P id={p} /></div>)}</div>
                    <div><Text size="xs" c="dimmed">Side B</Text><Text size="xs">{c.side_b.position}</Text>{c.side_b.papers.map((p: string) => <div key={p}><P id={p} /></div>)}</div>
                  </Group>
                  <Text size="xs" mt={4}><b>Why they differ:</b> {c.why_they_differ}</Text>
                </Card>
              ))}
              {a.isolated?.length > 0 && <Divider label="Claims only one paper makes" labelPosition="left" />}
              {a.isolated?.map((c: any, i: number) => (<div key={i}><Text size="sm">{c.claim}</Text>{c.papers.map((sp: any, j: number) => <div key={j} className="evidence"><P id={sp.paper} />: “{sp.evidence}”</div>)}</div>))}
              {a.off_topic?.length > 0 && <Text size="xs" c="dimmed">Off topic: {a.off_topic.map((o: any) => `${d.papers[o.paper] || o.paper} (${o.reason})`).join('; ')}</Text>}
              {a.verification && Object.keys(a.verification).length > 0 && (
                <Text size="xs" c="dimmed">Verification: {JSON.stringify(a.verification.counts || {})}{a.verification.judges ? ` · judge ${Object.values(a.verification.judges).map((j: any) => j.model).join(', ')}` : ''}{a.verification.judges?.a?.canaries ? ` · control claim ${a.verification.judges.a.canaries.caught ? 'caught' : 'missed'}` : ''}</Text>
              )}
            </>)
          })()}
        </Stack>
      )}
    </ScrollArea>
  )
}
