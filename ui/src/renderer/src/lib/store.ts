// App state. Live deltas from the backend are applied in place, so the map, list and graph
// update without a reload when papers are added or removed.
import { create } from 'zustand'
import { api, enc } from './api'
import { setCategoryOrder } from './colors'
import type { ChatMsg, Delta, GEdge, GNode, Job, MapName, Opportunity, PaperRow, QuestionRow, Research, Snapshot, Trajectory } from './types'

export type View = 'explorer' | 'lineage'
export type ExplorerTab = 'papers' | 'questions' | 'categories' | 'opportunities'
export type Direction = 'up' | 'down' | 'both'
export type LineageTab = 'trajectory' | 'timeline' | 'graph'

/** Read-only state at a step, shown in the Explorer instead of the live research (Snapshot tab, Timeline scrubber). */
export interface Preview {
  step: string
  title: string
  branch: string
  papers: Record<string, PaperRow>
  questions: { id: string; label: string }[]
  counts: Snapshot['counts']
  loading?: boolean
}

interface Filter { text: string; category: string | null; paper_type: string | null }

interface State {
  connected: boolean
  researches: Research[]
  slug: string | null
  papers: Record<string, PaperRow>
  nodes: Record<string, GNode>
  edges: GEdge[]
  rev: number
  questions: QuestionRow[]
  opportunities: Opportunity[]
  jobs: Record<string, Job>
  view: View
  tab: ExplorerTab
  mapMode: MapName
  filter: Filter
  selection: string[]
  focused: string | null
  focusedQuestion: string | null
  lineage: { seeds: string[]; depth: number; direction: Direction; kinds: string[]; showMatrix: boolean; basis: string[] }
  highlightGap: { row: string; col: string } | null
  chat: { open: boolean; id: string | null; messages: ChatMsg[]; busy: boolean; draft: string; mcp?: Record<string, string> }
  lastRemoved: string | null
  lineageTab: LineageTab
  trajectory: Trajectory | null
  trajectoryError: string | null
  selectedStep: string | null
  preview: Preview | null

  set: (p: Partial<State>) => void
  loadResearches: () => Promise<void>
  openResearch: (slug: string) => Promise<void>
  refreshPapers: (ids?: string[]) => Promise<void>
  refreshQuestions: () => Promise<void>
  refreshOpportunities: () => Promise<void>
  applyDelta: (d: Delta) => void
  handleEvent: (e: any) => void
  select: (ids: string[]) => void
  focus: (id: string | null) => void
  showLineage: (ids: string[], depth?: number, direction?: Direction) => void
  removeNode: (id: string) => Promise<void>
  restoreNode: (id: string) => Promise<void>
  uiContext: () => Record<string, any>
  refreshTrajectory: () => Promise<void>
  selectStep: (id: string | null) => void
  /** Loads GET snapshot?step= and shows it in the Explorer, read-only; null (or the tip) goes back to live data. */
  previewStep: (id: string | null) => Promise<void>
  checkout: (branch: string) => Promise<void>
}

const snapshots = new Map<string, Snapshot>()
let previewToken = 0

export const DEFAULT_KINDS = ['introduces', 'uses', 'extends', 'originates_in', 'cites']
/** Graph tab basis filter (citation / method / similarity / dataset / task); similarity is fetched on demand. */
export const DEFAULT_BASIS = ['citation', 'method', 'dataset', 'task']
export const ALL_KINDS = ['introduces', 'uses', 'extends', 'compares', 'originates_in', 'evaluates_on', 'cites', 'addresses', 'asks']

