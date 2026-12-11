// App state. Live deltas from the backend are applied in place, so the map, list and graph
// update without a reload when papers are added or removed.
import { create } from 'zustand'
import { api, enc } from './api'
import { setCategoryOrder } from './colors'
import type { ChatMsg, Delta, GEdge, GNode, Job, Learner, MapName, Opportunity, PaperRow, QuestionRow, Research, Snapshot, Trajectory } from './types'

export type Direction = 'up' | 'down' | 'both'
/** The right-side panel's pages: the Explorer subpages, the remaining Lineage subpages and Jobs. */
export type PageId = 'papers' | 'questions' | 'categories' | 'opportunities' | 'graph' | 'gaps' | 'jobs'
export const PAGE_IDS: PageId[] = ['papers', 'questions', 'categories', 'opportunities', 'graph', 'gaps', 'jobs']
/** The center shows either the timeline (step list) or the PR-style chat feed, never both. */
export type CenterView = 'chat' | 'timeline'
/** Toolbar/branch dialogs of the trajectory views (New branch, Ask question, Add method, Fork, Merge, Checkout). */
export type DialogKind = 'branch' | 'question' | 'method' | 'dataset' | 'fork' | 'merge' | 'checkout'
export interface DialogState { kind: DialogKind; from?: string; branch?: string }
/** Right-click menu over a step row or a branch row in the nav rail. */
export interface CtxMenuState { x: number; y: number; stepId?: string; branchName?: string }

/** Does the research have unanalysed changes since the last completed analysis? Drives the Analyse icon. */
export function needsAnalyse(s: Pick<State, 'trajectory' | 'papers'>): boolean {
  const steps = s.trajectory?.steps ?? []
  let lastAnalysis = -1
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i].kind === 'analysis_completed') { lastAnalysis = i; break }
  if (lastAnalysis === -1) return Object.values(s.papers).some((p) => p.origin === 'extracted')
  return steps.slice(lastAnalysis + 1).some((x) => ['paper_added', 'node_removed', 'node_restored', 'entity_linked', 'method_added'].includes(x.kind))
}

/** Read-only state at a step, shown in the Papers/Questions pages instead of the live research (Snapshot tab). */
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
  mapMode: MapName
  filter: Filter
  selection: string[]
  focused: string | null
  focusedQuestion: string | null
  lineage: { seeds: string[]; depth: number; direction: Direction; kinds: string[]; basis: string[] }
  highlightGap: { row: string; col: string } | null
  /** Opportunity to flash on the Opportunities page (set by the chat's inline "opportunity" chip). */
  highlightedOpportunity: string | null
  chat: { id: string | null; messages: ChatMsg[]; busy: boolean; draft: string; mcp?: Record<string, string> }
  /** Review (learn the area) or Research (find gaps and build); kept per research. */
  chatMode: 'review' | 'research'
  /** What the guided review found about the researcher (null until the research has any). */
  learner: Learner | null
  refreshLearner: () => Promise<void>
  lastRemoved: string | null
  /** Center pane: the PR-style chat feed or the trajectory timeline. */
  centerView: CenterView
  /** Left trajectory-nav rail: open (pinned in layout) or closed; width in px, draggable. */
  railPinned: boolean
  railWidth: number
  /** Right pages panel: open or closed; width in px, draggable. */
  pagesPinned: boolean
  pagesWidth: number
  /** Open pages of the right-side panel, in tab order. */
  pages: PageId[]
  activePage: PageId | null
  /** Open trajectory dialog and right-click menu, shared by the nav rail and the center (one shell-level mount each). */
  dlg: DialogState | null
  ctxMenu: CtxMenuState | null
  /** Opens the Settings dialog on a given section (e.g. 'providers' or 'agent' from the model picker). */
  settingsSection: string | null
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
  openPage: (page: PageId) => void
  closePage: (page: PageId) => void
  /** Moves an open page tab to sit just before `before` (or to the end when null). */
  movePage: (page: PageId, before: PageId | null) => void
  openDialog: (d: DialogState) => void
  openCtxMenu: (m: CtxMenuState) => void
  setPanelWidth: (side: 'rail' | 'pages', width: number) => void
  removeNode: (id: string) => Promise<void>
  restoreNode: (id: string) => Promise<void>
  uiContext: () => Record<string, any>
  refreshTrajectory: () => Promise<void>
  selectStep: (id: string | null) => void
  /** Loads GET snapshot?step= and shows it in the Explorer pages, read-only; null (or the tip) goes back to live data. */
  previewStep: (id: string | null) => Promise<void>
  checkout: (branch: string) => Promise<void>
}

