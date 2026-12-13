// The Graph page for the right-side panel: a ranked DAG of papers, methods and datasets around a set
// of seeds (the selection, a box-selected set, or one node plus depth). Clicking a paper highlights
// every path through it — ancestors and descendants with their links — and sends it to the chat as
// the selection context; clicking the background clears it. A click never opens a paper; the paper
// opens from the right-click menu. The Graph's basis filter says what a link rests on: citation,
// method, similarity, dataset or task.
import dagre from '@dagrejs/dagre'
import { Background, Controls, MarkerType, Position, ReactFlow, type Edge, type Node } from '@xyflow/react'
import { Badge, Button, Chip, Group, SegmentedControl, Slider, Stack, Text } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import { askChat } from '../components/PaperDrawer'
import { api, enc } from '../lib/api'
import { EDGE_COLOR, KIND_COLOR } from '../lib/colors'
import { useShallow } from 'zustand/react/shallow'
import { ALL_KINDS, DEFAULT_BASIS, DEFAULT_KINDS, useStore } from '../lib/store'
import { useIsDark } from '../lib/theme'
import { BASES, BASIS_KINDS, basisOf } from '../lib/trajectory'
import type { GEdge, GNode, SimilarLink } from '../lib/types'

type LEdge = GEdge & { score?: number }

const MAX_NODES = 450
const SIZE: Record<string, [number, number]> = { paper: [220, 54], method: [170, 30], dataset: [170, 30], task: [150, 28], ref: [190, 40], question: [200, 40] }

