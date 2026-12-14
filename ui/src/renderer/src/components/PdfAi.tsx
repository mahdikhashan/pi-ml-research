// The interactive layer of the PDF viewer: the button that reads the paper, and what can then be clicked on its
// pages (figures, tables, formulas, citations, authors, code links) or is marked (questions, contributions).
import { Anchor, Badge, Button, Group, Menu, Modal, ScrollArea, SegmentedControl, Stack, Text, Tooltip, UnstyledButton } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useEffect, useState } from 'react'
import { api, apiBase, enc } from '../lib/api'
import type { Mentionable } from '../lib/paperMentions'
import { loadPdfAi, paperAi, startPdfAi, stopPdfAi, togglePdfAi, usePdfAiStore, type PageAi, type PaperInfo, type Region } from '../lib/pdfAi'
import { useStore } from '../lib/store'
import { cite } from '../views/CitationsPage'
import { postMessage } from '../views/trajectory/ChatFeed'
import { Icon } from './Icon'
import { PaperMenuItems } from './PaperChip'

const box = (r: number[]) => ({ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${(r[2] - r[0]) * 100}%`, height: `${(r[3] - r[1]) * 100}%` })
const titleKey = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** The viewer's handle on what was read of a paper (lib/pdfAi.ts keeps it). */
export function usePdfAi(slug: string | null, paper: string | undefined) {
  const { info, pages, running, status, shown } = usePdfAiStore(paperAi(slug, paper))
  useEffect(() => { if (slug && paper) void loadPdfAi(slug, paper) }, [slug, paper])
  const start = async () => { if (slug && paper) await startPdfAi(slug, paper) }
  const stop = () => { if (slug && paper) stopPdfAi(slug, paper) }
  const toggle = () => { if (slug && paper) togglePdfAi(slug, paper) }
  const done = !!info && Object.keys(pages).length === info.pages
  const busy = running !== null || status.endsWith('…') // "Page 3 of 22" or "Getting the model…"
  return { info, pages, busy, status, shown, done, start, stop, toggle }
}

export function MagicButton({ ai }: { ai: ReturnType<typeof usePdfAi> }) {
  const busy = ai.busy
  const label = busy ? 'Stop reading' : ai.done ? (ai.shown ? 'Hide what was found' : 'Show what was found') : 'Make this paper interactive'
  const note = ai.status || (ai.shown && ai.done ? Object.values(ai.pages).flatMap((p) => p.notes)[0] ?? '' : '')
  return (
    <div className="pdf-magic">
      {note && <Text size="xs" className="pdf-magic-status" role="status">{note}</Text>}
      <Tooltip label={label} position="left">
        <UnstyledButton className={`pdf-magic-btn${busy ? ' busy' : ''}`} aria-label={label} onClick={() => (busy ? ai.stop() : ai.done ? ai.toggle() : void ai.start())}>
          <Icon name={busy ? 'stop' : 'magic'} size={20} />
        </UnstyledButton>
      </Tooltip>
    </div>
  )
}

/** A reference as a paper the app can act on: its arXiv id if it has one, and whether it is already in the research. */
function useMentionable() {
  const papers = useStore((s) => s.papers)
  return (title: string, year?: number | null, arxiv?: string | null): Mentionable => {
    const id = arxiv ? `arxiv:${arxiv}` : `ref:${titleKey(title).slice(0, 80)}`
    const mine = papers[id] ?? Object.values(papers).find((p) => titleKey(p.title) === titleKey(title))
    return { id, title, year: year ?? undefined, inResearch: mine?.id }
  }
}

const related = (text: string) => { useStore.setState({ centerView: 'chat' }); void postMessage(text, [], {}, true) }

export function PageLayer({ data, paper, onAuthor }: { data: PageAi; paper: string; onAuthor: (name: string) => void }) {
  const slug = useStore((s) => s.slug)
  const mentionable = useMentionable()
  const ask = async (r: Region) => {
    const what = r.caption || `the ${r.kind} on page ${data.page}`
    const { path } = await api.post<{ path: string }>(`/api/r/${slug}/pdf/attach`, { paper, page: data.page, rect: r.rect })
    const url = `${apiBase()}/api/r/${slug}/attachments/${path.split(/[\\/]/).pop()}`
    // a PDF's maths text often has glyphs it cannot spell: only pass it on when it is readable
    const reads = r.kind === 'formula' && r.text && !r.text.includes('\uFFFD') ? `, reads: ${r.text.slice(0, 200)}` : ''
    const text = `About ${what.length > 140 ? `${what.slice(0, 137)}…` : what} (${paper}, page ${data.page}${reads}): `
    useStore.getState().attachToChat([{ path, url }], text)
    const label = what.length > 40 ? `${what.slice(0, 40)}…` : what
    useStore.setState({ pdfPick: { paper, page: data.page, kind: r.kind, label, text: `${r.caption} ${r.text}`.trim().slice(0, 1500) }, focused: null, selection: [] })
  }
  return (
    <>
      {data.marks.map((m, i) => m.rects.map((r, j) => m.kind === 'code'
        ? <a key={`m${i}-${j}`} className="pdf-ai code" style={box(r)} href={m.url} target="_blank" rel="noreferrer" title={`Source code: ${m.url}`} aria-label={`Source code: ${m.url}`} />
        : <div key={`m${i}-${j}`} className={`pdf-ai ${m.kind}`} style={box(r)} title={m.kind === 'question' ? 'Research question' : 'Contribution'} />))}
      {data.regions.map((r) => (
        <div key={r.id} className={`pdf-ai region ${r.kind}`} style={box(r.rect)}>
          <button type="button" className="pdf-ai-ask" onClick={() => void ask(r)} aria-label={`Ask about this ${r.kind}`}>
            <Icon name="chat" size={11} />Ask about this {r.kind}
          </button>
        </div>
      ))}
      {data.citations.map((c, i) => c.rects.map((r, j) => {
        const paperRef = mentionable(c.title, c.year, c.arxiv)
        return (
          <Menu key={`c${i}-${j}`} position="bottom-start" shadow="md" width={340}>
            <Menu.Target><button type="button" className="pdf-ai cite" style={box(r)} aria-label={`Cited: ${c.title}`} title={c.title} /></Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>
                <Text size="xs" fw={600} c="var(--mantine-color-text)" lineClamp={3}>{c.title}</Text>
                <Text size="xs" c="dimmed" lineClamp={4}>{c.entry}</Text>
              </Menu.Label>
              <PaperMenuItems paper={paperRef} onRelated={related} openable />
            </Menu.Dropdown>
          </Menu>
        )
      }))}
      {data.authors.map((a) => a.rects.map((r, j) => (
        <button key={`${a.name}-${j}`} type="button" className="pdf-ai author" style={box(r)} onClick={() => onAuthor(a.name)} title={`${a.name}: their papers`} aria-label={`Papers by ${a.name}`} />
      )))}
    </>
  )
}

/** Venue tag and the authors, above the pages. */
export function PaperTags({ info, onAuthor }: { info: PaperInfo; onAuthor: (name: string) => void }) {
  return (
    <Group gap={6} wrap="wrap">
      {info.venue.name && <Tooltip label={`From ${info.venue.source}`}><Badge variant="light" size="sm" tt="none">{info.venue.name}</Badge></Tooltip>}
      {info.authors.slice(0, 12).map((a) => <Anchor key={a} component="button" size="xs" onClick={() => onAuthor(a)}>{a}</Anchor>)}
      {info.authors.length > 12 && <Text size="xs" c="dimmed">+{info.authors.length - 12} more</Text>}
    </Group>
  )
}

interface FoundPaper { id: string; title: string; year?: number; venue?: string | null; abstract?: string; has_pdf?: boolean }
interface AuthorPapers { name: string; in_research: (FoundPaper & { authors: string[] })[]; elsewhere: FoundPaper[]; corpus: FoundPaper[] }

export function AuthorModal({ name, onClose, onAuthor }: { name: string | null; onClose: () => void; onAuthor: (name: string) => void }) {
  const slug = useStore((s) => s.slug)
  const [data, setData] = useState<AuthorPapers | null>(null)
  const [view, setView] = useState('list')
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => {
    setData(null)
    setPicked(null)
    if (name && slug) api.get<AuthorPapers>(`/api/r/${slug}/author?name=${enc(name)}`).then(setData, () => setData({ name, in_research: [], elsewhere: [], corpus: [] }))
  }, [name, slug])
  const open = (id: string) => { useStore.setState({ focused: id }); onClose() }
  const list = (title: string, rows: FoundPaper[], inResearch = false) => !!rows.length && (
    <Stack gap={4}>
      <Text size="xs" fw={600} c="dimmed" tt="uppercase">{title} ({rows.length})</Text>
      {rows.map((p) => <AuthorPaper key={p.id} paper={p} inResearch={inResearch} open={picked === p.id} onToggle={() => setPicked(picked === p.id ? null : p.id)} onClose={onClose} />)}
    </Stack>
  )
  return (
    <Modal opened={!!name} onClose={onClose} title={name} size="lg">
      {!data ? <Text size="sm" c="dimmed">Looking…</Text> : (
        <Stack gap="sm">
          <SegmentedControl size="xs" value={view} onChange={setView} data={[{ value: 'list', label: 'Papers' }, { value: 'graph', label: 'Graph in this research' }]} />
          {view === 'list' ? (
            <ScrollArea.Autosize mah={420}>
              <Stack gap="md">
                {list('In this research', data.in_research, true)}
                {list('In your other researches', data.elsewhere)}
                {list('In the literature corpus', data.corpus)}
                {!data.in_research.length && !data.elsewhere.length && !data.corpus.length && <Text size="sm" c="dimmed">No other papers found.</Text>}
                <Text size="xs" c="dimmed">Matched by name only: different people with the same name are not told apart.</Text>
              </Stack>
            </ScrollArea.Autosize>
          ) : <AuthorGraph data={data} onPaper={open} onAuthor={onAuthor} />}
        </Stack>
      )}
    </Modal>
  )
}

/** One of an author's papers: a click shows what it is about and what can be done with it. */
function AuthorPaper({ paper, inResearch, open, onToggle, onClose }: { paper: FoundPaper; inResearch: boolean; open: boolean; onToggle: () => void; onClose: () => void }) {
  const slug = useStore((s) => s.slug)
  const busy = useStore((s) => s.chat.busy)
  const [adding, setAdding] = useState(false)
  // library papers have an id that adds and cites them; the corpus only knows the title
  const known = /^(arxiv|s2|local):/.test(paper.id)
  const arxiv = paper.id.startsWith('arxiv:') ? paper.id.slice(6) : null
  const add = async () => {
    setAdding(true)
    try {
      await api.post(`/api/r/${slug}/papers`, { inputs: [known ? paper.id : paper.title] })
      notifications.show({ title: 'Adding to the research', message: paper.title })
    } catch (e) {
      setAdding(false)
      notifications.show({ color: 'red', title: 'Could not add the paper', message: String((e as Error)?.message ?? e).slice(0, 300) })
    }
  }
  const then = (f: () => void) => () => { onClose(); f() }
  return (
    <div>
      <UnstyledButton className="author-paper" aria-expanded={open} onClick={onToggle}>
        <Text size="sm">{paper.title}{paper.year ? ` (${paper.year})` : ''}</Text>
      </UnstyledButton>
      {open && (
        <Stack gap={6} pl="sm" pt={4} pb={6}>
          {paper.venue && <Text size="xs" c="dimmed">{paper.venue.toUpperCase()}</Text>}
          {paper.abstract && <Text size="xs" lineClamp={6}>{paper.abstract}</Text>}
          <Group gap={6}>
            {inResearch
              ? <Button size="compact-xs" onClick={then(() => useStore.setState({ focused: paper.id }))}>Details</Button>
              : <Button size="compact-xs" disabled={adding} onClick={() => void add()}>{adding ? 'Adding…' : 'Add to research'}</Button>}
            {paper.has_pdf
              ? <Button size="compact-xs" variant="default" onClick={then(() => useStore.getState().openPdf(paper.id))}>Read PDF</Button>
              : <Button size="compact-xs" variant="default" component="a" target="_blank" rel="noreferrer" href={arxiv ? `https://arxiv.org/pdf/${arxiv}` : `https://arxiv.org/search/?searchtype=title&query=${enc(paper.title)}`}>{arxiv ? 'PDF on arXiv' : 'Find on arXiv'}</Button>}
            <Button size="compact-xs" variant="default" disabled={busy} onClick={then(() => void postMessage(`Find papers related to “${paper.title}”${arxiv ? ` (${paper.id})` : ''}.`, [], {}, true, 'chat'))}>Find related</Button>
            <Button size="compact-xs" variant="default" onClick={() => void cite(known ? { paper_id: paper.id, title: paper.title, year: paper.year } : { title: paper.title, year: paper.year })}>Cite</Button>
          </Group>
        </Stack>
      )}
    </div>
  )
}