const snapshots = new Map<string, Snapshot>()
let previewToken = 0

export const DEFAULT_KINDS = ['introduces', 'uses', 'extends', 'originates_in', 'cites']
/** Graph tab basis filter (citation / method / similarity / dataset / task); similarity is fetched on demand. */
export const DEFAULT_BASIS = ['citation', 'method', 'dataset', 'task']
export const ALL_KINDS = ['introduces', 'uses', 'extends', 'compares', 'originates_in', 'evaluates_on', 'cites', 'addresses', 'asks']

/** Starts a fresh chat session (used when a new line of inquiry — branch, question, method — opens). */
/** Send a chat message from a button (a card's "Start", "Switch"): the same turn the composer starts. */
export async function sendChat(text: string): Promise<void> {
  const st = useStore.getState()
  if (!st.slug || st.chat.busy) return
  const context = st.uiContext()
  const at = new Date().toISOString()
  useStore.setState((s) => ({ chat: { ...s.chat, messages: [...s.chat.messages, { role: 'user', text, at, context }, { role: 'assistant', text: '', at, tools: [], parts: [], pending: true }], busy: true, draft: '' } }))
  const r = await api.post<{ chat_id: string }>(`/api/r/${st.slug}/chat`, { chat_id: st.chat.id, text, images: [], context })
  useStore.setState((s) => ({ chat: { ...s.chat, id: r.chat_id } }))
}