function layout(nodes: GNode[], edges: LEdge[], seeds: Set<string>,
  highlight: { nodes: Set<string>; edges: Set<string> } | null = null): { nodes: Node[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph()
  g.setGraph({ rankdir: 'RL', nodesep: 10, ranksep: 90, marginx: 20, marginy: 20, ranker: 'tight-tree' })
  g.setDefaultEdgeLabel(() => ({}))
  for (const n of nodes) { const [w, h] = SIZE[n.kind] || [160, 30]; g.setNode(n.id, { width: w, height: h }) }
  for (const e of edges) if ((e.kind !== 'originates_in' || e.src !== e.dst) && e.kind !== 'similar_to') g.setEdge(e.src, e.dst)
  dagre.layout(g)
  const rfNodes: Node[] = nodes.map((n) => {
    const p = g.node(n.id)
    const [w, h] = SIZE[n.kind] || [160, 30]
    const c = KIND_COLOR[n.kind] || '#8a8d94'
    const seed = seeds.has(n.id)
    const dim = !!highlight && !highlight.nodes.has(n.id)
    const onPath = !!highlight?.nodes.has(n.id)
    return {
      id: n.id, position: { x: (p?.x ?? 0) - w / 2, y: (p?.y ?? 0) - h / 2 },
      // Ranked right-to-left: a link leaves from the left side of a node and enters its right.
      sourcePosition: Position.Left, targetPosition: Position.Right,
      data: { label: n.label, node: n },
      style: {
        width: w, height: h, padding: '4px 8px', fontSize: n.kind === 'paper' ? 11.5 : 11, lineHeight: 1.25, overflow: 'hidden',
        borderRadius: n.kind === 'paper' || n.kind === 'ref' ? 6 : 16, border: `${seed ? 2.5 : onPath ? 2.2 : 1.2}px ${n.kind === 'ref' ? 'dashed' : 'solid'} ${c}`,
        background: n.kind === 'paper' ? 'var(--pmr-tint)' : n.kind === 'ref' ? 'var(--pmr-surface)' : `color-mix(in srgb, ${c} 10%, var(--pmr-surface))`, fontWeight: n.kind === 'paper' ? 600 : 400,
        color: 'var(--mantine-color-text)', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
        opacity: dim ? 0.25 : 1, transition: 'opacity 120ms'
      }
    }
  })
  const rfEdges: Edge[] = edges.map((e) => {
    const sim = e.kind === 'similar_to'
    const color = sim ? 'var(--pmr-muted)' : EDGE_COLOR[e.kind] || '#bdbcbf'
    const id = `${e.src}|${e.kind}|${e.dst}`
    const onPath = !!highlight?.edges.has(id)
    const dim = !!highlight && !onPath
    return {
      id, source: e.src, target: e.dst,
      label: sim ? `similar ${e.score != null ? e.score.toFixed(2) : ''}` : e.kind === 'uses' || e.kind === 'originates_in' ? undefined : e.kind.replace('_', ' '),
      labelStyle: { fontSize: 9, fill: '#8a8d94' }, labelBgStyle: { fill: 'var(--pmr-surface)', fillOpacity: 0.8 },
      style: { stroke: color, strokeWidth: onPath ? 2.6 : e.kind === 'extends' ? 2 : 1.1, strokeDasharray: sim ? '6 4' : e.kind === 'compares' ? '4 3' : undefined, opacity: dim ? 0.15 : 1 },
      markerEnd: sim ? undefined : { type: MarkerType.ArrowClosed, width: 12, height: 12, color }
    }
  })
  return { nodes: rfNodes, edges: rfEdges }
}

/** Above this many papers the Graph page starts from clusters. */
const OVERVIEW_OVER = 300

/** The most nodes asked for and drawn: layout and drawing run on the UI thread. */
const DRAW_LIMIT = 400

export function GraphPage() {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ focus: st.focus, lineage: st.lineage, papers: st.papers, papersTotal: st.papersTotal, removeNode: st.removeNode, rev: st.rev, select: st.select, selection: st.selection, set: st.set, showLineage: st.showLineage, slug: st.slug })))
  const dark = useIsDark()
  const { seeds, depth, direction, kinds } = s.lineage
  const basis = s.lineage.basis ?? DEFAULT_BASIS
  const setL = (p: Partial<typeof s.lineage>) => s.set({ lineage: { ...s.lineage, ...p } })
  const [sub, setSub] = useState<{ nodes: GNode[]; edges: GEdge[] } | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; node: GNode } | null>(null)
  const [sharedOnly, setSharedOnly] = useState(true)
  const extracted = useMemo(() => Object.values(s.papers).filter((p) => p.origin === 'extracted').map((p) => p.id), [s.papers])
  // A very large research is not drawn paper by paper: until seeds are chosen, it shows clusters.
  const large = s.papersTotal > OVERVIEW_OVER
  const overview = large && !seeds.length
  const effectiveSeeds = seeds.length ? seeds : overview ? [] : extracted.slice(0, 60)

  useEffect(() => {
    if (s.slug && overview) { api.get<{ nodes: GNode[]; edges: GEdge[] }>(`/api/r/${s.slug}/overview`).then(setSub); return }
    if (!s.slug || !effectiveSeeds.length) return setSub(null)
    api.get<{ nodes: GNode[]; edges: GEdge[] }>(`/api/r/${s.slug}/subgraph?seeds=${enc(effectiveSeeds.join(','))}&depth=${depth}&direction=${direction}&kinds=${kinds.join(',')}&limit=${DRAW_LIMIT}`).then(setSub)
  }, [s.slug, s.rev, overview, effectiveSeeds.join(','), depth, direction, kinds.join(',')])

  // Similarity links (basis "similarity") come from the index's nearest neighbours, computed on demand.
  const [similar, setSimilar] = useState<SimilarLink[]>([])
  const subPaperIds = useMemo(() => (sub ? sub.nodes.filter((n) => n.kind === 'paper').map((n) => n.id) : []), [sub])
  useEffect(() => {
    setSimilar([])
    if (!s.slug || !basis.includes('similarity') || subPaperIds.length < 2) return
    api.get<SimilarLink[]>(`/api/r/${s.slug}/similar-links?k=5&threshold=0.8&papers=${enc(subPaperIds.slice(0, 200).join(','))}`).then(setSimilar, () => setSimilar([]))
  }, [s.slug, s.rev, basis.includes('similarity'), subPaperIds.join(',')])
  const toggleBasis = (next: string[]) => {
    // Turning a basis on also asks the subgraph for its edge kinds.
    const added = next.filter((b) => !basis.includes(b)).flatMap((b) => BASIS_KINDS[b as keyof typeof BASIS_KINDS] || []).filter((k) => ALL_KINDS.includes(k))
    setL({ basis: next, kinds: added.length ? [...new Set([...kinds, ...added])] : kinds })
  }

  const seedSet = useMemo(() => new Set(effectiveSeeds), [effectiveSeeds.join(',')])
  // What is drawn, before selection styling: basis/kind filtering, "shared only", capping. Kept
  // separate from the layout so the path-highlight logic below runs on exactly the same edges.
  const topo = useMemo(() => {
    if (!sub) return null
    if (overview) return { nodes: sub.nodes, edges: sub.edges, capped: 0, hidden: 0 }
    const ids0 = new Set(sub.nodes.map((n) => n.id))
    const allEdges: LEdge[] = sub.edges.filter((e) => { const b = basisOf(e.kind); return !b || basis.includes(b) })
      .concat(basis.includes('similarity') ? similar.filter((l) => ids0.has(l.src) && ids0.has(l.dst)).map((l) => ({ src: l.src, dst: l.dst, kind: 'similar_to', score: l.score })) : [])
    // Entities whose every link was filtered out by the basis go too.
    const linked = new Set(allEdges.flatMap((e) => [e.src, e.dst]))
    let nodes = sub.nodes.filter((n) => n.kind === 'paper' || n.kind === 'question' || seedSet.has(n.id) || linked.has(n.id))
    let hidden = 0
    if (sharedOnly && effectiveSeeds.length > 1) {
      // Keep papers, seeds, entities linked to >= 2 papers, and the origins of kept entities.
      const kind = new Map(sub.nodes.map((n) => [n.id, n.kind]))
      const papersOf = new Map<string, Set<string>>()
      for (const e of sub.edges) {
        if (kind.get(e.src) === 'paper' && kind.get(e.dst) !== 'paper') papersOf.set(e.dst, (papersOf.get(e.dst) || new Set()).add(e.src))
      }
      const keep = new Set(sub.nodes.filter((n) => n.kind === 'paper' || seedSet.has(n.id) || (papersOf.get(n.id)?.size || 0) >= 2).map((n) => n.id))
      for (const e of sub.edges) if (e.kind === 'originates_in' && keep.has(e.src)) keep.add(e.dst)
      const before = nodes.length
      nodes = nodes.filter((n) => keep.has(n.id))
      hidden = before - nodes.length
    }
    const beforeCap = nodes.length
    if (nodes.length > MAX_NODES) {
      // papers come first, but even they are capped: a few thousand of them froze or crashed the window
      const keep = new Set([...seedSet, ...nodes.filter((n) => n.kind === 'paper').map((n) => n.id)])
      nodes = nodes.filter((n) => keep.has(n.id)).concat(nodes.filter((n) => !keep.has(n.id)).slice(0, Math.max(0, MAX_NODES - keep.size))).slice(0, DRAW_LIMIT)
    }
    const ids = new Set(nodes.map((n) => n.id))
    return { nodes, edges: allEdges.filter((e) => ids.has(e.src) && ids.has(e.dst)), capped: beforeCap - nodes.length, hidden }
  }, [sub, seedSet, sharedOnly, basis.join(','), similar, overview])

  // A paper's path set: the paper plus everything that leads to it (ancestors) and everything it
  // leads to (descendants) — through papers, methods, datasets, tasks and refs along the visible
  // links. Selection the chat already receives as its context (uiContext), so selecting the set on
  // a paper click both highlights the paths and adds them to the chat.
  const expandPaths = useMemo(() => {
    const out = new Map<string, string[]>(), back = new Map<string, string[]>()
    for (const e of topo?.edges ?? []) {
      ;(out.get(e.src) ?? out.set(e.src, []).get(e.src)!).push(e.dst)
      ;(back.get(e.dst) ?? back.set(e.dst, []).get(e.dst)!).push(e.src)
    }
    return (papers: string[]) => {
      const grow = (adj: Map<string, string[]>) => {
        const seen = new Set(papers)
        const q = [...papers]
        while (q.length) {
          const id = q.pop()!
          for (const next of adj.get(id) ?? []) if (!seen.has(next)) { seen.add(next); q.push(next) }
        }
        return seen
      }
      const up = grow(back)   // everything that reaches a paper
      const down = grow(out)  // everything a paper reaches
      return { up, down, nodes: new Set([...up, ...down]) }
    }
  }, [topo])

  const highlight = useMemo(() => {
    if (!topo || !s.selection.length) return null
    const kinds = new Map(topo.nodes.map((n) => [n.id, n.kind]))
    const papers = s.selection.filter((id) => kinds.get(id) === 'paper')
    if (!papers.length) return null
    const { up, down, nodes } = expandPaths(papers)
    // A link is on a path when both of its ends lead to a paper, or both are reached from one.
    const edges = new Set(topo.edges
      .filter((e) => (up.has(e.src) && up.has(e.dst)) || (down.has(e.src) && down.has(e.dst)))
      .map((e) => `${e.src}|${e.kind}|${e.dst}`))
    return { nodes, edges }
  }, [topo, s.selection, expandPaths])

  const graph = useMemo(() => topo && { ...layout(topo.nodes, topo.edges, seedSet, highlight), capped: topo.capped, hidden: topo.hidden },
    [topo, seedSet, highlight])

  return (
    <div className="lineage-wrap" onClick={() => setMenu(null)}>
      <div className="lineage-graph">
        <Stack gap={6} p="xs" style={{ position: 'absolute', zIndex: 5, top: 0, left: 0, right: 0, background: 'var(--pmr-overlay)', borderBottom: '1px solid var(--pmr-border)' }}>
          <Group gap={8} wrap="wrap">
            <Text size="xs" fw={600}>{seeds.length ? `Seeds: ${seeds.length}` : overview ? 'Overview' : `All your papers (${Math.min(extracted.length, 60)})`}</Text>
            {seeds.length > 0 && <Button size="compact-xs" variant="subtle" onClick={() => setL({ seeds: [] })}>Use all</Button>}
            <SegmentedControl size="xs" value={direction} onChange={(v) => setL({ direction: v as any })}
              data={[{ value: 'up', label: 'Ancestors' }, { value: 'down', label: 'Descendants' }, { value: 'both', label: 'Both' }]} />
            <Group gap={4} w={150}><Text size="xs">Depth</Text><Slider style={{ flex: 1 }} size="xs" min={1} max={4} step={1} value={depth} onChange={(v) => setL({ depth: v })} /></Group>
            <Chip size="xs" checked={sharedOnly} onChange={setSharedOnly} disabled={effectiveSeeds.length < 2}>Shared only</Chip>
            {overview && <Text size="xs" c="dimmed">Clusters of {s.papersTotal.toLocaleString()} papers by method. Click one to open it.</Text>}
            {large && !overview && <Button size="compact-xs" variant="light" onClick={() => setL({ seeds: [] })}>Back to clusters</Button>}
            {graph && <Text size="xs" c="dimmed">{graph.nodes.length} nodes{graph.hidden ? ` · ${graph.hidden} used by one paper hidden` : ''}{graph.capped ? ` · ${graph.capped} more (reduce depth)` : ''}</Text>}
            {highlight && <Text size="xs" c="dimmed">{highlight.nodes.size} on paths — click background to clear</Text>}
          </Group>
          <Group gap={6} wrap="wrap">
            <Text size="xs" c="dimmed" w={34}>Basis</Text>
            <Chip.Group multiple value={basis} onChange={(v) => toggleBasis(v.length ? v : DEFAULT_BASIS)}>
              <Group gap={4}>
                {BASES.map((b) => <Chip key={b} size="xs" value={b} variant="outline">{b}</Chip>)}
              </Group>
            </Chip.Group>
            {basis.includes('similarity') && <Text size="xs" c="dimmed">{similar.length} similarity link{similar.length === 1 ? '' : 's'} (dashed)</Text>}
          </Group>
          <Group gap={6} wrap="wrap">
            <Text size="xs" c="dimmed" w={34}>Kinds</Text>
            <Chip.Group multiple value={kinds} onChange={(v) => setL({ kinds: v.length ? v : DEFAULT_KINDS })}>
              <Group gap={4}>
                {ALL_KINDS.map((k) => <Chip key={k} size="xs" value={k} color="gray" variant="outline">{k.replace('_', ' ')}</Chip>)}
              </Group>
            </Chip.Group>
          </Group>
        </Stack>
        {!graph ? (
          <Stack align="center" justify="center" h="100%"><Text size="sm" c="dimmed">Add papers, or select papers in the Explorer and open their lineage.</Text></Stack>
        ) : (
          <ReactFlow key={basis.join(',')} colorMode={dark ? 'dark' : 'light'} nodes={graph.nodes} edges={graph.edges} fitView minZoom={0.05} maxZoom={2} nodesConnectable={false} proOptions={{ hideAttribution: true }}
            onNodeClick={(_, n) => {
              const node = (n.data as any).node as GNode
              // A paper click selects everything on its paths (highlight + chat context); it does
              // not open the paper — the paper opens from the right-click menu.
              if (overview) return setL({ seeds: [node.id], depth: 1, direction: 'both' })
              s.select(node.kind === 'paper' ? [...expandPaths([node.id]).nodes] : [node.id])
            }}
            onNodeDoubleClick={(_, n) => setL({ seeds: [...new Set([...effectiveSeeds, n.id])] })}
            onNodeContextMenu={(e, n) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, node: (n.data as any).node }) }}
            onPaneClick={() => { setMenu(null); s.select([]) }}>
            <Background gap={24} color={dark ? '#2d353f' : '#e3e1e1'} />
            <Controls showInteractive={false} position="bottom-left" />
          </ReactFlow>
        )}
        <Group gap={6} style={{ position: 'absolute', right: 8, bottom: 8, zIndex: 5 }}>
          {Object.entries(KIND_COLOR).filter(([k]) => k !== 'question').map(([k, c]) => <Badge key={k} size="xs" variant="outline" color="gray" leftSection={<span style={{ width: 8, height: 8, borderRadius: 4, background: c, display: 'inline-block' }} />}>{k === 'ref' ? 'cited (not in research)' : k}</Badge>)}
        </Group>
      </div>
      {menu && (
        <div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          <Text size="xs" c="dimmed" px={10} py={4} truncate maw={240}>{menu.node.label}</Text>
          {menu.node.kind === 'paper' && <button onClick={() => { s.focus(menu.node.id); setMenu(null) }}>Open paper</button>}
          <button onClick={() => { s.showLineage([menu.node.id], 2, 'up'); setMenu(null) }}>Lineage from here (ancestors)</button>
          <button onClick={() => { s.showLineage([menu.node.id], 2, 'down'); setMenu(null) }}>Who builds on this (descendants)</button>
          <button onClick={() => { setL({ seeds: [...new Set([...effectiveSeeds, menu.node.id])] }); setMenu(null) }}>Add to seeds</button>
          <button onClick={() => { askChat(`About ${menu.node.kind} “${menu.node.label}” (${menu.node.id}) in this lineage: what builds on it here, and what has not been tried?`); setMenu(null) }}>Ask chat about this</button>
          {menu.node.kind === 'ref' && <button onClick={() => { api.post(`/api/r/${s.slug}/papers`, { inputs: [menu.node.id.replace(/^arxiv:/, '')] }); setMenu(null) }}>Add this paper to the research</button>}
          <button style={{ color: 'var(--mantine-color-red-text)' }} onClick={() => { s.removeNode(menu.node.id); setMenu(null) }}>Remove from research</button>
        </div>
      )}
    </div>
  )
}
