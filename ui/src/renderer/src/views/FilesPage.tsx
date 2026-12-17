// The Files page: one viewer for what the research holds as files. A tree on the left lists the code the agent
// wrote into a branch (the chat's write_code), the papers that have a PDF and the tables saved from the chat; each
// opens as a tab on the right, the code with highlighted syntax (the agent can open a file here, mark lines in it and
// edit it; the view follows each new version), the PDF in its reader, a table with search and sorting.
import { ActionIcon, Group, Loader, ScrollArea, Select, Text, TextInput, Tooltip } from '@mantine/core'
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Icon } from '../components/Icon'
import { api, enc } from '../lib/api'
import { highlightLines } from '../lib/highlight'
import { useStore } from '../lib/store'
import { PdfTab, PdfViews } from './PdfPage'
import { TableView } from './TableView'
import type { TableDoc } from '../lib/tables'

interface CodeFile { path: string; content: string; note?: string; paper_id?: string }

// The files of a branch at a step (a new step can be a new version of a file); kept so a tab switch does not refetch.
const cache = new Map<string, CodeFile[]>()
function useCodeFiles(slug: string | null, branch: string | undefined, tip: string | undefined): CodeFile[] | null {
  const key = `${slug}|${branch}|${tip}`
  const [files, setFiles] = useState<CodeFile[] | null>(cache.get(key) ?? null)
  useEffect(() => {
    if (!slug || !branch) return setFiles(null)
    const hit = cache.get(key)
    if (hit) return setFiles(hit)
    let live = true
    api.get<{ files: CodeFile[] }>(`/api/r/${slug}/code?branch=${enc(branch)}`).then(
      (r) => {
        for (const k of cache.keys()) if (k.startsWith(`${slug}|${branch}|`)) cache.delete(k) // older versions
        cache.set(key, r.files)
        if (live) setFiles(r.files)
      },
      () => { if (live) setFiles([]) }
    )
    return () => { live = false }
  }, [key])
  return files
}

interface TNode { name: string; path: string; children: TNode[] | null }

/** The paths as a tree: folders first, then files, each sorted by name. */
function treeOf(paths: string[]): TNode[] {
  const root: TNode = { name: '', path: '', children: [] }
  for (const p of paths) {
    let at = root
    const parts = p.split('/')
    parts.forEach((name, i) => {
      const path = parts.slice(0, i + 1).join('/')
      const last = i === parts.length - 1
      let next = at.children!.find((c) => c.name === name && (c.children === null) === last)
      if (!next) { next = { name, path, children: last ? null : [] }; at.children!.push(next) }
      at = next
    })
  }
  const order = (n: TNode) => { n.children?.sort((a, b) => (a.children ? 0 : 1) - (b.children ? 0 : 1) || a.name.localeCompare(b.name)); n.children?.forEach(order) }
  order(root)
  return root.children!
}

const PAPERS = '\u0001papers'
const TABLES = '\u0001tables'

