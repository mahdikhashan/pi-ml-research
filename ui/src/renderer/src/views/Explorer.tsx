// Explorer pages for the right-side panel. Each is a self-contained page: Papers and Questions
// (either the map OR the list, switched from the page's toggle), Categories (cards), Opportunities
// (cards with trajectory actions). While a step is previewed (Lineage → Snapshot), the map and lists
// show that step's snapshot, read-only; exiting the preview restores the live research.
import { api, enc } from '../lib/api'
import { byId } from '../lib/popout'
import { ActionIcon, Badge, Button, Card, Group, ScrollArea, SegmentedControl, Select, Stack, Text, TextInput, Tooltip } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import { Annotations } from '../components/Annotations'
import { ScatterMap, type Bounds, type Point } from '../components/ScatterMap'
import { Icon } from '../components/Icon'
import { categoryColor, hexToRgb } from '../lib/colors'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../lib/store'
import { shortId } from '../lib/trajectory'
import type { PaperRow } from '../lib/types'
import { QuestionDetail } from './QuestionDetail'

/** The papers on show: the previewed step's snapshot, or the live research. */
const usePapers = () => useStore((s) => (s.preview ? s.preview.papers : s.papers))

/** Map-or-list switch persisted per page. */
function useViewMode(key: string): ['map' | 'list', (m: 'map' | 'list') => void] {
  const [mode, setMode] = useState<'map' | 'list'>(() => localStorage.getItem(key) === 'map' ? 'map' : 'list')
  return [mode, (m) => { localStorage.setItem(key, m); setMode(m) }]
}