export const useStore = create<State>((set, get) => ({
  connected: false,
  researches: [],
  slug: localStorage.getItem('pmr.slug'),
  papers: {},
  nodes: {},
  edges: [],
  rev: 0,
  questions: [],
  opportunities: [],
  jobs: {},
  view: 'explorer',
  tab: 'papers',
  mapMode: 'topic',
  filter: { text: '', category: null, paper_type: null },
  selection: [],
  focused: null,
  focusedQuestion: null,
  lineage: { seeds: [], depth: 2, direction: 'up', kinds: DEFAULT_KINDS, showMatrix: true, basis: DEFAULT_BASIS },
  highlightGap: null,
  chat: { open: localStorage.getItem('pmr.chatOpen') !== '0', id: null, messages: [], busy: false, draft: '' },
  lastRemoved: null,
  lineageTab: (localStorage.getItem('pmr.lineageTab') as LineageTab) || 'trajectory',
  trajectory: null,
  trajectoryError: null,
  selectedStep: null,
  preview: null,

  set: (p) => {
    if (p.lineageTab) localStorage.setItem('pmr.lineageTab', p.lineageTab)
    set(p)
  },

  loadResearches: async () => {
    const rs = await api.get<Research[]>('/api/researches')
    set({ researches: rs })
    const { slug } = get()
    if ((!slug || !rs.find((r) => r.slug === slug)) && rs.length) await get().openResearch(rs[0].slug)
    else if (slug && rs.find((r) => r.slug === slug) && !Object.keys(get().papers).length) await get().openResearch(slug)
  },

  openResearch: async (slug) => {
    localStorage.setItem('pmr.slug', slug)
    // A reload of the same research (records {reload: true}, e.g. after a checkout) keeps the selected step.
    const sameResearch = get().slug === slug && get().trajectory?.research === slug
    set({ slug, papers: {}, nodes: {}, edges: [], questions: [], opportunities: [], selection: [], focused: null,
      focusedQuestion: null, chat: { ...get().chat, id: null, messages: [], busy: false }, preview: null, selectedStep: sameResearch ? get().selectedStep : null })
    if (get().trajectory?.research !== slug) set({ trajectory: null, trajectoryError: null })
    snapshots.clear()
    const [g] = await Promise.all([
      api.get<{ rev: number; nodes: GNode[]; edges: GEdge[] }>(`/api/r/${slug}/graph`),
      get().refreshPapers(), get().refreshQuestions(), get().refreshOpportunities(), get().refreshTrajectory()
    ])
    if (get().slug !== slug) return
    const nodes: Record<string, GNode> = {}
    for (const n of g.nodes) nodes[n.id] = n
    set({ nodes, edges: g.edges, rev: g.rev })
    const chats = await api.get<{ chats: { id: string }[] }>(`/api/r/${slug}/chats`)
    if (chats.chats[0]) {
      const h = await api.get<{ id: string; messages: ChatMsg[] }>(`/api/r/${slug}/chats/${chats.chats[0].id}`)
      set({ chat: { ...get().chat, id: h.id, messages: h.messages } })
    }
  },

  refreshPapers: async (ids) => {
    const slug = get().slug
    if (!slug) return
    const q = ids && ids.length ? `?ids=${enc(ids.join(','))}` : ''
    const r = await api.get<{ papers: PaperRow[] }>(`/api/r/${slug}/papers${q}`)
    if (get().slug !== slug) return
    if (ids && ids.length) {
      const papers = { ...get().papers }
      for (const p of r.papers) papers[p.id] = p
      set({ papers })
    } else {
      const papers: Record<string, PaperRow> = {}
      const count = new Map<string, number>()
      for (const p of r.papers) { papers[p.id] = p; count.set(p.category, (count.get(p.category) || 0) + 1) }
      setCategoryOrder([...count.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c))
      set({ papers })
    }
  },

  refreshQuestions: async () => {
    const slug = get().slug
    if (!slug) return
    const r = await api.get<{ questions: QuestionRow[] }>(`/api/r/${slug}/questions`)
    if (get().slug === slug) set({ questions: r.questions })
  },

  refreshOpportunities: async () => {
    const slug = get().slug
    if (!slug) return
    const r = await api.get<{ opportunities: Opportunity[] }>(`/api/r/${slug}/opportunities`)
    if (get().slug === slug) set({ opportunities: r.opportunities })
  },

  applyDelta: (d) => {
    const s = get()
    const nodes = { ...s.nodes }
    for (const n of d.added_nodes) nodes[n.id] = n
    for (const n of d.changed_nodes) nodes[n.id] = n
    for (const id of d.removed_nodes) delete nodes[id]
    const key = (e: GEdge) => `${e.src}|${e.kind}|${e.dst}`
    const gone = new Set(d.removed_edges.map(key))
    const edges = s.edges.filter((e) => !gone.has(key(e))).concat(d.added_edges)
    const papers = { ...s.papers }
    let removedPaper = false
    for (const id of d.removed_nodes) if (papers[id]) { delete papers[id]; removedPaper = true }
    set({ nodes, edges, rev: d.rev, papers, selection: s.selection.filter((x) => nodes[x]) })
    const addedPapers = d.added_nodes.filter((n) => n.kind === 'paper').map((n) => n.id)
    if (addedPapers.length) get().refreshPapers(addedPapers)
    if (removedPaper || addedPapers.length) get().refreshQuestions()
  },

  handleEvent: (e) => {
    const s = get()
    switch (e.type) {
      case 'hello': {
        const jobs: Record<string, Job> = {}
        for (const j of e.jobs as Job[]) jobs[j.id] = j
        set({ researches: e.researches, jobs })
        break
      }
      case 'research':
        get().loadResearches()
        break
      case 'job':
        set({ jobs: { ...s.jobs, [e.job.id]: e.job } })
        break
      case 'delta':
        if (e.research === s.slug) get().applyDelta(e.delta)
        break
      case 'records':
        if (e.research !== s.slug) break
        if (e.reload) { get().openResearch(e.research); break }
        if (e.papers) get().refreshPapers(e.papers)
        if (e.maps) get().refreshPapers()
        if (e.questions) get().refreshQuestions()
        if (e.opportunities) get().refreshOpportunities()
        break
      case 'ui':
        if (e.research === s.slug) runUiCommand(e.command)
        break
      case 'trajectory':
        if (e.research === s.slug) get().refreshTrajectory()
        break
      case 'chat':
        if (e.research !== s.slug) break
        // A new chat's first events can arrive before its id comes back from POST /chat.
        if (!s.chat.id && s.chat.busy) set({ chat: { ...s.chat, id: e.chat } })
        if (e.chat === useStore.getState().chat.id) applyChatEvent(e.event)
        break
    }
  },

  select: (ids) => set({ selection: ids }),
  focus: (id) => set({ focused: id }),
  showLineage: (ids, depth, direction) => {
    const l = get().lineage
    set({ view: 'lineage', lineage: { ...l, seeds: ids, depth: depth ?? l.depth, direction: direction ?? l.direction }, selection: ids })
  },

  removeNode: async (id) => {
    const slug = get().slug
    if (!slug) return
    await api.del(`/api/r/${slug}/nodes/${enc(id)}`)
    set({ lastRemoved: id, focused: get().focused === id ? null : get().focused })
  },
  restoreNode: async (id) => {
    const slug = get().slug
    if (!slug) return
    await api.post(`/api/r/${slug}/nodes/${enc(id)}/restore`)
    set({ lastRemoved: null })
  },

  uiContext: () => {
    const s = get()
    const label = (id: string) => s.papers[id]?.title || s.nodes[id]?.label || id
    return {
      research: s.slug,
      view: s.view,
      explorer_tab: s.view === 'explorer' ? s.tab : undefined,
      map: s.view === 'explorer' ? s.mapMode : undefined,
      selection: s.selection.slice(0, 40).map((id) => ({ id, label: label(id) })),
      focused: s.focused ? { id: s.focused, label: label(s.focused) } : undefined,
      question: s.focusedQuestion || undefined,
      lineage: s.view === 'lineage' ? { seeds: s.lineage.seeds, depth: s.lineage.depth, direction: s.lineage.direction } : undefined,
      highlighted_gap: s.highlightGap || undefined,
      filter: s.filter.text || s.filter.category || s.filter.paper_type ? s.filter : undefined,
      n_papers_visible: Object.keys(s.preview ? s.preview.papers : s.papers).length,
      lineage_tab: s.view === 'lineage' ? s.lineageTab : undefined,
      branch: s.trajectory?.checked_out,
      tip: s.trajectory?.tip,
      selected_step: s.selectedStep ? { id: s.selectedStep, title: s.trajectory?.steps.find((x) => x.id === s.selectedStep)?.title } : undefined,
      previewing_step: s.preview ? s.preview.step : undefined
    }
  },

  refreshTrajectory: async () => {
    const slug = get().slug
    if (!slug) return
    try {
      const t = await api.get<Trajectory>(`/api/r/${slug}/trajectory`)
      if (get().slug !== slug) return
      const ids = new Set(t.steps.map((x) => x.id))
      set({ trajectory: t, trajectoryError: null, selectedStep: get().selectedStep && ids.has(get().selectedStep!) ? get().selectedStep : null })
    } catch (e) {
      if (get().slug === slug) set({ trajectory: null, trajectoryError: String((e as Error)?.message ?? e) })
    }
  },

  selectStep: (id) => set({ selectedStep: id }),

  previewStep: async (id) => {
    const { slug, trajectory: t } = get()
    const token = ++previewToken
    if (!id || !slug || !t || id === t.tip) {
      if (get().preview) set({ preview: null })
      return
    }
    const step = t.steps.find((x) => x.id === id)
    const base = { step: id, title: step?.title || id, branch: step?.branch || '' }
    const key = `${slug}|${id}`
    let snap = snapshots.get(key)
    if (!snap) {
      const prev = get().preview
      set({ preview: prev ? { ...prev, ...base, loading: true } : { ...base, papers: {}, questions: [], counts: { papers: 0, methods: 0, datasets: 0, questions: 0, opportunities: 0 }, loading: true } })
      try {
        snap = await api.get<Snapshot>(`/api/r/${slug}/snapshot?step=${enc(id)}`)
      } catch {
        if (token === previewToken) set({ preview: null })
        return
      }
      snapshots.set(key, snap)
    }
    if (token !== previewToken || get().slug !== slug) return
    const papers: Record<string, PaperRow> = {}
    for (const p of snap.papers) papers[p.id] = p
    set({ preview: { ...base, papers, questions: snap.questions, counts: snap.counts } })
  },

  checkout: async (branch) => {
    const slug = get().slug
    if (!slug) return
    previewToken++
    set({ preview: null })
    await api.post(`/api/r/${slug}/checkout`, { branch })
    await get().refreshTrajectory()
  }
}))