export function FilesPage() {
  const slug = useStore((s) => s.slug)
  const file = useStore((s) => s.file)
  const codeTabs = useStore((s) => s.codeTabs)
  const viewing = useStore((s) => s.viewing)
  const pdfs = useStore((s) => s.pdfs)
  const pdf = useStore((s) => s.pdf?.paper)
  const tables = useStore((s) => s.tables)
  const tableActive = useStore((s) => s.tableActive)
  const savedTables = useStore((s) => s.savedTables)
  const showTree = useStore((s) => s.fileTree)
  const branches = useStore((s) => s.trajectory?.branches)
  const current = useStore((s) => s.trajectory?.checked_out)
  const tip = useStore((s) => s.trajectory?.tip)
  const [chosen, setChosen] = useState<string | undefined>(undefined) // the tree's branch; none: the checked-out one
  const [filter, setFilter] = useState('')
  const [closed, setClosed] = useState<Set<string>>(new Set()) // folders folded away
  const treeBranch = chosen ?? current
  const files = useCodeFiles(slug, treeBranch, tip)
  useEffect(() => { setChosen(undefined); setFilter('') }, [slug])

  const active = file ? codeTabs.find((t) => t.path === file.path && t.branch === file.branch) ?? { path: file.path, branch: file.branch } : codeTabs[codeTabs.length - 1]
  const table = viewing === 'table' ? tables.find((t) => t.id === tableActive) : undefined
  const showPdf = viewing === 'pdf' && !!pdf
  const showCode = !showPdf && !table && !!active
  const open = (path: string) => useStore.getState().openFile(path, treeBranch === current ? undefined : treeBranch)
  const toggleTree = () => { localStorage.setItem('pmr.fileTree', showTree ? '0' : '1'); useStore.setState({ fileTree: !showTree }) }

  return (
    <div className="files-page">
      <div className="pdf-tabs" role="tablist" aria-label="Open files">
        {pdfs.map((p) => <PdfTab key={p} paper={p} on={showPdf && p === pdf} />)}
        {codeTabs.map((t) => {
          const on = showCode && active?.path === t.path && active.branch === t.branch
          const name = t.path.split('/').pop()!
          return (
            <div key={`${t.branch}|${t.path}`} className={`pdf-tab${on ? ' on' : ''}`}>
              <button type="button" role="tab" aria-selected={on} className="pdf-tab-name" title={t.branch ? `${t.path} (${t.branch})` : t.path}
                onClick={() => useStore.getState().openFile(t.path, t.branch)}>{name}</button>
              <button type="button" className="pdf-tab-close" aria-label={`Close ${name}`} onClick={() => useStore.getState().closeCode(t.path, t.branch)}><Icon name="close" size={11} /></button>
            </div>
          )
        })}
        {tables.map((t) => {
          const on = t.id === table?.id
          return (
            <div key={t.id} className={`pdf-tab${on ? ' on' : ''}`}>
              <button type="button" role="tab" aria-selected={on} className="pdf-tab-name" title={t.title} onClick={() => useStore.getState().openTable(t)}>{t.title}</button>
              <button type="button" className="pdf-tab-close" aria-label={`Close ${t.title}`} onClick={() => useStore.getState().closeTable(t.id)}><Icon name="close" size={11} /></button>
            </div>
          )
        })}
        <Tooltip label={showTree ? 'Hide the file list' : 'Show the file list'}>
          <ActionIcon size="sm" variant="subtle" color="gray" ml="auto" style={{ flexShrink: 0 }} onClick={toggleTree} aria-label={showTree ? 'Hide the file list' : 'Show the file list'}><Icon name="panelLeft" size={14} /></ActionIcon>
        </Tooltip>
      </div>
      <div className="files-body">
        {showTree && (
          <Tree files={files} branches={(branches ?? []).map((b) => b.name)} branch={treeBranch} onBranch={(b) => setChosen(b === current ? undefined : b)}
            filter={filter} onFilter={setFilter} closed={closed} onClosed={setClosed} onOpen={open}
            tables={savedTables} activeTable={table?.id}
            activePath={showCode && active && (active.branch ?? current) === treeBranch ? active.path : undefined} activePdf={showPdf ? pdf : undefined} />
        )}
        <div className="files-main">
          <PdfViews visible={showPdf} />
          {table && <TableView key={table.id} doc={table} />}
          {showCode && active && <CodeView key={`${active.branch}|${active.path}`} path={active.path} branch={active.branch} />}
          {!showPdf && !showCode && !table && <Text size="sm" c="dimmed" p="md">Choose a file or a paper from the list. Code appears here once the chat writes some (/implement, /reproduce).</Text>}
        </div>
      </div>
    </div>
  )
}

