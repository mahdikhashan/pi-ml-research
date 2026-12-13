// The app's center pane. A slim subbar shows the checked-out branch/tip and a
// Timeline | Chat switch: either the step list (oldest first, lane graph, branch pills) or the
// PR-style chat feed fills the pane below. Branch/question/method navigation lives in the left rail;
// the small icon row on the last assistant reply is the next-step affordance.
import { ActionIcon, Button, Loader, Menu, SegmentedControl, Stack, Text, Tooltip } from '@mantine/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AnnotationCounts } from '../../components/Annotations'
import { layoutLanes, segPath, type LaneRow, type LaneSeg } from '../../lib/lanes'
import { useStore, type CenterView } from '../../lib/store'
import { BRANCH_ICON, KIND_ICON, branchColors, fullTime, headsByStep, newestFirst, relTime, shortId } from '../../lib/trajectory'
import { ChatFeed } from './ChatFeed'
import { Icon } from '../../components/Icon'

const ROW_H = 26
const LANE_W = 14
const MAX_LANES = 14
const OVERSCAN = 12

export function Trajectory() {
  const t = useStore((s) => s.trajectory)
  const err = useStore((s) => s.trajectoryError)
  const view = useStore((s) => s.centerView)
  const cur = t?.branches.find((b) => b.name === t.checked_out)
  const research = useStore((s) => s.researches.find((r) => r.slug === s.slug))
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
  return (
    <div className="traj" onClick={() => useStore.getState().set({ ctxMenu: null })}>
      <div className="traj-main">
        <div className="traj-head">
          <span className="traj-badge" aria-hidden>{(research?.name || '?').trim().charAt(0).toUpperCase()}</span>
          <Text size="sm" c="dimmed" truncate style={{ minWidth: 0, flexShrink: 1 }}>{research?.name}</Text>
          <Text size="sm" c="dimmed">/</Text>
          <Icon name={BRANCH_ICON[cur?.kind ?? 'branch'] ?? 'branch'} size={14} color="var(--pmr-muted)" />
          <Text size="sm" fw={600} truncate style={{ minWidth: 0, flexShrink: 1 }}>{t.checked_out}</Text>
          <Menu position="bottom-start" shadow="md" radius="md" withinPortal>
            <Menu.Target><ActionIcon variant="subtle" color="gray" size="sm" aria-label="More"><Icon name="more" size={15} /></ActionIcon></Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => void navigator.clipboard?.writeText(t.checked_out)}>Copy branch name</Menu.Item>
              <Menu.Item onClick={() => void navigator.clipboard?.writeText(t.tip)}>Copy tip id ({shortId(t.tip)})</Menu.Item>
            </Menu.Dropdown>
          </Menu>
          <div style={{ flex: 1 }} />
          {view === 'timeline' && <Text size="xs" c="dimmed" truncate>tip {shortId(t.tip)} · {t.steps.length} steps</Text>}
          <SegmentedControl size="xs" value={view} onChange={(v) => useStore.getState().set({ centerView: v as CenterView })}
            data={[
              { value: 'timeline', label: <Tooltip label="Timeline" openDelay={300}><span className="seg-icon" aria-label="Timeline"><Icon name="timeline" size={15} /></span></Tooltip> },
              { value: 'chat', label: <Tooltip label="Conversation" openDelay={300}><span className="seg-icon" aria-label="Conversation"><Icon name="chat" size={15} /></span></Tooltip> }
            ]} />
        </div>
        {/* both stay mounted, so switching does not rebuild the whole conversation */}
        <div className="center-views">
          <div className={view === 'timeline' ? 'center-view' : 'center-view hidden'} aria-hidden={view !== 'timeline'}><StepList /></div>
          <div className={view === 'timeline' ? 'center-view hidden' : 'center-view'} aria-hidden={view === 'timeline'}><ChatFeed /></div>
        </div>
      </div>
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

function StepList() {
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
    const l = layoutLanes(newestFirst(t.steps).map((s) => ({ id: s.id, parents: s.parents.filter((p) => byId.has(p)), color: colors[s.branch] ?? '#8a8d94' })),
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
              onClick={() => selectStep(s.id)}
              onDoubleClick={() => head && useStore.getState().openDialog({ kind: 'checkout', branch: head.name })}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); selectStep(s.id); useStore.getState().openCtxMenu({ x: e.clientX, y: e.clientY, stepId: s.id }) }}>
              <LaneCell row={lane} lanes={layout.lanes} dotKind={isTip ? 'tip' : s.parents.length > 1 ? 'merge' : 'normal' } />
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
