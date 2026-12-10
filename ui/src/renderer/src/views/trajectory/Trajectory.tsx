// Lineage → Trajectory: the research as a git client shows a repository. Left: branches (✓ checked out,
// ahead/behind main), forks, question and method branches. Middle: one row per step, oldest first (tip at
// the bottom), with a lane graph, branch pills, author, short id and date. Bottom: the selected step.
// Click selects a step; double-click a branch head to check it out; right-click for more.
import { Button, Loader, ScrollArea, Stack, Text, TextInput, Tooltip } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import { AnnotationCounts } from '../../components/Annotations'
import { api } from '../../lib/api'
import { layoutLanes, segPath, type LaneRow, type LaneSeg } from '../../lib/lanes'
import { useStore } from '../../lib/store'
import { BRANCH_ICON, KIND_ICON, branchColors, fullTime, headsByStep, newestFirst, relTime, shortId } from '../../lib/trajectory'
import type { Branch, Step } from '../../lib/types'
import { TrajectoryDialogs, type DialogState } from './Dialogs'
import { StepDetail } from './StepDetail'
import { Icon, type IconName } from '../../components/Icon'

const ROW_H = 26
const LANE_W = 14
const MAX_LANES = 14
const OVERSCAN = 12

export function Trajectory() {
  const t = useStore((s) => s.trajectory)
  const err = useStore((s) => s.trajectoryError)
  const selected = useStore((s) => s.selectedStep)
  const [dlg, setDlg] = useState<DialogState | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; step?: Step; branch?: Branch } | null>(null)
  if (!t) {
    return (
      <Stack align="center" justify="center" h="100%" gap={6} p="md">
        {err ? (
          <>
            <Text size="sm" c="dimmed" ta="center" maw={520}>The trajectory is not available from this backend.</Text>
            <Text size="xs" c="dimmed" ta="center" maw={520} style={{ wordBreak: 'break-word' }}>{err}</Text>
            <Button size="xs" variant="default" onClick={() => useStore.getState().refreshTrajectory()}>Retry</Button>
          </>
        ) : <Loader size="sm" />}
      </Stack>
    )
  }
  const open = (d: DialogState) => { setMenu(null); setDlg(d) }
  return (
    <div className="traj" onClick={() => setMenu(null)}>
      <PanelGroup direction="horizontal" autoSaveId="pmr.trajectory.h">
        <Panel id="sidebar" order={1} defaultSize={22} minSize={14} maxSize={40}>
          <Sidebar onMenu={(e, branch) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, branch }) }} onOpen={open} />
        </Panel>
        <PanelResizeHandle className="resize-handle" />
        <Panel id="main" order={2} minSize={40}>
          <div className="traj-main">
            <Toolbar onOpen={open} />
            <PanelGroup direction="vertical" autoSaveId="pmr.trajectory.v">
              <Panel id="list" order={1} defaultSize={62} minSize={20}>
                <StepList onOpen={open} onMenu={(e, step) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, step }) }} />
              </Panel>
              <PanelResizeHandle className="resize-handle-h" />
              <Panel id="detail" order={2} defaultSize={38} minSize={12}>
                <StepDetail stepId={selected} />
              </Panel>
            </PanelGroup>
          </div>
        </Panel>
      </PanelGroup>
      {menu && <ContextMenu menu={menu} onOpen={open} onClose={() => setMenu(null)} />}
      <TrajectoryDialogs dlg={dlg} onClose={() => setDlg(null)} />
    </div>
  )
}

// ---------------- toolbar ----------------
function Toolbar({ onOpen }: { onOpen: (d: DialogState) => void }) {
  const t = useStore((s) => s.trajectory)!
  const selected = useStore((s) => s.selectedStep)
  const from = selected ?? undefined
  const heads = headsByStep(t)
  const selHead = selected ? heads[selected]?.find((b) => b.name !== t.checked_out) : undefined
  const cur = t.branches.find((b) => b.name === t.checked_out)
  const Tool = ({ icon, label, tip, onClick, disabled }: { icon: IconName; label: string; tip: string; onClick: () => void; disabled?: boolean }) => (
    <Tooltip label={tip} openDelay={400}>
      <Button size="compact-sm" variant="subtle" color="gray" onClick={onClick} disabled={disabled} leftSection={<Icon name={icon} size={15} className="tool-icon" />}>{label}</Button>
    </Tooltip>
  )
  return (
    <div className="traj-toolbar">
      <Tool icon="branch" label="New branch" tip={selected ? `New branch from ${shortId(selected)}` : 'New branch from the tip'} onClick={() => onOpen({ kind: 'branch', from })} />
      <Tool icon="question" label="Ask question" tip="Ask your own question: opens a q/ branch" onClick={() => onOpen({ kind: 'question', from })} />
      <Tool icon="method" label="Add method" tip="Define a method: opens an m/ branch" onClick={() => onOpen({ kind: 'method', from })} />
      <Tool icon="fork" label="Fork" tip={selected ? `Fork the research at ${shortId(selected)}` : 'Fork the research at the tip'} onClick={() => onOpen({ kind: 'fork', from })} />
      <Tool icon="merge" label="Merge" tip="Merge a branch into main" onClick={() => onOpen({ kind: 'merge', branch: selHead?.name ?? (t.checked_out !== 'main' ? t.checked_out : undefined) })}
        disabled={!t.branches.some((b) => b.name !== 'main')} />
      <Tool icon="checkout" label="Checkout" tip={selHead ? `Check out ${selHead.name}` : 'Check out a branch'} onClick={() => onOpen({ kind: 'checkout', branch: selHead?.name })} />
      <div style={{ flex: 1 }} />
      <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
        <span style={{ color: 'var(--mantine-color-text)' }}><Icon name={BRANCH_ICON[cur?.kind ?? 'branch'] ?? 'branch'} size={12} style={{ verticalAlign: -2, marginRight: 3 }} />{t.checked_out}</span> · tip {shortId(t.tip)} · {t.steps.length} steps
      </Text>
    </div>
  )
}

