// Lineage → Timeline: the trajectory as a state graph over time (SVG). One coloured lane per branch,
// a node per step (icon by kind, truncated label), smooth fork and merge curves, markers above
// (✓ verified / ⚠ disputed analyses, ★ likes, 💬 comments) with dotted guides, and a time axis.
// Playback moves a blue cursor; steps after it fade, and while it is not at the tip the Explorer shows
// the snapshot at the cursor's step (read-only preview).
import { ActionIcon, Button, Group, Loader, SegmentedControl, Slider, Stack, Text, Tooltip } from '@mantine/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../../lib/store'
import { useIsDark } from '../../lib/theme'
import { KIND_ICON, branchColors, fullTime, newestFirst, shortId, truncate } from '../../lib/trajectory'
import type { Step, Trajectory } from '../../lib/types'
import { Icon } from '../../components/Icon'

type Mode = 'step' | 'time'
const PAD_L = 132
const PAD_R = 70
const END_GAP = 46
const MARK_ROW = 16
const MARK_ROWS = 3
const LANE_H = 50
const NODE_R = 10
const CHAR_W = 6.1
const SPEEDS = [0.5, 1, 2]
const BLUE = 'var(--mantine-color-blue-6)'

export function Timeline() {
  const t = useStore((s) => s.trajectory)
  const err = useStore((s) => s.trajectoryError)
  if (!t) {
    return (
      <Stack align="center" justify="center" h="100%" gap={6} p="md">
        {err ? <Text size="sm" c="dimmed" ta="center" maw={520}>The trajectory is not available from this backend. {err}</Text> : <Loader size="sm" />}
      </Stack>
    )
  }
  return <TimelineInner t={t} />
}

