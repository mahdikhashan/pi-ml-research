// Explorer: NeurIPS-explorer-style map + list. Tabs: Papers / Questions / Categories / Opportunities.
// While a step is previewed (Lineage → Trajectory / Timeline), the map and lists show that step's
// snapshot, read-only, under a banner; exiting the preview restores the live research.
import { Badge, Button, Card, Group, ScrollArea, SegmentedControl, Select, Stack, Tabs, Text, TextInput } from '@mantine/core'
import { useMemo, useState } from 'react'
import { Annotations } from '../components/Annotations'
import { PaperDrawer } from '../components/PaperDrawer'
import { ScatterMap, type Bounds, type Point } from '../components/ScatterMap'
import { categoryColor, hexToRgb } from '../lib/colors'
import { useStore } from '../lib/store'
import type { PaperRow } from '../lib/types'
import { QuestionDetail } from './QuestionDetail'
import { PreviewBanner } from './trajectory/PreviewBanner'

/** The papers on show: the previewed step's snapshot, or the live research. */
const usePapers = () => useStore((s) => (s.preview ? s.preview.papers : s.papers))

export function Explorer() {
  const tab = useStore((s) => s.tab)
  const set = useStore((s) => s.set)
  const nP = useStore((s) => Object.keys(s.preview ? s.preview.papers : s.papers).length)
  const nQ = useStore((s) => (s.preview ? s.preview.questions.length : s.questions.length))
  const nO = useStore((s) => (s.preview ? s.preview.counts.opportunities : s.opportunities.length))
  return (
    <>
      <Tabs value={tab} onChange={(v) => set({ tab: v as any })} style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <PreviewBanner />
        <Tabs.List px="sm" style={{ background: 'var(--pmr-surface)' }}>
          <Tabs.Tab value="papers">Papers <Badge size="xs" variant="light" ml={4}>{nP}</Badge></Tabs.Tab>
          <Tabs.Tab value="questions">Questions <Badge size="xs" variant="light" ml={4}>{nQ}</Badge></Tabs.Tab>
          <Tabs.Tab value="categories">Categories</Tabs.Tab>
          <Tabs.Tab value="opportunities">Opportunities <Badge size="xs" variant="light" ml={4}>{nO}</Badge></Tabs.Tab>
        </Tabs.List>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          {tab === 'papers' && <PapersTab />}
          {tab === 'questions' && <QuestionsTab />}
          {tab === 'categories' && <CategoriesTab />}
          {tab === 'opportunities' && <OpportunitiesTab />}
        </div>
      </Tabs>
      <PaperDrawer />
    </>
  )
}

function matches(p: PaperRow, f: { text: string; category: string | null; paper_type: string | null }) {
  if (f.category && p.category !== f.category) return false
  if (f.paper_type && p.paper_type !== f.paper_type) return false
  if (f.text) {
    const t = f.text.toLowerCase()
    return p.title.toLowerCase().includes(t) || (p.summary || '').toLowerCase().includes(t) || p.keywords.some((k) => k.toLowerCase().includes(t)) || p.authors.some((a) => a.toLowerCase().includes(t))
  }
  return true
}