export function startChat() {
  useStore.setState((st) => ({ chat: { ...st.chat, id: null, messages: [], busy: false, draft: '' }, centerView: 'chat' }))
}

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
  mapMode: 'topic',
  filter: { text: '', category: null, paper_type: null },
  selection: [],
  focused: null,
  focusedQuestion: null,
  lineage: { seeds: [], depth: 2, direction: 'up', kinds: DEFAULT_KINDS, basis: DEFAULT_BASIS },
  highlightGap: null,
  highlightedOpportunity: null,
  chat: { id: null, messages: [], busy: false, draft: '' },
  chatMode: 'research',
  learner: null,
  lastRemoved: null,
  centerView: localStorage.getItem('pmr.centerView') === 'timeline' ? 'timeline' : 'chat',
  railPinned: localStorage.getItem('pmr.railPinned') === '1',
  railWidth: Math.max(220, Math.min(600, Number(localStorage.getItem('pmr.railWidth')) || 300)),
  pagesPinned: localStorage.getItem('pmr.pagesPinned') === '1', // closed on a first start; opens when the user asks
  pagesWidth: Math.max(340, Math.min(960, Number(localStorage.getItem('pmr.pagesWidth')) || 480)),
  pages: (() => { try { return (JSON.parse(localStorage.getItem('pmr.pages') || '[]') as PageId[]).filter((p) => PAGE_IDS.includes(p)) } catch { return [] } })(),
  activePage: (() => {
    const pages = (() => { try { return (JSON.parse(localStorage.getItem('pmr.pages') || '[]') as PageId[]).filter((p) => PAGE_IDS.includes(p)) } catch { return [] } })()
    const a = localStorage.getItem('pmr.activePage') as PageId
    return pages.includes(a) ? a : pages[0] ?? null
  })(),
  trajectory: null,
  trajectoryError: null,
  selectedStep: null,
  preview: null,
  dlg: null,
  ctxMenu: null,
  settingsSection: null,

  set: (p) => {
    if (p.centerView) localStorage.setItem('pmr.centerView', p.centerView)
    if (p.chatMode) localStorage.setItem(`pmr.chatMode.${p.slug ?? get().slug}`, p.chatMode)
    if (p.railPinned != null) localStorage.setItem('pmr.railPinned', p.railPinned ? '1' : '0')
    if (p.pagesPinned != null) localStorage.setItem('pmr.pagesPinned', p.pagesPinned ? '1' : '0')
    if (p.pages) localStorage.setItem('pmr.pages', JSON.stringify(p.pages))
    if (p.activePage !== undefined) localStorage.setItem('pmr.activePage', p.activePage ?? '')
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
    // Review (learn first) until the research has been analysed, unless the researcher chose a mode for it.
    const chosen = localStorage.getItem(`pmr.chatMode.${slug}`)
    set({ chatMode: chosen === 'review' || chosen === 'research' ? chosen : get().questions.length ? 'research' : 'review' })
    void get().refreshLearner()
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
      case 'learner':
        if (e.research === s.slug) void get().refreshLearner()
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
    get().openPage('graph')
    set({ lineage: { ...l, seeds: ids, depth: depth ?? l.depth, direction: direction ?? l.direction }, selection: ids })
  },

  openPage: (page) => {
    const { pages, activePage, pagesPinned } = get()
    // Opening a page (from the chat, a chip, the nav) also opens the panel it lives in, which starts closed.
    if (!pagesPinned) {
      localStorage.setItem('pmr.pagesPinned', '1')
      set({ pagesPinned: true })
    }
    if (pages.includes(page) && activePage === page) return
    const next = pages.includes(page) ? pages : [...pages, page]
    localStorage.setItem('pmr.pages', JSON.stringify(next))
    set({ pages: next, activePage: page })
  },

  closePage: (page) => {
    const { pages, activePage } = get()
    const i = pages.indexOf(page)
    if (i === -1) return
    const next = pages.filter((p) => p !== page)
    const act = activePage === page ? next[Math.min(i, next.length - 1)] ?? null : activePage
    localStorage.setItem('pmr.pages', JSON.stringify(next))
    localStorage.setItem('pmr.activePage', act ?? '')
    set({ pages: next, activePage: act })
  },

  movePage: (page, before) => {
    const { pages } = get()
    if (!pages.includes(page) || page === before) return
    const rest = pages.filter((p) => p !== page)
    const at = before ? rest.indexOf(before) : -1
    const next = at === -1 ? [...rest, page] : [...rest.slice(0, at), page, ...rest.slice(at)]
    if (next.every((p, i) => p === pages[i])) return
    localStorage.setItem('pmr.pages', JSON.stringify(next))
    set({ pages: next })
  },

  openDialog: (d) => set({ dlg: d }),
  openCtxMenu: (m) => set({ ctxMenu: m }),

  setPanelWidth: (side, width) => {
    const w = side === 'rail' ? Math.max(220, Math.min(600, width)) : Math.max(340, Math.min(960, width))
    localStorage.setItem(side === 'rail' ? 'pmr.railWidth' : 'pmr.pagesWidth', String(w))
    set(side === 'rail' ? { railWidth: w } : { pagesWidth: w })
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
    const explorerPage = ['papers', 'questions', 'categories', 'opportunities'].includes(s.activePage ?? '') ? s.activePage : undefined
    return {
      research: s.slug,
      chat_mode: s.chatMode,
      // The shell is fixed (trajectory center + page panel); the chat reads the open page as the "view".
      view: 'trajectory',
      explorer_tab: explorerPage ?? undefined,
      map: s.activePage === 'papers' ? s.mapMode : undefined,
      selection: s.selection.slice(0, 40).map((id) => ({ id, label: label(id) })),
      focused: s.focused ? { id: s.focused, label: label(s.focused) } : undefined,
      question: s.focusedQuestion || undefined,
      lineage: s.activePage === 'graph' ? { seeds: s.lineage.seeds, depth: s.lineage.depth, direction: s.lineage.direction } : undefined,
      highlighted_gap: s.highlightGap || undefined,
      filter: s.filter.text || s.filter.category || s.filter.paper_type ? s.filter : undefined,
      n_papers_visible: Object.keys(s.preview ? s.preview.papers : s.papers).length,
      lineage_tab: s.activePage === 'graph' ? 'graph' : s.activePage === 'gaps' ? 'gaps' : 'trajectory',
      branch: s.trajectory?.checked_out,
      tip: s.trajectory?.tip,
      selected_step: s.selectedStep ? { id: s.selectedStep, title: s.trajectory?.steps.find((x) => x.id === s.selectedStep)?.title } : undefined,
      previewing_step: s.preview ? s.preview.step : undefined
    }
  },

  refreshLearner: async () => {
    const slug = get().slug
    if (!slug) return
    try {
      const l = await api.get<Learner>(`/api/r/${slug}/learner`)
      if (get().slug === slug) set({ learner: l.updated ? l : null })
    } catch {
      /* an older backend has no learner endpoint: no marks */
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
      // From the chat's ui_set_view tool: {view: 'explorer' | 'lineage', tab?, map?}. The shell has
      // no views anymore: explorer tabs open their page, lineage opens the graph page.
      if (PAGE_IDS.includes(c.tab)) s.openPage(c.tab)
      else if (c.view === 'lineage') s.openPage('graph')
      if (c.map) s.set({ mapMode: c.map })
      break
    case 'focus':
      if (String(c.id).startsWith('q:') || s.questions.find((q) => q.id === c.id)) {
        s.openPage('questions')
        s.set({ focusedQuestion: String(c.id).replace(/^q:/, '') })
      } else s.set({ focused: c.id, selection: [c.id] })
      break
    case 'select':
      s.set({ selection: c.ids || [] })
      break
    case 'show_lineage':
      s.showLineage(c.ids || [], c.depth, c.direction)
      break
    case 'filter':
      s.openPage('papers')
      s.set({ filter: { text: c.text || '', category: c.category || null, paper_type: c.paper_type || null } })
      break
    case 'show_trajectory':
      // From the chat's ui_show_trajectory tool: {tab?: 'trajectory' | 'graph' | 'gaps', step?, branch?}
      if (c.tab === 'graph' || c.tab === 'gaps') s.openPage(c.tab)
      else s.set({ centerView: 'timeline' })
      if (c.step) s.selectStep(c.step)
      else if (c.branch) {
        const b = s.trajectory?.branches.find((x) => x.name === c.branch)
        if (b) s.selectStep(b.head)
      }
      void s.refreshTrajectory()
      break
    case 'highlight_gap':
      s.openPage('gaps')
      s.set({ highlightGap: { row: c.row, col: c.col } })
      break
  }
}

