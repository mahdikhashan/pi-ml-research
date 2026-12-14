// Right-side panel of the shell: the Explorer subpages (Papers, Questions, Categories, Opportunities),
// the remaining Lineage subpages (Graph, Gaps), Files and Jobs as openable, closable tab-pages. With no page
// open a centered picker list (like Xcode's, one row per page) is shown; once pages are open, "+" is
// a dropdown menu anchored to the tab bar that adds a page without hiding the panel.
import { ActionIcon, Badge, CloseButton, Menu, Text, Tooltip } from '@mantine/core'
import { useState } from 'react'
import { GapMatrix } from '../components/GapMatrix'
import { CitationsPage } from './CitationsPage'
import { SideChatPage } from './SideChatPage'
import { PdfPage } from './PdfPage'
import { FilesPage } from './FilesPage'
import { Popout } from '../components/Popout'
import { Icon, type IconName } from '../components/Icon'
import { useStore, type PageId } from '../lib/store'
import { CategoriesPage, OpportunitiesPage, PapersPage, QuestionsPage } from './Explorer'
import { GraphPage } from './Lineage'
import { JobsPage } from './JobsPage'
import { PreviewBanner } from './trajectory/PreviewBanner'

export const PAGES: { id: PageId; label: string; icon: IconName; desc: string }[] = [
  { id: 'papers', label: 'Papers', icon: 'papers', desc: 'The topic map or the paper list' },
  { id: 'questions', label: 'Questions', icon: 'question', desc: 'Research questions and their answers' },
  { id: 'categories', label: 'Categories', icon: 'categories', desc: 'Paper categories as cards' },
  { id: 'opportunities', label: 'Opportunities', icon: 'opportunity', desc: 'Gaps, conflicts and ideas worth a paper' },
  { id: 'graph', label: 'Graph', icon: 'graph', desc: 'The paper / method / dataset DAG' },
  { id: 'gaps', label: 'Gaps', icon: 'gaps', desc: 'The method × dataset coverage matrix' },
  { id: 'citations', label: 'Citations', icon: 'cite', desc: 'What you will cite, as BibTeX, APA or Markdown' },
  { id: 'sidechat', label: 'Side chat', icon: 'comment', desc: 'Ask about selected text, apart from the main chat' },
  { id: 'pdf', label: 'PDF', icon: 'corpus', desc: 'A paper’s PDF with highlighted passages' },
  { id: 'files', label: 'Files', icon: 'files', desc: 'Code written into the research’s branches' },
  { id: 'jobs', label: 'Jobs', icon: 'analysis', desc: 'Ingest and analysis runs and their output' },
]

function PageBody({ page }: { page: PageId }) {
  if (page === 'papers') return <PapersPage />
  if (page === 'questions') return <QuestionsPage />
  if (page === 'categories') return <CategoriesPage />
  if (page === 'opportunities') return <OpportunitiesPage />
  if (page === 'graph') return <GraphPage />
  if (page === 'gaps') return <div className="gaps-page"><GapMatrix paperIds={null} /></div>
  if (page === 'citations') return <CitationsPage />
  if (page === 'sidechat') return <SideChatPage />
  if (page === 'pdf') return <PdfPage />
  if (page === 'files') return <FilesPage />
  return <JobsPage />
}

/** The pages that live in their own windows (rendered whether or not the side panel is open). */
export function Popouts() {
  const popped = useStore((s) => s.popped)
  const slug = useStore((s) => s.slug)
  if (!slug) return null
  return <>{popped.map((id) => {
    const meta = PAGES.find((x) => x.id === id)!
    return <Popout key={id} page={id} label={meta.label} icon={meta.icon}><PageBody page={id} /></Popout>
  })}</>
}