function PapersTab() {
  const s = useStore()
  const papers = usePapers()
  const [bounds, setBounds] = useState<Bounds | null>(null)
  const all = useMemo(() => Object.values(papers), [papers])
  const filtered = useMemo(() => all.filter((p) => matches(p, s.filter)), [all, s.filter])
  const selection = useMemo(() => new Set(s.selection), [s.selection])
  const hasCorpus = all.some((p) => p.origin === 'corpus')
  const points: Point[] = useMemo(() => filtered.flatMap((p) => {
    const xy = p.maps[s.mapMode] || p.maps.topic
    if (!xy) return []
    const mine = p.origin === 'extracted'
    return [{ id: p.id, x: xy[0], y: xy[1], color: hexToRgb(categoryColor(p.category), hasCorpus && !mine ? 150 : 230), radius: mine ? (hasCorpus ? 7 : 9) : 3.2, strong: mine }]
  }), [filtered, s.mapMode, hasCorpus])

  const labels = useMemo(() => {
    const acc = new Map<string, { x: number; y: number; n: number }>()
    for (const pt of points) {
      const c = papers[pt.id]?.category
      if (!c || c === 'Unsorted') continue
      const a = acc.get(c) || { x: 0, y: 0, n: 0 }
      a.x += pt.x; a.y += pt.y; a.n += 1
      acc.set(c, a)
    }
    return [...acc.entries()].filter(([, a]) => a.n >= 2 || points.length < 30).map(([text, a]) => ({ text, x: a.x / a.n, y: a.y / a.n }))
  }, [points])

  const inView = useMemo(() => {
    const ptsById = new Map(points.map((p) => [p.id, p]))
    const rows = filtered.filter((p) => {
      if (!bounds) return true
      const pt = ptsById.get(p.id)
      return !pt || (pt.x >= bounds.minX && pt.x <= bounds.maxX && pt.y >= bounds.minY && pt.y <= bounds.maxY)
    })
    rows.sort((a, b) => Number(selection.has(b.id)) - Number(selection.has(a.id)) || Number(b.origin === 'extracted') - Number(a.origin === 'extracted') || (b.year || 0) - (a.year || 0))
    return rows
  }, [filtered, bounds, points, selection])

  const categories = useMemo(() => [...new Set(all.map((p) => p.category))].sort(), [all])
  const types = useMemo(() => [...new Set(all.map((p) => p.paper_type))].sort(), [all])

  return (
    <div className="explorer-body">
      <div className="map-pane">
        <Group gap={6} style={{ position: 'absolute', top: 8, left: 8, zIndex: 4 }}>
          <SegmentedControl size="xs" value={s.mapMode} onChange={(v) => s.set({ mapMode: v as any })}
            data={[{ value: 'topic', label: 'By topic' }, { value: 'problem', label: 'By problem' }, { value: 'method', label: 'By method' }]} />
          {s.selection.length > 0 && (
            <>
              <Badge variant="light">{s.selection.length} selected</Badge>
              <Button size="compact-xs" variant="default" onClick={() => s.showLineage(s.selection)}>Lineage</Button>
              <Button size="compact-xs" variant="subtle" onClick={() => s.select([])}>Clear</Button>
            </>
          )}
        </Group>
        {points.length === 0 ? (
          <Stack align="center" justify="center" h="100%" gap={4}>
            <Text c="dimmed" size="sm">{all.length ? 'No papers match the filter.' : 'No papers yet — use Add papers.'}</Text>
          </Stack>
        ) : (
          <ScatterMap points={points} selection={selection} focused={s.focused} labels={labels} fitKey={`${s.slug}|${s.mapMode}|${s.filter.category}|${s.filter.paper_type}|${s.preview ? 'preview' : 'live'}`}
            onBounds={setBounds}
            onClick={(id, add) => (add ? s.select(selection.has(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id]) : s.set({ focused: id, selection: [id] }))}
            onBoxSelect={(ids) => s.select(ids)}
            renderHover={(id) => {
              const p = papers[id]
              return p ? (<><Text size="xs" fw={600}>{p.title}</Text><Text size="xs" c="dimmed">{p.category} · {p.paper_type} · {p.year}</Text><Text size="xs" lineClamp={3}>{p.summary}</Text></>) : id
            }} />
        )}
      </div>
      <div className="list-pane">
        <Stack gap={6} p="xs" style={{ borderBottom: '1px solid var(--pmr-border)' }}>
          <TextInput size="xs" placeholder="Filter by title, keyword, author…" value={s.filter.text} onChange={(e) => s.set({ filter: { ...s.filter, text: e.currentTarget.value } })} />
          <Group gap={6} grow>
            <Select size="xs" placeholder="Category" clearable searchable data={categories} value={s.filter.category} onChange={(v) => s.set({ filter: { ...s.filter, category: v } })} />
            <Select size="xs" placeholder="Type" clearable data={types} value={s.filter.paper_type} onChange={(v) => s.set({ filter: { ...s.filter, paper_type: v } })} />
          </Group>
          <Text size="xs" c="dimmed">{inView.length} in view{bounds ? ' (the list follows the map)' : ''}</Text>
        </Stack>
        <ScrollArea style={{ flex: 1 }}>
          {inView.slice(0, 300).map((p) => (
            <div key={p.id} className={`paper-item${selection.has(p.id) ? ' selected' : ''}`}
              onClick={(e) => (e.metaKey || e.shiftKey ? s.select(selection.has(p.id) ? s.selection.filter((x) => x !== p.id) : [...s.selection, p.id]) : s.set({ focused: p.id, selection: [p.id] }))}>
              <Group gap={6} wrap="nowrap" align="flex-start">
                <div style={{ width: 8, height: 8, borderRadius: 4, marginTop: 5, flex: '0 0 8px', background: categoryColor(p.category) }} />
                <div style={{ minWidth: 0 }}>
                  <Text size="sm" fw={p.origin === 'extracted' ? 600 : 400} lineClamp={2}>{p.title}</Text>
                  <Text size="xs" c="dimmed" truncate>{p.authors.slice(0, 3).join(', ')}{p.year ? ` · ${p.year}` : ''} · {p.paper_type}{p.origin === 'extracted' ? ` · ${p.n_methods} methods, ${p.n_datasets} datasets` : ''}</Text>
                </div>
              </Group>
            </div>
          ))}
        </ScrollArea>
      </div>
    </div>
  )
}