function TimelineInner({ t }: { t: Trajectory }) {
  const dark = useIsDark()
  const preview = useStore((s) => s.preview)
  const selected = useStore((s) => s.selectedStep)
  const selectStep = useStore((s) => s.selectStep)
  const previewStep = useStore((s) => s.previewStep)
  const checkout = useStore((s) => s.checkout)
  const research = useStore((s) => s.researches.find((r) => r.slug === s.slug))
  const live = { papers: useStore((s) => Object.keys(s.papers).length), questions: useStore((s) => s.questions.length) }
  const [mode, setMode] = useState<Mode>((localStorage.getItem('pmr.timeline.mode') as Mode) || 'step')
  const [speed, setSpeed] = useState(1)
  const [playing, setPlaying] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(900)
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const asc = useMemo(() => newestFirst(t.steps).reverse(), [t])
  const n = asc.length
  const index = useMemo(() => new Map(asc.map((s, i) => [s.id, i])), [asc])
  // Cursor: 0..n-1 is a step, n is "now" (the tip, live data). Starts at an active preview, else at the tip.
  const [cursor, setCursor] = useState(() => (preview && index.has(preview.step) ? index.get(preview.step)! : n))
  const touched = useRef(false)
  useEffect(() => { if (!touched.current) setCursor(preview && index.has(preview.step) ? index.get(preview.step)! : n) }, [n])
  // Exiting the preview elsewhere (banner) brings the cursor back to the tip.
  useEffect(() => { if (!preview && touched.current && cursor < n && asc[cursor]?.id !== t.tip) setCursor(n) }, [preview])
  const move = (c: number) => { touched.current = true; setCursor(Math.max(0, Math.min(n, c))) }
  useEffect(() => {
    if (!touched.current) return
    const id = cursor >= n ? null : asc[cursor]?.id ?? null
    const h = setTimeout(() => void previewStep(id), playing ? 0 : 120)
    return () => clearTimeout(h)
  }, [cursor])
  useEffect(() => {
    if (!playing) return
    const h = setInterval(() => {
      setCursor((c) => {
        if (c >= n) { setPlaying(false); return c }
        touched.current = true
        return c + 1
      })
    }, 900 / speed)
    return () => clearInterval(h)
  }, [playing, speed, n])

  const colors = useMemo(() => branchColors(t), [t])
  // Lanes: main in the middle, other branches alternate below / above in order of their first step.
  const lanes = useMemo(() => {
    const first = new Map<string, number>()
    asc.forEach((s, i) => { if (!first.has(s.branch)) first.set(s.branch, i) })
    for (const b of t.branches) if (!first.has(b.name)) first.set(b.name, Number.MAX_SAFE_INTEGER)
    const others = [...first.keys()].filter((b) => b !== 'main').sort((a, b) => first.get(a)! - first.get(b)!)
    const pos = new Map<string, number>([['main', 0]])
    others.forEach((b, k) => pos.set(b, k % 2 === 0 ? k / 2 + 1 : -((k + 1) / 2)))
    const min = Math.min(...pos.values())
    const out: Record<string, number> = {}
    for (const [b, p] of pos) out[b] = p - min
    return out
  }, [asc, t.branches])
  const nLanes = Math.max(1, ...Object.values(lanes).map((v) => v + 1))

  // x positions
  const geo = useMemo(() => {
    const avail = Math.max(300, W - PAD_L - PAD_R - END_GAP)
    let xs: number[]
    if (mode === 'time' && n > 1) {
      const ts = asc.map((s) => Date.parse(s.at) || 0)
      const t0 = ts[0], t1 = ts[n - 1]
      const span = Math.max(avail, n * 22)
      xs = ts.map((v) => PAD_L + (t1 > t0 ? ((v - t0) / (t1 - t0)) * span : 0))
      // Keep nodes on one lane from overlapping when steps are close in time.
      const lastOnLane = new Map<string, number>()
      for (let i = 0; i < n; i++) {
        if (i > 0) xs[i] = Math.max(xs[i], xs[i - 1] + 2)
        const prev = lastOnLane.get(asc[i].branch)
        if (prev != null) {
          const shift = prev + NODE_R * 2 + 6 - xs[i]
          if (shift > 0) for (let j = i; j < n; j++) xs[j] += shift
        }
        lastOnLane.set(asc[i].branch, xs[i])
      }
    } else {
      const dx = n > 1 ? Math.max(40, avail / (n - 1)) : 0
      xs = asc.map((_, i) => PAD_L + i * dx)
    }
    const xEnd = (xs[n - 1] ?? PAD_L) + END_GAP
    return { xs, xEnd, width: Math.max(W, xEnd + PAD_R) }
  }, [asc, mode, W, n])
  const y0 = 28 + MARK_ROWS * MARK_ROW + 18
  const y = (branch: string) => y0 + (lanes[branch] ?? 0) * LANE_H
  const height = y0 + (nLanes - 1) * LANE_H + 70
  const axisY = height - 22
  const X = (i: number) => (i >= n ? geo.xEnd : geo.xs[i])
  const faded = (i: number) => cursor < n && i > cursor

  // Label room: up to the next node on the same lane.
  const labelChars = useMemo(() => {
    const out: number[] = []
    const nextOn = new Map<string, number>()
    for (let i = n - 1; i >= 0; i--) {
      const s = asc[i]
      const nx = nextOn.get(s.branch) ?? (s.branch === t.checked_out ? geo.xEnd - 14 : geo.width - 8)
      const room = Math.floor((nx - geo.xs[i] - NODE_R - 6) / CHAR_W)
      out[i] = room < 3 ? 0 : room
      nextOn.set(s.branch, geo.xs[i])
    }
    return out
  }, [asc, geo, t.checked_out])

  // Markers above the lanes, staggered into rows so they do not overlap.
  const markers = useMemo(() => {
    const ends = Array(MARK_ROWS).fill(-Infinity) as number[]
    const out: { i: number; row: number; label: string; likes: number; comments: number; color: string }[] = []
    asc.forEach((s, i) => {
      const likes = s.stats?.likes ?? 0
      const comments = s.stats?.comments ?? 0
      if (!s.status && !likes && !comments) return
      const label = s.status ? truncate(s.title.replace(/^Analysis( on [^:]+)?: ?/, ''), 26) : ''
      const w = markerWidth(label, s.status, likes, comments)
      const x = geo.xs[i] - 4
      let row = ends.findIndex((e) => e < x - 6)
      if (row === -1) row = ends.indexOf(Math.min(...ends))
      ends[row] = x + w
      out.push({ i, row, label, likes, comments, color: s.status === 'verified' ? 'var(--mantine-color-teal-6)' : s.status === 'disputed' ? 'var(--mantine-color-red-6)' : 'var(--pmr-muted)' })
    })
    return out
  }, [asc, geo])

  // Axis ticks
  const ticks = useMemo(() => {
    if (!n) return []
    const fmt = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    // A tick at the first step of each day, skipping ticks too close to the previous one.
    const out: { x: number; label: string }[] = []
    let last = ''
    asc.forEach((s, i) => {
      const label = fmt(Date.parse(s.at))
      if (label === last) return
      last = label
      if (!out.length || geo.xs[i] - out[out.length - 1].x >= 70) out.push({ x: geo.xs[i], label })
    })
    return out
  }, [asc, geo, mode])

  const byId = useMemo(() => new Map(t.steps.map((s) => [s.id, s])), [t])
  const firstOnBranch = useMemo(() => {
    const seen = new Set<string>()
    const out = new Set<string>()
    for (const s of asc) if (!seen.has(s.branch)) { seen.add(s.branch); out.add(s.id) }
    return out
  }, [asc])
  const heads = useMemo(() => new Map(t.branches.map((b) => [b.head, b])), [t])
  const tipIdx = index.get(t.tip) ?? n - 1
  const tipY = y(t.checked_out)
  const cursorStep: Step | undefined = cursor < n ? asc[cursor] : undefined
  const cursorHead = cursorStep ? t.branches.find((b) => b.head === cursorStep.id && b.name !== t.checked_out) : undefined
  const atTip = cursor >= n || cursorStep?.id === t.tip
  const verified = t.steps.filter((s) => s.status === 'verified').length
  const disputed = t.steps.filter((s) => s.status === 'disputed').length
  const counts = !atTip && preview ? preview.counts : null

  const edgePath = (s: Step, i: number, p: Step, k: number) => {
    const j = index.get(p.id)!
    const xp = geo.xs[j], yp = y(p.branch), xs = geo.xs[i], ys = y(s.branch)
    if (yp === ys) return `M${xp},${yp}L${xs},${ys}`
    const c = Math.min(38, Math.max(12, (xs - xp) * 0.6))
    if (k === 0 && firstOnBranch.has(s.id)) return `M${xp},${yp}C${xp + c * 0.55},${yp} ${xp + c * 0.45},${ys} ${xp + c},${ys}L${xs},${ys}`
    return `M${xp},${yp}L${xs - c},${yp}C${xs - c * 0.45},${yp} ${xs - c * 0.55},${ys} ${xs},${ys}`
  }

  const nodeFill = 'var(--pmr-surface)'
  const text = 'var(--mantine-color-text)'
  return (
    <div className="timeline">
      <div className="timeline-controls">
        <Tooltip label={playing ? 'Pause' : 'Play from the start'}>
          <ActionIcon size="lg" variant="filled" color={dark ? 'gray' : 'dark'} onClick={() => { if (!playing && cursor >= n) move(0); setPlaying(!playing) }} aria-label={playing ? 'Pause' : 'Play'}>
            <Icon name={playing ? 'pause' : 'play'} size={16} fill="currentColor" />
          </ActionIcon>
        </Tooltip>
        <Tooltip label="Step back"><ActionIcon size="lg" variant="default" onClick={() => { setPlaying(false); move(cursor - 1) }} disabled={cursor <= 0} aria-label="Step back"><Icon name="stepBack" /></ActionIcon></Tooltip>
        <Tooltip label="Step forward"><ActionIcon size="lg" variant="default" onClick={() => { setPlaying(false); move(cursor + 1) }} disabled={cursor >= n} aria-label="Step forward"><Icon name="stepForward" /></ActionIcon></Tooltip>
        <Text size="xs" ff="monospace" c="dimmed" style={{ whiteSpace: 'nowrap', minWidth: 150 }}>
          {cursor >= n ? `tip · ${n}/${n}` : `${cursor + 1}/${n} · ${fullTime(asc[cursor].at)}`}
        </Text>
        <Slider style={{ flex: 1, minWidth: 120 }} min={0} max={n} step={1} value={cursor} onChange={(v) => { setPlaying(false); move(v) }}
          label={(v) => (v >= n ? 'tip' : `${shortId(asc[v].id)} ${truncate(asc[v].title, 40)}`)} color="blue" size="sm" aria-label="Scrub through steps" />
        <SegmentedControl size="xs" radius="xl" value={String(speed)} onChange={(v) => setSpeed(Number(v))} data={SPEEDS.map((s) => ({ value: String(s), label: `${s}×` }))} />
        <SegmentedControl size="xs" value={mode} onChange={(v) => { setMode(v as Mode); localStorage.setItem('pmr.timeline.mode', v) }}
          data={[{ value: 'step', label: 'By step' }, { value: 'time', label: 'By time' }]} />
      </div>
      <div className="timeline-card">
        <Group gap={10} px="md" pt={10} wrap="wrap" style={{ minHeight: 34, rowGap: 6 }}>
          <div style={{ minWidth: 0 }}>
            <Text size="xs" fw={700} c="dimmed" tt="uppercase" style={{ letterSpacing: '.08em' }}>State graph</Text>
            <Text size="sm" fw={600} truncate>{research?.name ?? t.research}</Text>
            <Text size="xs">
              <span style={{ color: 'var(--mantine-color-teal-6)' }}><Icon name="verified" size={12} style={{ verticalAlign: -2 }} /> {verified} verified</span>
              {' · '}<span style={{ color: 'var(--mantine-color-red-6)' }}><Icon name="disputed" size={12} style={{ verticalAlign: -2 }} /> {disputed} disputed</span>
              <span style={{ color: 'var(--pmr-muted)' }}> · {t.branches.length} branches · {n} steps</span>
            </Text>
          </div>
          <div style={{ flex: 1 }} />
          <Text size="xs" c="dimmed" ta="right">
            {atTip ? <>At the tip of <b>{t.checked_out}</b> · {live.papers} papers · {live.questions} questions</> :
              <>State at {shortId(cursorStep!.id)} on <b>{cursorStep!.branch}</b>{counts ? ` · ${counts.papers} papers · ${counts.methods} methods · ${counts.questions} questions` : ' …'}</>}
          </Text>
          {cursorHead && <Button size="xs" variant="light" style={{ flexShrink: 0 }} onClick={() => checkout(cursorHead.name)}>Check out {cursorHead.name}</Button>}
          {!atTip && <Button size="xs" variant="subtle" style={{ flexShrink: 0 }} onClick={() => { setPlaying(false); move(n) }}>Back to tip</Button>}
        </Group>
        <div className="timeline-scroll" ref={wrap}>
          <svg width={geo.width} height={height} className="timeline-svg" role="img" aria-label="Research trajectory over time">
            {/* lane names */}
            {Object.entries(lanes).map(([b, l]) => {
              const first = asc.findIndex((s) => s.branch === b)
              const yy = y0 + l * LANE_H
              return (
                <g key={b} opacity={first >= 0 && faded(first) ? 0.25 : 1}>
                  <text x={10} y={yy + 4} fontSize={11} fill={colors[b]} fontWeight={b === t.checked_out ? 700 : 500}>{truncate(b, 19)}</text>
                  {first >= 0 && <line x1={PAD_L - 14} x2={geo.xs[first] - NODE_R - 2} y1={yy} y2={yy} stroke={colors[b]} strokeOpacity={0.25} strokeDasharray="2 4" />}
                </g>
              )
            })}
            {/* axis */}
            <line x1={PAD_L - 10} x2={geo.xEnd} y1={axisY - 12} y2={axisY - 12} stroke="var(--pmr-border)" />
            {ticks.map((tk, i) => (
              <g key={i}>
                <line x1={tk.x} x2={tk.x} y1={axisY - 15} y2={axisY - 9} stroke="var(--pmr-muted)" />
                <text x={tk.x} y={axisY + 4} fontSize={10} fill="var(--pmr-muted)" textAnchor="middle">{tk.label}</text>
              </g>
            ))}
            {/* marker guides + markers */}
            {markers.map((m) => {
              const s = asc[m.i]
              const my = 22 + m.row * MARK_ROW
              return (
                <g key={s.id} opacity={faded(m.i) ? 0.25 : 1} style={{ cursor: 'pointer' }} onClick={() => { selectStep(s.id); move(m.i) }}>
                  <line x1={geo.xs[m.i]} x2={geo.xs[m.i]} y1={my + 4} y2={y(s.branch) - NODE_R - 2} stroke={m.color} strokeDasharray="1.5 3" strokeOpacity={0.8} />
                  <Marker x={geo.xs[m.i] - 4} y={my} m={m} status={s.status} />
                </g>
              )
            })}
            {/* edges */}
            {asc.map((s, i) => s.parents.map((pid, k) => {
              const p = byId.get(pid)
              if (!p || !index.has(pid)) return null
              const color = k === 0 ? colors[s.branch] : colors[p.branch]
              return <path key={`${s.id}-${k}`} d={edgePath(s, i, p, k)} fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" opacity={faded(i) ? 0.22 : 0.9} />
            }))}
            {/* the checked-out branch runs on to the tip */}
            <path d={`M${geo.xs[tipIdx] ?? PAD_L},${tipY}L${geo.xEnd},${tipY}`} stroke={colors[t.checked_out]} strokeWidth={3} opacity={cursor < n ? 0.22 : 0.9} strokeLinecap="round" />
            <circle cx={geo.xEnd} cy={tipY} r={6} fill={nodeFill} stroke={colors[t.checked_out]} strokeWidth={2.5} opacity={cursor < n ? 0.4 : 1} />
            {/* nodes */}
            {asc.map((s, i) => {
              const x = geo.xs[i], yy = y(s.branch), c = colors[s.branch]
              const head = heads.get(s.id)
              const isSel = s.id === selected
              return (
                <g key={s.id} opacity={faded(i) ? 0.25 : 1} style={{ cursor: 'pointer' }} onClick={() => { selectStep(s.id); move(i) }}
                  onDoubleClick={() => head && head.name !== t.checked_out && checkout(head.name)}>
                  <title>{`${s.title}\n${s.branch} · ${s.author} · ${fullTime(s.at)}${head ? `\nhead of ${head.name}` : ''}`}</title>
                  {isSel && <circle cx={x} cy={yy} r={NODE_R + 4.5} fill="none" stroke={BLUE} strokeWidth={1.5} />}
                  <circle cx={x} cy={yy} r={NODE_R} fill={nodeFill} stroke={c} strokeWidth={s.id === t.tip ? 3.5 : 2.5} />
                  <Icon name={KIND_ICON[s.kind] ?? 'note'} x={x - 5.5} y={yy - 5.5} size={11} strokeWidth={2.25} color={c} />
                  {labelChars[i] > 0 && <text x={x + NODE_R + 4} y={yy - NODE_R - 2} fontSize={11} fill={text}>{truncate(s.title.replace(/^(Added|Asked:|Saved opportunity:) /, ''), labelChars[i])}</text>}
                </g>
              )
            })}
            {/* playback cursor */}
            {(() => {
              const cx = X(cursor)
              const top = 14
              return (
                <g pointerEvents="none">
                  <line x1={cx} x2={cx} y1={top} y2={axisY - 12} stroke={BLUE} strokeWidth={2} />
                  <path d={`M${cx - 5},${top - 6}L${cx + 5},${top - 6}L${cx},${top + 1}Z`} fill={BLUE} />
                  <text x={cx + 6} y={axisY - 17} fontSize={10} fontWeight={700} fill={BLUE}>{cursor >= n ? `TIP · ${t.checked_out}` : shortId(asc[cursor].id)}</text>
                </g>
              )
            })()}
          </svg>
        </div>
      </div>
    </div>
  )
}