function ModeToggle({ mode, onChange }: { mode: 'map' | 'list'; onChange: (m: 'map' | 'list') => void }) {
  return (
    <SegmentedControl size="xs" value={mode} onChange={(v) => onChange(v as 'map' | 'list')} aria-label="Map or list"
      data={[
        { value: 'map', label: <Group gap={4} wrap="nowrap"><Icon name="research" size={13} />Map</Group> },
        { value: 'list', label: <Group gap={4} wrap="nowrap"><Icon name="papers" size={13} />List</Group> },
      ]} />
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

export function PapersPage({ inModal = false }: { inModal?: boolean }) {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ edges: st.edges, filter: st.filter, focused: st.focused, mapMode: st.mapMode, papers: st.papers, papersTotal: st.papersTotal, preview: st.preview, select: st.select, selection: st.selection, set: st.set, showLineage: st.showLineage, slug: st.slug })))
  const papers = usePapers()
  const [mode, setMode] = useViewMode('pmr.papersView')
  const frame = useStore((st) => (st.mapFrame && st.mapFrame.modal === inModal ? st.mapFrame : null))
  useEffect(() => { if (frame) setMode('map') }, [frame?.n])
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

  // citations among the papers on the map, and their titles for when you zoom in
  const links = useMemo(() => {
    const on = new Set(points.map((p) => p.id))
    return s.edges.filter((e) => e.kind === 'cites' && on.has(e.src) && on.has(e.dst)).map((e): [string, string] => [e.src, e.dst])
  }, [s.edges, points])
  const names = useMemo(() => new Map(points.map((p) => [p.id, papers[p.id]?.title ?? p.id])), [points, papers])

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

  // A very large research loads one page of papers; typing in the filter searches all of them on the server.
  const truncated = !s.preview && s.papersTotal > Object.keys(s.papers).length
  useEffect(() => {
    const q = s.filter.text.trim()
    const slug = s.slug
    if (!truncated || !slug || q.length < 2) return
    const wait = setTimeout(() => {
      api.get<{ papers: PaperRow[] }>(`/api/r/${slug}/papers?q=${enc(q)}&limit=300`).then((r) => {
        if (useStore.getState().slug === slug && r.papers.length) useStore.setState((st) => ({ papers: { ...st.papers, ...Object.fromEntries(r.papers.map((p) => [p.id, p])) } }))
      }, () => undefined)
    }, 250)
    return () => clearTimeout(wait)
  }, [truncated, s.slug, s.filter.text])

  const categories = useMemo(() => [...new Set(all.map((p) => p.category))].sort(), [all])
  const types = useMemo(() => [...new Set(all.map((p) => p.paper_type))].sort(), [all])

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Group gap={8} px="xs" py={6} wrap="nowrap" style={{ borderBottom: '1px solid var(--pmr-border)', flexShrink: 0 }}>
        {mode === 'map' && (
          <SegmentedControl size="xs" value={s.mapMode} onChange={(v) => s.set({ mapMode: v as any })}
            data={[{ value: 'topic', label: 'Topic' }, { value: 'problem', label: 'Problem' }, { value: 'method', label: 'Method' }]} />
        )}
        {s.selection.length > 0 && (
          <>
            <Badge size="xs" variant="light">{s.selection.length} selected</Badge>
            <Button size="compact-xs" variant="default" onClick={() => s.showLineage(s.selection)}>Lineage</Button>
            <Button size="compact-xs" variant="subtle" onClick={() => s.select([])}>Clear</Button>
          </>
        )}
        <div style={{ flex: 1 }} />
        <ModeToggle mode={mode} onChange={setMode} />
      </Group>
      {mode === 'map' ? (
        <div className="map-pane" style={{ flex: 1, borderRight: 0 }}>
          {points.length === 0 ? (
            <Stack align="center" justify="center" h="100%" gap={4}>
              <Text c="dimmed" size="sm">{all.length ? 'No papers match the filter.' : 'No papers yet — use Add papers.'}</Text>
            </Stack>
          ) : (
            <ScatterMap points={points} selection={selection} focused={s.focused} labels={labels} links={links} names={names} fitKey={`${s.slug}|${s.mapMode}|${s.filter.category}|${s.filter.paper_type}|${s.preview ? 'preview' : 'live'}`}
              onBounds={setBounds}
              frame={frame}
              onClick={(id, add) => (add ? s.select(selection.has(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id]) : s.set({ focused: id, selection: [id] }))}
              onBoxSelect={(ids) => s.select(ids)}
              renderHover={(id) => {
                const p = papers[id]
                return p ? (<><Text size="xs" fw={600}>{p.title}</Text><Text size="xs" c="dimmed">{p.category} · {p.paper_type} · {p.year}</Text><Text size="xs" lineClamp={3}>{p.summary}</Text></>) : id
              }} />
          )}
        </div>
      ) : (
        <div className="list-pane" style={{ flex: 1, minHeight: 0 }}>
          <Stack gap={6} p="xs" style={{ borderBottom: '1px solid var(--pmr-border)' }}>
            <TextInput size="xs" placeholder="Filter by title, keyword, author…" value={s.filter.text} onChange={(e) => s.set({ filter: { ...s.filter, text: e.currentTarget.value } })} />
            <Group gap={6} grow>
              <Select size="xs" placeholder="Category" clearable searchable data={categories} value={s.filter.category} onChange={(v) => s.set({ filter: { ...s.filter, category: v } })} />
              <Select size="xs" placeholder="Type" clearable data={types} value={s.filter.paper_type} onChange={(v) => s.set({ filter: { ...s.filter, paper_type: v } })} />
            </Group>
            <Text size="xs" c="dimmed">{inView.length} papers{truncated ? ` · ${Object.keys(s.papers).length.toLocaleString()} of ${s.papersTotal.toLocaleString()} loaded, the filter searches all` : ''}</Text>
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
      )}
    </div>
  )
}

const STATUS_COLOR: Record<string, string> = { verified: '#5f9180', partially_verified: '#c29a55', no_consensus: '#b94b55' }