const STATUS_COLOR: Record<string, string> = { verified: '#12b886', partially_verified: '#fab005', no_consensus: '#fa5252' }

function QuestionsTab() {
  const s = useStore()
  const [sort, setSort] = useState<'most' | 'checked'>('most')
  const selection = useMemo(() => new Set(s.focusedQuestion ? [s.focusedQuestion] : []), [s.focusedQuestion])
  const points: Point[] = s.questions.map((q) => ({
    id: q.id, x: q.map[0], y: q.map[1], radius: 4 + Math.sqrt(q.n_papers) * 3,
    color: hexToRgb(STATUS_COLOR[q.status || ''] || '#adb5bd', q.origin === 'corpus' ? 150 : 230), strong: q.origin === 'analysis'
  }))
  const rows = [...s.questions].sort((a, b) => (sort === 'checked' ? Number(b.answered) - Number(a.answered) : 0) || b.n_papers - a.n_papers)
  if (s.preview) {
    return (
      <ScrollArea style={{ flex: 1 }} p="md">
        <Text size="xs" c="dimmed" mb="xs">Questions at step {s.preview.step.replace(/^s_/, '').slice(0, 7)} (read-only).</Text>
        {s.preview.questions.map((q) => <div key={q.id} className="paper-item" style={{ cursor: 'default' }}><Text size="sm">{q.label}</Text></div>)}
        {!s.preview.questions.length && <Text size="sm" c="dimmed">No questions at this step.</Text>}
      </ScrollArea>
    )
  }
  if (s.focusedQuestion) return <QuestionDetail qid={s.focusedQuestion} onBack={() => s.set({ focusedQuestion: null })} />
  return (
    <div className="explorer-body">
      <div className="map-pane">
        {points.length ? (
          <ScatterMap points={points} selection={selection} fitKey={`${s.slug}|q`} onClick={(id) => s.set({ focusedQuestion: id })}
            renderHover={(id) => { const q = s.questions.find((x) => x.id === id); return q ? (<><Text size="xs" fw={600}>{q.label}</Text><Text size="xs" c="dimmed">{q.n_papers} papers · {q.status || 'unanswered'}</Text><Text size="xs" lineClamp={3}>{q.question}</Text></>) : id }} />
        ) : (
          <Stack align="center" justify="center" h="100%" gap={4} p="md">
            <Text c="dimmed" size="sm" ta="center">No research questions yet. Questions appear when at least two papers share a problem — run <b>Analyse</b> after adding papers.</Text>
          </Stack>
        )}
      </div>
      <div className="list-pane">
        <Group p="xs" gap={6} style={{ borderBottom: '1px solid var(--pmr-border)' }}>
          <SegmentedControl size="xs" value={sort} onChange={(v) => setSort(v as any)} data={[{ value: 'most', label: 'Most asked' }, { value: 'checked', label: 'Checked answers' }]} />
        </Group>
        <ScrollArea style={{ flex: 1 }}>
          {rows.map((q) => (
            <div key={q.id} className="paper-item" onClick={() => s.set({ focusedQuestion: q.id })}>
              <Text size="sm" fw={600} lineClamp={2}>{q.label}</Text>
              <Group gap={6}>
                <Text size="xs" c="dimmed">{q.n_papers} papers</Text>
                {q.status && <Badge size="xs" variant="light" color={q.status === 'verified' ? 'teal' : q.status === 'no_consensus' ? 'red' : 'yellow'}>{q.status.replace('_', ' ')}</Badge>}
                {q.origin === 'corpus' && <Badge size="xs" variant="outline" color="gray">NeurIPS 2026</Badge>}
              </Group>
            </div>
          ))}
        </ScrollArea>
      </div>
    </div>
  )
}