/** The author in the middle, their papers in this research around them, co-authors outside. */
function AuthorGraph({ data, onPaper, onAuthor }: { data: AuthorPapers; onPaper: (id: string) => void; onAuthor: (name: string) => void }) {
  const papers = data.in_research.slice(0, 10)
  if (!papers.length) return <Text size="sm" c="dimmed">No paper by {data.name} in this research.</Text>
  const at = (i: number, n: number, r: number) => [300 + r * Math.cos((2 * Math.PI * i) / n - Math.PI / 2), 230 + r * Math.sin((2 * Math.PI * i) / n - Math.PI / 2)]
  const co = [...new Set(papers.flatMap((p) => p.authors).filter((a) => titleKey(a) !== titleKey(data.name)))].slice(0, 24)
  const paperAt = papers.map((_, i) => at(i, papers.length, papers.length === 1 ? 90 : 105))
  const coAt = co.map((_, i) => at(i + 0.5, co.length, 200))
  const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
  return (
    <svg viewBox="0 0 600 460" style={{ width: '100%' }} role="img" aria-label={`Papers and co-authors of ${data.name}`}>
      {papers.map((p, i) => <line key={p.id} x1={300} y1={230} x2={paperAt[i][0]} y2={paperAt[i][1]} className="graph-edge" />)}
      {co.map((a, j) => papers.map((p, i) => p.authors.includes(a) && <line key={`${a}-${p.id}`} x1={paperAt[i][0]} y1={paperAt[i][1]} x2={coAt[j][0]} y2={coAt[j][1]} className="graph-edge faint" />))}
      {co.map((a, j) => (
        <g key={a} className="graph-node co" onClick={() => onAuthor(a)}>
          <circle cx={coAt[j][0]} cy={coAt[j][1]} r={5} />
          <text x={coAt[j][0]} y={coAt[j][1] - 9} textAnchor="middle">{short(a, 18)}</text>
        </g>
      ))}
      {papers.map((p, i) => (
        <g key={p.id} className="graph-node paper" onClick={() => onPaper(p.id)}>
          <title>{p.title}</title>
          <rect x={paperAt[i][0] - 58} y={paperAt[i][1] - 12} width={116} height={24} rx={6} />
          <text x={paperAt[i][0]} y={paperAt[i][1] + 4} textAnchor="middle">{short(p.title, 20)}</text>
        </g>
      ))}
      <circle cx={300} cy={230} r={11} className="graph-self" />
      <text x={300} y={258} textAnchor="middle" className="graph-self-label">{data.name}</text>
    </svg>
  )
}