function applyChatEvent(ev: any): void {
  const s = useStore.getState()
  const msgs = [...s.chat.messages]
  let last = msgs[msgs.length - 1]
  const at = new Date().toISOString()
  if (!last || last.role !== 'assistant' || !last.pending) {
    last = { role: 'assistant', text: '', tools: [], parts: [], at, pending: true }
    msgs.push(last)
  } else {
    last = { ...last, tools: [...(last.tools || [])], parts: [...(last.parts || [])] }
    msgs[msgs.length - 1] = last
  }
  // Append to the open part of a kind, or start a new one, so parts keep the order events happened in.
  const append = (kind: 'text' | 'thinking', text: string) => {
    const parts = last.parts!
    const tail = parts[parts.length - 1]
    if (tail?.kind === 'text' && kind === 'text') parts[parts.length - 1] = { ...tail, text: tail.text + text }
    else if (tail?.kind === 'thinking' && kind === 'thinking' && !tail.done) parts[parts.length - 1] = { ...tail, text: tail.text + text }
    else if (kind === 'thinking') parts.push({ kind: 'thinking', text, at, done: false })
    else parts.push({ kind: 'text', text, at })
  }
  let busy = true
  switch (ev.kind) {
    case 'init':
      s.set({ chat: { ...s.chat, mcp: ev.mcp } })
      return
    case 'thinking_start': {
      const tail = last.parts![last.parts!.length - 1]
      if (tail?.kind !== 'thinking' || tail.done) last.parts!.push({ kind: 'thinking', text: '', at, done: false })
      break
    }
    case 'thinking':
      append('thinking', ev.text ?? '')
      break
    case 'thinking_end': {
      const parts = last.parts!
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]
        if (p.kind === 'thinking' && !p.done) { parts[i] = { ...p, done: true }; break }
      }
      break
    }
    case 'text':
      last.text += ev.text
      append('text', ev.text)
      break
    case 'tool': {
      const t = { id: ev.id, name: ev.name, input: ev.input, at, done: false }
      last.tools!.push(t)
      last.parts!.push({ kind: 'tool', ...t })
      break
    }
    case 'tool_result':
      last.tools = last.tools!.map((t) => (t.id === ev.id ? { ...t, done: true, is_error: ev.is_error, ms: ev.ms, output: ev.output } : t))
      last.parts = last.parts!.map((p) => (p.kind === 'tool' && p.id === ev.id ? { ...p, done: true, is_error: ev.is_error, ms: ev.ms, output: ev.output } : p))
      break
    case 'done':
      last.pending = false
      last.done_at = at
      busy = false
      break
    case 'error':
      last.error = ev.message
      last.pending = false
      last.done_at = at
      busy = false
      break
  }
  s.set({ chat: { ...useStore.getState().chat, messages: msgs, busy } })
}