function CategoriesTab() {
  const s = useStore()
  const papers = usePapers()
  const cats = useMemo(() => {
    const m = new Map<string, PaperRow[]>()
    for (const p of Object.values(papers)) m.set(p.category, [...(m.get(p.category) || []), p])
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length)
  }, [papers])
  return (
    <ScrollArea style={{ flex: 1 }} p="md">
      <Group gap="sm" align="stretch">
        {cats.map(([c, ps]) => (
          <Card key={c} withBorder w={300} padding="sm" style={{ cursor: 'pointer' }}
            onClick={() => s.set({ tab: 'papers', filter: { ...s.filter, category: c } })}>
            <Group gap={6} wrap="nowrap"><div style={{ width: 10, height: 10, borderRadius: 5, background: categoryColor(c) }} /><Text fw={600} size="sm" truncate>{c}</Text></Group>
            <Text size="xs" c="dimmed">{ps.length} papers · {ps.filter((p) => p.origin === 'extracted').length} yours</Text>
            <Text size="xs" mt={4} lineClamp={2}>{ps.slice(0, 3).map((p) => p.title).join(' · ')}</Text>
          </Card>
        ))}
      </Group>
    </ScrollArea>
  )
}

const KIND_LABEL: Record<string, string> = { combine: 'Combine', transfer: 'Transfer', fix_limitation: 'Fix a limitation', new_benchmark: 'New benchmark', formalize: 'Formalize', resolve_conflict: 'Resolve a conflict' }

function OpportunitiesTab() {
  const s = useStore()
  if (s.preview) {
    const n = s.preview.counts.opportunities
    return (
      <ScrollArea style={{ flex: 1 }} p="md">
        <Text size="sm" c="dimmed">
          {n} {n === 1 ? 'opportunity' : 'opportunities'} at step {s.preview.step.replace(/^s_/, '').slice(0, 7)}. Snapshots count opportunities but do not keep their text; exit the preview to see the live list.
        </Text>
      </ScrollArea>
    )
  }
  return (
    <ScrollArea style={{ flex: 1 }} p="md">
      {s.opportunities.length === 0 && <Text c="dimmed" size="sm">No opportunities yet. They come from <b>Analyse</b> (gaps, conflicts, coverage holes, shared limitations) or from the chat (“save this as an opportunity”).</Text>}
      <Stack gap="sm" maw={900}>
        {s.opportunities.map((o) => (
          <Card key={o.id} withBorder padding="md">
            <Group justify="space-between" wrap="nowrap">
              <Text fw={600}>{o.title}</Text>
              <Group gap={4}><Badge variant="light">{KIND_LABEL[o.kind] || o.kind}</Badge><Badge variant="outline" color="gray" size="xs">{o.from?.saved_by || 'analysis'}</Badge></Group>
            </Group>
            <Text size="sm" mt={6}>{o.rationale}</Text>
            {o.supporting_evidence.map((e, i) => (
              <div key={i} className="evidence" style={{ marginTop: 6 }}>
                <a href="#" onClick={(ev) => { ev.preventDefault(); s.set({ tab: 'papers', focused: e.paper, selection: [e.paper] }) }}>{s.papers[e.paper]?.title || e.paper}</a>: “{e.evidence}”
              </div>
            ))}
            <Group gap={4} mt={8}>
              {o.related_methods.map((m) => <Badge key={m} size="xs" color="teal" variant="light" tt="none">{m}</Badge>)}
              {o.related_datasets.map((d) => <Badge key={d} size="xs" color="orange" variant="light" tt="none">{d}</Badge>)}
            </Group>
            {o.novelty_check && <Text size="xs" c="dimmed" mt={6}>Novelty: {o.novelty_check}</Text>}
            <Group mt={8} justify="space-between" align="flex-start" wrap="nowrap">
              <Button size="compact-xs" variant="subtle" onClick={() => useStore.setState((st) => ({ chat: { ...st.chat, open: true, draft: `Critique this opportunity and design the smallest experiment that would test it: "${o.title}" — ${o.rationale}` } }))}>Discuss in chat</Button>
            </Group>
            <div style={{ marginTop: 6 }}><Annotations type="opportunity" id={o.id} compact /></div>
          </Card>
        ))}
      </Stack>
    </ScrollArea>
  )
}