function Tree({ files, branches, branch, onBranch, filter, onFilter, closed, onClosed, onOpen, activePath, activePdf, tables, activeTable }: {
  files: CodeFile[] | null; branches: string[]; branch: string | undefined; onBranch: (b: string) => void
  filter: string; onFilter: (q: string) => void; closed: Set<string>; onClosed: (c: Set<string>) => void; onOpen: (path: string) => void
  activePath?: string; activePdf?: string; tables: TableDoc[]; activeTable?: string
}) {
  const papers = useStore((s) => s.papers)
  const q = filter.trim().toLowerCase()
  const nodes = useMemo(() => treeOf((files ?? []).map((f) => f.path).filter((p) => !q || p.toLowerCase().includes(q))), [files, q])
  // papers read from a PDF (the literature corpus has none)
  const own = useMemo(() => Object.values(papers).filter((p) => p.origin !== 'corpus' && (!q || p.title.toLowerCase().includes(q))).sort((a, b) => a.title.localeCompare(b.title)), [papers, q])
  const mine = useMemo(() => tables.filter((t) => !q || t.title.toLowerCase().includes(q)), [tables, q])
  const fold = (key: string) => { const n = new Set(closed); if (!n.delete(key)) n.add(key); onClosed(n) }
  const isOpen = (key: string) => !!q || !closed.has(key)
  const row = (n: TNode, depth: number): ReactElement => n.children ? (
    <div key={n.path}>
      <button type="button" className="files-row" style={{ paddingLeft: 8 + depth * 12 }} onClick={() => fold(n.path)} aria-expanded={isOpen(n.path)}>
        <Icon name={isOpen(n.path) ? 'chevronDown' : 'chevronRight'} size={12} /><span>{n.name}</span>
      </button>
      {isOpen(n.path) && n.children.map((c) => row(c, depth + 1))}
    </div>
  ) : (
    <button key={n.path} type="button" className={`files-row${activePath === n.path ? ' on' : ''}`}
      style={{ paddingLeft: 8 + depth * 12 + 16 }} aria-current={activePath === n.path} onClick={() => onOpen(n.path)} title={n.path}>
      <Icon name="files" size={13} /><span>{n.name}</span>
    </button>
  )
  return (
    <aside className="files-tree">
      <Select size="xs" aria-label="Branch" leftSection={<Icon name="branch" size={13} />} value={branch ?? null} allowDeselect={false}
        data={branches} onChange={(b) => b && onBranch(b)} m={6} mb={0} />
      <TextInput size="xs" m={6} placeholder="Filter files" leftSection={<Icon name="search" size={13} />} value={filter} onChange={(e) => onFilter(e.currentTarget.value)} aria-label="Filter files" />
      <ScrollArea style={{ flex: 1, minHeight: 0 }} type="auto">
        {!files ? <Loader size="xs" m="sm" /> : (
          <>
            {nodes.map((n) => row(n, 0))}
            {!files.length && !q && <Text size="xs" c="dimmed" px="sm" py={6}>No code on this branch yet.</Text>}
          </>
        )}
        {own.length > 0 && (
          <div>
            <button type="button" className="files-row" onClick={() => fold(PAPERS)} aria-expanded={isOpen(PAPERS)}>
              <Icon name={isOpen(PAPERS) ? 'chevronDown' : 'chevronRight'} size={12} /><span>Papers ({own.length})</span>
            </button>
            {isOpen(PAPERS) && own.map((p) => (
              <button key={p.id} type="button" className={`files-row${activePdf === p.id ? ' on' : ''}`} style={{ paddingLeft: 24 }} title={p.title} aria-current={activePdf === p.id}
                onClick={() => useStore.getState().openPdf(p.id)}>
                <Icon name="papers" size={13} /><span>{p.title}</span>
              </button>
            ))}
          </div>
        )}
        {mine.length > 0 && (
          <div>
            <button type="button" className="files-row" onClick={() => fold(TABLES)} aria-expanded={isOpen(TABLES)}>
              <Icon name={isOpen(TABLES) ? 'chevronDown' : 'chevronRight'} size={12} /><span>Tables ({mine.length})</span>
            </button>
            {isOpen(TABLES) && mine.map((t) => (
              <button key={t.id} type="button" className={`files-row${activeTable === t.id ? ' on' : ''}`} style={{ paddingLeft: 24 }} title={t.title} aria-current={activeTable === t.id}
                onClick={() => useStore.getState().openTable(t)}>
                <Icon name="gaps" size={13} /><span>{t.title}</span>
              </button>
            ))}
          </div>
        )}
      </ScrollArea>
    </aside>
  )
}

function CodeView({ path, branch }: { path: string; branch?: string }) {
  const slug = useStore((s) => s.slug)
  const mark = useStore((s) => (s.file && s.file.path === path && s.file.branch === branch ? s.file : null))
  const current = useStore((s) => s.trajectory?.checked_out)
  const tip = useStore((s) => s.trajectory?.tip)
  const files = useCodeFiles(slug, branch ?? current, tip)
  const open = files?.find((f) => f.path === path)
  const [copied, setCopied] = useState(false)
  const marked = useRef<HTMLSpanElement>(null)
  const lines = useMemo(() => (open ? highlightLines(open.path, open.content) : []), [open?.path, open?.content])
  useEffect(() => { marked.current?.scrollIntoView({ block: 'center' }) }, [mark?.n, !!open])
  const copy = async () => {
    await navigator.clipboard.writeText(open!.content)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  if (!files) return <Loader size="sm" m="md" />
  if (!open) return <Text size="sm" c="dimmed" p="md">{path} is not on {branch ?? current}.</Text>
  return (
    <>
      <Group gap={6} px="sm" py={6} wrap="nowrap">
        <Text size="xs" c="dimmed" truncate style={{ flex: 1 }}>{open.note ?? open.path}</Text>
        <Tooltip label={copied ? 'Copied' : 'Copy the file'}>
          <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => void copy()} aria-label="Copy the file"><Icon name={copied ? 'check' : 'copy'} size={14} /></ActionIcon>
        </Tooltip>
      </Group>
      <pre className="files-code">
        <code>
          {lines.map((line, i) => {
            const on = mark?.start !== undefined && i + 1 >= mark.start && i + 1 <= (mark.end ?? mark.start)
            // highlight.js escapes the file's text, so the only tags here are its own
            return <span key={i} ref={on && i + 1 === mark!.start ? marked : undefined} className={on ? 'files-line on' : 'files-line'} dangerouslySetInnerHTML={{ __html: `${line}\n` }} />
          })}
        </code>
      </pre>
    </>
  )
}