function runUiCommand(c: any): void {
  const s = useStore.getState()
  switch (c.action) {
    case 'set_view':
      s.set({ view: c.view ?? s.view, tab: c.tab ?? s.tab, mapMode: c.map ?? s.mapMode })
      break
    case 'focus':
      if (String(c.id).startsWith('q:') || s.questions.find((q) => q.id === c.id)) {
        s.set({ view: 'explorer', tab: 'questions', focusedQuestion: String(c.id).replace(/^q:/, '') })
      } else s.set({ focused: c.id, selection: [c.id] })
      break
    case 'select':
      s.set({ selection: c.ids || [] })
      break
    case 'show_lineage':
      s.showLineage(c.ids || [], c.depth, c.direction)
      break
    case 'filter':
      s.set({ view: 'explorer', tab: 'papers', filter: { text: c.text || '', category: c.category || null, paper_type: c.paper_type || null } })
      break
    case 'show_trajectory':
      // From the chat's ui_show_trajectory tool: {tab?: 'trajectory' | 'timeline' | 'graph', step?, branch?}
      s.set({ view: 'lineage', lineageTab: c.tab === 'timeline' || c.tab === 'graph' ? c.tab : 'trajectory' })
      if (c.step) s.selectStep(c.step)
      else if (c.branch) {
        const b = s.trajectory?.branches.find((x) => x.name === c.branch)
        if (b) s.selectStep(b.head)
      }
      void s.refreshTrajectory()
      break
    case 'highlight_gap':
      s.set({ highlightGap: { row: c.row, col: c.col }, view: 'lineage', lineage: { ...s.lineage, showMatrix: true } })
      break
  }
}

function applyChatEvent(ev: any): void {
  const s = useStore.getState()
  const msgs = [...s.chat.messages]
  let last = msgs[msgs.length - 1]
  if (!last || last.role !== 'assistant' || !last.pending) {
    last = { role: 'assistant', text: '', tools: [], pending: true }
    msgs.push(last)
  } else {
    last = { ...last, tools: [...(last.tools || [])] }
    msgs[msgs.length - 1] = last
  }
  let busy = true
  switch (ev.kind) {
    case 'init':
      s.set({ chat: { ...s.chat, mcp: ev.mcp } })
      return
    case 'text':
      last.text += ev.text
      break
    case 'tool':
      last.tools!.push({ id: ev.id, name: ev.name, input: ev.input })
      break
    case 'tool_result':
      last.tools = last.tools!.map((t) => (t.id === ev.id ? { ...t, done: true, is_error: ev.is_error } : t))
      break
    case 'done':
      last.pending = false
      busy = false
      break
    case 'error':
      last.error = ev.message
      last.pending = false
      busy = false
      break
  }
  s.set({ chat: { ...useStore.getState().chat, messages: msgs, busy } })
}
