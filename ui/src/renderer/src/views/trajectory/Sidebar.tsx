// The trajectory navigation shown in the left rail (opened from the TopBar): filter, then Branches
// (✓ checked out, ahead↑/behind↓ of main), Forks, question branches (q/) and method branches (m/).
// Click selects the branch head; double-click checks out; right-click opens the branch menu.
import { ScrollArea, Text, TextInput } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useState } from 'react'
import { AnnotationCounts } from '../../components/Annotations'
import { Icon } from '../../components/Icon'
import { useStore } from '../../lib/store'
import { BRANCH_ICON, branchColors, shortId } from '../../lib/trajectory'
import type { Branch } from '../../lib/types'

function Section({ title, count, children, initial = true }: { title: string; count?: number; children: React.ReactNode; initial?: boolean }) {
  const [open, setOpen] = useState(initial)
  return (
    <div className="side-section">
      <button className="side-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} className="chev" />{title}{count != null && <span className="side-count">{count}</span>}
      </button>
      {open && children}
    </div>
  )
}

export function Sidebar() {
  const t = useStore((s) => s.trajectory)!
  const selected = useStore((s) => s.selectedStep)
  const researches = useStore((s) => s.researches)
  const [filter, setFilter] = useState('')
  const colors = branchColors(t)
  const f = filter.trim().toLowerCase()
  const match = (b: Branch) => !f || b.name.toLowerCase().includes(f) || (b.title || '').toLowerCase().includes(f)
  const branches = t.branches.filter(match)
  const questions = branches.filter((b) => b.kind === 'question')
  const methods = branches.filter((b) => b.kind === 'method')
  const nameOf = (slug: string, fallback: string) => researches.find((r) => r.slug === slug)?.name || fallback || slug
  const openResearch = (slug: string) => {
    if (!researches.some((r) => r.slug === slug)) return notifications.show({ color: 'red', title: 'Research not found', message: slug })
    void useStore.getState().openResearch(slug)
  }
  const Row = ({ b, label }: { b: Branch; label?: string }) => {
    const current = b.name === t.checked_out
    return (
      <div className={`side-row${selected === b.head ? ' selected' : ''}${b.merged_into ? ' merged' : ''}`} title={b.title || b.name}
        onClick={() => useStore.getState().selectStep(b.head)}
        onDoubleClick={() => !current && useStore.getState().openDialog({ kind: 'checkout', branch: b.name })}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); useStore.getState().openCtxMenu({ x: e.clientX, y: e.clientY, branchName: b.name }) }}>
        <span className="side-check">{current && <Icon name="check" size={12} strokeWidth={2.5} />}</span>
        <span className="side-icon" style={{ color: colors[b.name] }}><Icon name={BRANCH_ICON[b.kind] ?? 'branch'} size={13} /></span>
        <span className="side-name" style={{ fontWeight: current ? 600 : 400 }}>{label ?? b.name}</span>
        <AnnotationCounts likes={b.stats?.likes ?? 0} comments={b.stats?.comments ?? 0} />
        {b.merged_into ? <span className="side-ab" title={`Merged into ${b.merged_into}`}>merged</span>
          : (b.ahead > 0 || b.behind > 0) && b.name !== 'main' && <span className="side-ab" title={`${b.behind} behind, ${b.ahead} ahead of main`}>{b.behind > 0 && `${b.behind}↓`}{b.ahead > 0 && `${b.ahead}↑`}</span>}
      </div>
    )
  }
  return (
    <div className="traj-side">
      <div style={{ padding: '8px 8px 4px' }}>
        <TextInput size="xs" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.currentTarget.value)} leftSection={<Icon name="search" size={12} />} />
      </div>
      <ScrollArea style={{ flex: 1, minHeight: 0 }}>
        <Section title="Branches" count={branches.length}>
          {branches.map((b) => <Row key={b.name} b={b} />)}
          {!branches.length && <Text size="xs" c="dimmed" px={28} py={4}>No branch matches.</Text>}
        </Section>
        <Section title="Forks" count={(t.forked_from ? 1 : 0) + t.forks.length}>
          {t.forked_from && (
            <div className="side-row" onClick={() => openResearch(t.forked_from!.research)} title={`Forked from ${t.forked_from.research} at ${shortId(t.forked_from.step)}`}>
              <span className="side-check" /><span className="side-icon"><Icon name="forkedFrom" size={13} /></span>
              <span className="side-name">from {nameOf(t.forked_from.research, t.forked_from.name)}</span><span className="side-ab">{shortId(t.forked_from.step)}</span>
            </div>
          )}
          {t.forks.map((f) => (
            <div key={f.research} className="side-row" onClick={() => openResearch(f.research)} title={`Open ${f.research} (forked at ${shortId(f.step)})`}>
              <span className="side-check" /><span className="side-icon"><Icon name="fork" size={13} /></span>
              <span className="side-name">{nameOf(f.research, f.name)}</span><span className="side-ab">{shortId(f.step)}</span>
            </div>
          ))}
          {!t.forked_from && !t.forks.length && <Text size="xs" c="dimmed" px={28} py={4}>No forks. Use Fork to start a research from a step.</Text>}
        </Section>
        <Section title="Questions" count={questions.length}>
          {questions.map((b) => <Row key={b.name} b={b} label={b.title || b.name} />)}
          {!questions.length && <Text size="xs" c="dimmed" px={28} py={4}>Ask a question to open a q/ branch.</Text>}
        </Section>
        <Section title="Methods" count={methods.length}>
          {methods.map((b) => <Row key={b.name} b={b} label={b.title || b.name} />)}
          {!methods.length && <Text size="xs" c="dimmed" px={28} py={4}>Add a method to open an m/ branch.</Text>}
        </Section>
      </ScrollArea>
    </div>
  )
}