// ---------------- sidebar ----------------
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

function Sidebar({ onMenu, onOpen }: { onMenu: (e: React.MouseEvent, b: Branch) => void; onOpen: (d: DialogState) => void }) {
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
        onClick={() => useStore.getState().selectStep(b.head)} onDoubleClick={() => !current && onOpen({ kind: 'checkout', branch: b.name })} onContextMenu={(e) => onMenu(e, b)}>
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

// ---------------- step list ----------------
function LaneCell({ row, lanes, dotKind }: { row: LaneRow; lanes: number; dotKind: 'tip' | 'merge' | 'normal' }) {
  const w = Math.min(lanes, MAX_LANES) * LANE_W + 6
  const x = (i: number) => 8 + Math.min(i, MAX_LANES - 1) * LANE_W
  const mid = ROW_H / 2
  return (
    <svg width={w} height={ROW_H} className="lane-svg" aria-hidden>
      {row.top.map((s, i) => <path key={`t${i}`} d={segPath(s, x, 0, mid)} stroke={s.color} />)}
      {row.bottom.map((s, i) => <path key={`b${i}`} d={segPath(s, x, mid, ROW_H)} stroke={s.color} />)}
      {dotKind === 'tip' && <circle cx={x(row.lane)} cy={mid} r={6.5} fill="none" stroke={row.color} strokeWidth={1.5} />}
      <circle cx={x(row.lane)} cy={mid} r={dotKind === 'merge' ? 4 : 3.8} fill={dotKind === 'merge' ? 'var(--pmr-surface)' : row.color} stroke={row.color} strokeWidth={dotKind === 'merge' ? 2 : 0} />
    </svg>
  )
}

function StepList({ onOpen, onMenu }: { onOpen: (d: DialogState) => void; onMenu: (e: React.MouseEvent, s: Step) => void }) {
  const t = useStore((s) => s.trajectory)!
  const selected = useStore((s) => s.selectedStep)
  const selectStep = useStore((s) => s.selectStep)
  const ref = useRef<HTMLDivElement>(null)
  const [scroll, setScroll] = useState(0)
  const [height, setHeight] = useState(600)
  const colors = useMemo(() => branchColors(t), [t])
  // Oldest first, like `git log` read top to bottom: scrolling down goes toward the tip.
  const rows = useMemo(() => newestFirst(t.steps).reverse(), [t])
  const layout = useMemo(() => {
    const byId = new Map(t.steps.map((s) => [s.id, s]))
    // layoutLanes lays out newest → oldest (children above their parents); the list renders oldest →
    // newest, the vertical mirror of that, so flip the row order and mirror each row's halves: top gets
    // the old bottom segments and vice versa, with each segment's ends swapped.
    const flip = (s: LaneSeg): LaneSeg => ({ from: s.to, to: s.from, color: s.color })
    const l = layoutLanes(newestFirst(t.steps).map((s) => ({ id: s.id, parents: s.parents.filter((p) => byId.has(p)), color: colors[s.branch] ?? '#868e96' })),
      (id) => colors[byId.get(id)?.branch ?? ''])
    return { rows: l.rows.map((r) => ({ ...r, top: r.bottom.map(flip), bottom: r.top.map(flip) })).reverse(), lanes: l.lanes }
  }, [t, colors])
  const heads = useMemo(() => headsByStep(t), [t])
  const index = useMemo(() => new Map(rows.map((s, i) => [s.id, i])), [rows])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Keep the selected row in view (keyboard, or selection from the sidebar).
  useEffect(() => {
    const el = ref.current
    const i = selected ? index.get(selected) : undefined
    if (!el || i == null) return
    const top = i * ROW_H
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight
  }, [selected, index])
  const start = Math.max(0, Math.floor(scroll / ROW_H) - OVERSCAN)
  const end = Math.min(rows.length, Math.ceil((scroll + height) / ROW_H) + OVERSCAN)
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const i = selected ? index.get(selected) ?? -1 : -1
    const j = Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))
    if (rows[j]) selectStep(rows[j].id)
  }
  return (
    <div className="step-list" ref={ref} tabIndex={0} onKeyDown={onKey} onScroll={(e) => setScroll(e.currentTarget.scrollTop)} aria-label="Steps">
      <div style={{ height: rows.length * ROW_H, position: 'relative' }}>
        {rows.slice(start, end).map((s, k) => {
          const i = start + k
          const lane = layout.rows[i]
          const hs = heads[s.id] ?? []
          const isTip = s.id === t.tip
          const head = hs.find((b) => b.name !== t.checked_out)
          return (
            <div key={s.id} className={`step-row${s.id === selected ? ' selected' : ''}${isTip ? ' tip' : ''}`} style={{ top: i * ROW_H, height: ROW_H }}
              onClick={() => selectStep(s.id)} onDoubleClick={() => head && onOpen({ kind: 'checkout', branch: head.name })} onContextMenu={(e) => { selectStep(s.id); onMenu(e, s) }}>
              <LaneCell row={lane} lanes={layout.lanes} dotKind={isTip ? 'tip' : s.parents.length > 1 ? 'merge' : 'normal'} />
              <div className="step-msg">
                {hs.map((b) => {
                  const cur = b.name === t.checked_out
                  return (
                    <span key={b.name} className={`pill${cur ? ' current' : ''}${b.merged_into ? ' merged' : ''}`} style={{ ['--pill' as any]: colors[b.name] }} title={cur ? `${b.name} — checked out (tip)` : `${b.name} — double-click to check out`}>
                      {cur && <Icon name="check" size={11} strokeWidth={2.5} style={{ verticalAlign: -1, marginRight: 2 }} />}{b.name}
                    </span>
                  )
                })}
                <span className="kind-icon" title={s.kind}><Icon name={KIND_ICON[s.kind] ?? 'note'} size={13} /></span>
                <span className="step-title" style={{ fontWeight: isTip ? 600 : undefined }}>{s.title}</span>
                {s.status === 'verified' && <span className="mark ok" title="verified"><Icon name="verified" size={13} /></span>}
                {s.status === 'disputed' && <span className="mark warn" title="disputed"><Icon name="disputed" size={13} /></span>}
                <AnnotationCounts likes={s.stats?.likes ?? 0} comments={s.stats?.comments ?? 0} />
              </div>
              <span className="step-author">{s.author}</span>
              <span className="step-id">{shortId(s.id)}</span>
              <span className="step-date" title={fullTime(s.at)}>{relTime(s.at)}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ---------------- context menu ----------------
function ContextMenu({ menu, onOpen, onClose }: { menu: { x: number; y: number; step?: Step; branch?: Branch }; onOpen: (d: DialogState) => void; onClose: () => void }) {
  const t = useStore((s) => s.trajectory)!
  const slug = useStore((s) => s.slug)
  const s = useStore.getState()
  const step = menu.step ?? t.steps.find((x) => x.id === menu.branch?.head)
  const branch = menu.branch ?? (step ? headsByStep(t)[step.id]?.find((b) => b.name !== t.checked_out) : undefined)
  const like = async (b: Branch) => {
    onClose()
    try { await api.post(`/api/r/${slug}/annotations`, { target: { type: 'branch', id: b.name }, kind: 'like' }); await s.refreshTrajectory() }
    catch (e) { notifications.show({ color: 'red', title: 'Could not like', message: String((e as Error).message) }) }
  }
  return (
    <div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
      <Text size="xs" c="dimmed" px={10} py={4} truncate maw={260}>{menu.branch ? `Branch ${menu.branch.name}` : step ? `${shortId(step.id)} ${step.title}` : ''}</Text>
      {branch && branch.name !== t.checked_out && <button onClick={() => onOpen({ kind: 'checkout', branch: branch.name })}>Check out {branch.name}</button>}
      {branch && branch.name !== 'main' && !branch.merged_into && <button onClick={() => onOpen({ kind: 'merge', branch: branch.name })}>Merge {branch.name} into main</button>}
      {menu.branch && <button onClick={() => like(menu.branch!)}>Like {menu.branch.name}</button>}
      {menu.branch && <button onClick={() => { s.selectStep(menu.branch!.head); onClose() }}>Comment on {menu.branch.name}…</button>}
      {step && step.id !== t.tip && <button onClick={async () => { onClose(); await s.previewStep(step.id); s.set({ view: 'explorer', tab: 'papers' }) }}>Preview in Explorer</button>}
      {step && <button onClick={() => onOpen({ kind: 'branch', from: step.id })}>New branch from here…</button>}
      {step && <button onClick={() => onOpen({ kind: 'question', from: step.id })}>Ask a question from here…</button>}
      {step && <button onClick={() => onOpen({ kind: 'method', from: step.id })}>Add a method from here…</button>}
      {step && <button onClick={() => onOpen({ kind: 'fork', from: step.id })}>Fork research from here…</button>}
    </div>
  )
}