export function PagesPanel() {
  const all = useStore((s) => s.pages)
  const popped = useStore((s) => s.popped)
  const pages = all.filter((p) => !popped.includes(p))
  // the tab menu opened with a right-click, and where
  const [tabMenu, setTabMenu] = useState<{ page: PageId; x: number; y: number } | null>(null)
  const active = useStore((s) => s.activePage)
  const openPage = useStore((s) => s.openPage)
  const closePage = useStore((s) => s.closePage)
  const movePage = useStore((s) => s.movePage)
  const slug = useStore((s) => s.slug)
  const set = useStore((s) => s.set)
  const running = useStore((s) => Object.values(s.jobs).filter((j) => j.status === 'running' || j.status === 'queued').length)
  const [menuOpen, setMenuOpen] = useState(false)
  // Drag a tab to reorder: `drag` is the tab being moved, `drop` the tab it would land before (null: at the end).
  const [drag, setDrag] = useState<PageId | null>(null)
  const [drop, setDrop] = useState<{ page: PageId | null } | null>(null)
  if (!slug) return <div className="page-panel" />
  if (!pages.length) {
    return (
      <div className="page-panel">
        <div className="page-picker">
          <div className="page-picker-list">
            <Text size="xs" fw={700} c="dimmed" tt="uppercase" mb={4}>Open a page</Text>
            {PAGES.map((p) => (
              <button key={p.id} className="page-picker-item" onClick={() => openPage(p.id)}>
                <Icon name={p.icon} size={17} />
                <span>{p.label}</span>
                <Text size="xs" c="dimmed" style={{ marginLeft: 'auto', maxWidth: '55%' }} truncate>{p.desc}</Text>
              </button>
            ))}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="page-panel">
      <PreviewBanner />
      <div className="page-tabs" onDragOver={(e) => { if (drag) { e.preventDefault(); if (e.target === e.currentTarget) setDrop({ page: null }) } }}
        onDrop={(e) => { e.preventDefault(); if (drag && drop) movePage(drag, drop.page); setDrag(null); setDrop(null) }}>
        {pages.map((p, i) => {
          const meta = PAGES.find((x) => x.id === p)!
          const dropBefore = drag && drop?.page === p && drag !== p
          return (
            <span key={p} draggable
              className={`page-tab${p === active ? ' active' : ''}${drag === p ? ' dragging' : ''}${dropBefore ? ' drop-before' : ''}${drag && drop?.page === null && i === pages.length - 1 && drag !== p ? ' drop-after' : ''}`}
              onClick={() => set({ activePage: p })}
              onContextMenu={(e) => { e.preventDefault(); setTabMenu({ page: p, x: e.clientX, y: e.clientY }) }}
              onDragStart={(e) => { setDrag(p); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', p) }}
              onDragEnd={() => { setDrag(null); setDrop(null) }}
              onDragOver={(e) => {
                if (!drag) return
                e.preventDefault()
                // The left half of a tab drops before it; the right half before the next one (or at the end).
                const r = e.currentTarget.getBoundingClientRect()
                const before = e.clientX < r.left + r.width / 2 ? p : pages[i + 1] ?? null
                if (drop?.page !== before) setDrop({ page: before })
              }}>
              <Icon name={meta.icon} size={13} />
              {meta.label}
              {p === 'jobs' && running > 0 && <Badge size="xs" variant="light" color="indigo">{running}</Badge>}
              <CloseButton size="xs" onClick={(e) => { e.stopPropagation(); closePage(p) }} aria-label={`Close ${meta.label}`} />
            </span>
          )
        })}
        {tabMenu && <TabMenu at={tabMenu} pages={pages} onClose={() => setTabMenu(null)} />}
        <Menu opened={menuOpen} onChange={setMenuOpen} position="bottom-start" offset={6} shadow="md" radius="md" withinPortal>
          <Menu.Target>
            <Tooltip label="Open a page">
              <ActionIcon size="sm" variant="subtle" ml={2} aria-label="Open a page"><Icon name="add" /></ActionIcon>
            </Tooltip>
          </Menu.Target>
          <Menu.Dropdown>
            {PAGES.map((p) => (
              <Menu.Item key={p.id} leftSection={<Icon name={p.icon} size={15} />}
                rightSection={popped.includes(p.id) ? <Icon name="external" size={12} color="var(--pmr-muted)" /> : pages.includes(p.id) ? <Icon name="check" size={12} color="var(--pmr-muted)" /> : undefined}
                onClick={() => openPage(p.id)}>
                {p.label}
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {active && pages.includes(active) && <PageBody page={active} />}
      </div>
    </div>
  )
}

function TabMenu({ at, pages, onClose }: { at: { page: PageId; x: number; y: number }; pages: PageId[]; onClose: () => void }) {
  const { page } = at
  const i = pages.indexOf(page)
  const { closePage, movePage, popOut } = useStore.getState()
  return (
    <Menu opened onChange={(o) => { if (!o) onClose() }} position="bottom-start" offset={2} shadow="md" radius="md" width={210} withinPortal>
      <Menu.Target><span style={{ position: 'fixed', left: at.x, top: at.y }} /></Menu.Target>
      <Menu.Dropdown>
        <Menu.Item onClick={() => closePage(page)}>Close tab</Menu.Item>
        <Menu.Item disabled={pages.length < 2} onClick={() => pages.filter((p) => p !== page).forEach(closePage)}>Close other tabs</Menu.Item>
        <Menu.Item onClick={() => pages.forEach(closePage)}>Close all tabs</Menu.Item>
        <Menu.Divider />
        <Menu.Item disabled={i <= 0} onClick={() => movePage(page, pages[i - 1])}>Move left</Menu.Item>
        <Menu.Item disabled={i >= pages.length - 1} onClick={() => movePage(page, pages[i + 2] ?? null)}>Move right</Menu.Item>
        <Menu.Divider />
        <Menu.Item onClick={() => popOut(page)}>Open in new window</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  )
}