// A marker above the lanes: [status icon] label [★ n] [💬 n], with Lucide icons drawn inline in the SVG.
const MI = 11 // marker icon size
function markerWidth(label: string, status: string | null | undefined, likes: number, comments: number): number {
  let w = (status ? MI + 3 : 0) + label.length * CHAR_W
  for (const k of [likes, comments]) if (k) w += (w ? 5 : 0) + MI + 2 + String(k).length * CHAR_W
  return w
}

function Marker({ x, y, m, status }: { x: number; y: number; m: { label: string; likes: number; comments: number; color: string }; status?: string | null }) {
  const parts: React.ReactNode[] = []
  let cx = x
  if (status === 'verified' || status === 'disputed') {
    parts.push(<Icon key="s" name={status} x={cx} y={y - MI + 2} size={MI} strokeWidth={2.25} color={m.color} />)
    cx += MI + 3
  }
  if (m.label) {
    parts.push(<text key="l" x={cx} y={y} fontSize={11} fill={m.color} fontStyle="italic" fontWeight={status ? 600 : 400}>{m.label}</text>)
    cx += m.label.length * CHAR_W
  }
  for (const [k, name] of [[m.likes, 'like'], [m.comments, 'comment']] as const) {
    if (!k) continue
    if (cx > x) cx += 5
    parts.push(<Icon key={name} name={name} x={cx} y={y - MI + 2} size={MI} color="var(--pmr-muted)" />)
    cx += MI + 2
    parts.push(<text key={name + 'n'} x={cx} y={y} fontSize={11} fill="var(--pmr-muted)">{k}</text>)
    cx += String(k).length * CHAR_W
  }
  return <>{parts}</>
}