export function QuestionsPage() {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ focusedQuestion: st.focusedQuestion, preview: st.preview, questions: st.questions, set: st.set, slug: st.slug })))
  const [mode, setMode] = useViewMode('pmr.questionsView')
  const [sort, setSort] = useState<'most' | 'checked'>('most')
  const selection = useMemo(() => new Set(s.focusedQuestion ? [s.focusedQuestion] : []), [s.focusedQuestion])
  // kept between renders: a new array would make the map rebuild everything it draws
  const points: Point[] = useMemo(() => s.questions.map((q) => ({
    id: q.id, x: q.map[0], y: q.map[1], radius: 4 + Math.sqrt(q.n_papers) * 3,
    color: hexToRgb(STATUS_COLOR[q.status || ''] || '#bdbcbf', q.origin === 'corpus' ? 150 : 230), strong: q.origin === 'analysis'
  })), [s.questions])
  const names = useMemo(() => new Map(s.questions.map((q) => [q.id, q.label])), [s.questions])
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
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Group gap={8} px="xs" py={6} wrap="nowrap" style={{ borderBottom: '1px solid var(--pmr-border)', flexShrink: 0 }}>
        {mode === 'list' && (
          <SegmentedControl size="xs" value={sort} onChange={(v) => setSort(v as any)} data={[{ value: 'most', label: 'Most asked' }, { value: 'checked', label: 'Checked answers' }]} />
        )}
        <div style={{ flex: 1 }} />
        <ModeToggle mode={mode} onChange={setMode} />
      </Group>
      {mode === 'map' ? (
        <div className="map-pane" style={{ flex: 1, borderRight: 0 }}>
          {points.length ? (
            <ScatterMap points={points} selection={selection} names={names} sized fitKey={`${s.slug}|q`} onClick={(id) => s.set({ focusedQuestion: id })}
              renderHover={(id) => { const q = s.questions.find((x) => x.id === id); return q ? (<><Text size="xs" fw={600}>{q.label}</Text><Text size="xs" c="dimmed">{q.n_papers} papers · {q.status || 'unanswered'}</Text><Text size="xs" lineClamp={3}>{q.question}</Text></>) : id }} />
          ) : (
            <Stack align="center" justify="center" h="100%" gap={4} p="md">
              <Text c="dimmed" size="sm" ta="center">No research questions yet. Questions appear when at least two papers share a problem — run <b>Analyse</b> after adding papers.</Text>
            </Stack>
          )}
        </div>
      ) : (
        <div className="list-pane" style={{ flex: 1, minHeight: 0 }}>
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
      )}
    </div>
  )
}

export function CategoriesPage() {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ filter: st.filter, openPage: st.openPage, set: st.set, papers: st.papers, preview: st.preview })))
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
            onClick={() => { s.openPage('papers'); s.set({ filter: { ...s.filter, category: c } }) }}>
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

export function OpportunitiesPage() {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ highlightedOpportunity: st.highlightedOpportunity, openDialog: st.openDialog, openPage: st.openPage, opportunities: st.opportunities, papers: st.papers, preview: st.preview, selectedStep: st.selectedStep, set: st.set, trajectory: st.trajectory })))
  const hl = s.highlightedOpportunity
  // The chat's inline "opportunity" chip jumps here and flashes the card it refers to.
  useEffect(() => {
    if (!hl) return
    const el = byId(`opp-${hl}`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const t = setTimeout(() => useStore.getState().set({ highlightedOpportunity: null }), 4000)
    return () => clearTimeout(t)
  }, [hl, s.opportunities.length])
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
      <Stack gap="sm">
        {s.opportunities.map((o) => {
          const from = (o.from?.step as string) || s.selectedStep || s.trajectory?.tip
          const fromTip = `from step ${shortId(from ?? '')}`
          return (
            <Card key={o.id} id={`opp-${o.id}`} withBorder padding="md" className={hl === o.id ? 'opp-highlight' : undefined}>
              <Group justify="space-between" wrap="nowrap">
                <Text fw={600}>{o.title}</Text>
                <Group gap={4}><Badge variant="light">{KIND_LABEL[o.kind] || o.kind}</Badge><Badge variant="outline" color="gray" size="xs">{o.from?.saved_by || 'analysis'}</Badge></Group>
              </Group>
              <Text size="sm" mt={6}>{o.rationale}</Text>
              {o.supporting_evidence.map((e, i) => (
                <div key={i} className="evidence" style={{ marginTop: 6 }}>
                  <a href="#" onClick={(ev) => { ev.preventDefault(); s.openPage('papers'); s.set({ focused: e.paper, selection: [e.paper] }) }}>{s.papers[e.paper]?.title || e.paper}</a>: “{e.evidence}”
                </div>
              ))}
              <Group gap={4} mt={8}>
                {o.related_methods.map((m) => <Badge key={m} size="xs" color="teal" variant="light" tt="none">{m}</Badge>)}
                {o.related_datasets.map((d) => <Badge key={d} size="xs" color="orange" variant="light" tt="none">{d}</Badge>)}
              </Group>
              {o.novelty_check && <Text size="xs" c="dimmed" mt={6}>Novelty: {o.novelty_check}</Text>}
              <Group mt={10} justify="space-between" align="flex-end" wrap="nowrap">
                <div><Annotations type="opportunity" id={o.id} compact /></div>
                <Group gap={2} wrap="nowrap">
                  <Tooltip label={`New branch ${fromTip}`} openDelay={300}>
                    <ActionIcon size="sm" variant="subtle" color="gray" disabled={!from} aria-label="New branch"
                      onClick={() => s.openDialog({ kind: 'branch', from })}><Icon name="branch" size={15} /></ActionIcon>
                  </Tooltip>
                  <Tooltip label={`Add a method ${fromTip}`} openDelay={300}>
                    <ActionIcon size="sm" variant="subtle" color="gray" disabled={!from} aria-label="Add a method"
                      onClick={() => s.openDialog({ kind: 'method', from })}><Icon name="method" size={15} /></ActionIcon>
                  </Tooltip>
                  <Tooltip label={`Add a dataset ${fromTip}`} openDelay={300}>
                    <ActionIcon size="sm" variant="subtle" color="gray" disabled={!from} aria-label="Add a dataset"
                      onClick={() => s.openDialog({ kind: 'dataset', from })}><Icon name="dataset" size={15} /></ActionIcon>
                  </Tooltip>
                  <Tooltip label={`Add an eval ${fromTip}`} openDelay={300}>
                    <ActionIcon size="sm" variant="subtle" color="gray" disabled={!from} aria-label="Add an eval"
                      onClick={() => s.openDialog({ kind: 'eval', from })}><Icon name="eval" size={15} /></ActionIcon>
                  </Tooltip>
                  <Tooltip label={`Ask a question ${fromTip}`} openDelay={300}>
                    <ActionIcon size="sm" variant="subtle" color="gray" disabled={!from} aria-label="Ask a question"
                      onClick={() => s.openDialog({ kind: 'question', from })}><Icon name="question" size={15} /></ActionIcon>
                  </Tooltip>
                  <Tooltip label={`Fork research ${fromTip}`} openDelay={300}>
                    <ActionIcon size="sm" variant="subtle" color="gray" disabled={!from} aria-label="Fork research"
                      onClick={() => s.openDialog({ kind: 'fork', from })}><Icon name="fork" size={15} /></ActionIcon>
                  </Tooltip>
                  <Tooltip label="Discuss in chat" openDelay={300}>
                    <ActionIcon size="sm" variant="light" color="indigo" aria-label="Discuss in chat"
                      onClick={() => useStore.setState((st) => ({ chat: { ...st.chat, draft: `Critique this opportunity and design the smallest experiment that would test it: "${o.title}" — ${o.rationale}` }, centerView: 'chat' }))}>
                      <Icon name="chat" size={15} />
                    </ActionIcon>
                  </Tooltip>
                </Group>
              </Group>
            </Card>
          )
        })}
      </Stack>
    </ScrollArea>
  )
}
