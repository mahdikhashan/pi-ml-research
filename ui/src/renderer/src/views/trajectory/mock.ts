// Contract-shaped fixtures for the trajectory endpoints, for renderer-only dev without the backend's
// trajectory API: open http://localhost:5173/?api=http://127.0.0.1:8765&mock=trajectory
// Only the new endpoints are answered here (trajectory, steps, snapshot, branches, checkout, POST questions,
// methods, merge, fork, annotations, similar-links); everything else goes to the real backend.
// Loaded by lib/api.ts initApi() only when ?mock=trajectory is in the URL of a plain browser.
// Every write is logged to the console as "[mock] METHOD path body" and kept in window.__pmrMock.log.
import { rawReq } from '../../lib/api'
import { userName } from '../../lib/settings'
import { useStore } from '../../lib/store'
import type { Annotation, Branch, PaperRow, Snapshot, Step, StepDetail, StepDiff, StepLink, Trajectory } from '../../lib/types'

// ---------- catalogue ----------
type P = [id: string, title: string, authors: string[], year: number, category: string, xy: [number, number], methods: string[], datasets: string[], cites: string[]]
const PAPERS: P[] = [
  ['arxiv:1706.03762', 'Attention Is All You Need', ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar'], 2017, 'Transformers', [0.1, 0.2], ['m:transformer', 'm:post-ln'], ['d:wmt14'], []],
  ['arxiv:1810.04805', 'BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding', ['Jacob Devlin', 'Ming-Wei Chang', 'Kenton Lee'], 2018, 'Pre-training', [0.35, 0.45], ['m:mlm', 'm:transformer'], ['d:glue', 'd:squad'], ['arxiv:1706.03762']],
  ['arxiv:2002.04745', 'On Layer Normalization in the Transformer Architecture', ['Ruibin Xiong', 'Yunchang Yang', 'Di He'], 2020, 'Normalization', [-0.3, 0.5], ['m:pre-ln', 'm:layer-norm'], ['d:wmt14', 'd:iwslt14'], ['arxiv:1706.03762', 'arxiv:1810.04805']],
  ['arxiv:2104.09864', 'RoFormer: Enhanced Transformer with Rotary Position Embedding', ['Jianlin Su', 'Yu Lu', 'Shengfeng Pan'], 2021, 'Positional encoding', [0.6, -0.1], ['m:rope'], ['d:cail2019'], ['arxiv:1706.03762']],
  ['arxiv:2004.05150', 'Longformer: The Long-Document Transformer', ['Iz Beltagy', 'Matthew E. Peters', 'Arman Cohan'], 2020, 'Efficient attention', [0.2, -0.55], ['m:sliding-window'], ['d:text8', 'd:wikihop'], ['arxiv:1706.03762', 'arxiv:1810.04805']],
  ['arxiv:2205.14135', 'FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness', ['Tri Dao', 'Daniel Y. Fu', 'Stefano Ermon'], 2022, 'Efficient attention', [0.35, -0.7], ['m:flash'], ['d:lra', 'd:openwebtext'], ['arxiv:1706.03762', 'arxiv:2004.05150']],
  ['arxiv:1910.07467', 'Root Mean Square Layer Normalization', ['Biao Zhang', 'Rico Sennrich'], 2019, 'Normalization', [-0.45, 0.3], ['m:rmsnorm', 'm:layer-norm'], ['d:wmt14'], ['arxiv:1706.03762']],
  ['arxiv:2312.00752', 'Mamba: Linear-Time Sequence Modeling with Selective State Spaces', ['Albert Gu', 'Tri Dao'], 2023, 'State space models', [-0.6, -0.45], ['m:ssm'], ['d:pile', 'd:lra'], ['arxiv:2205.14135', 'arxiv:1706.03762']],
  ['arxiv:2305.13048', 'RWKV: Reinventing RNNs for the Transformer Era', ['Bo Peng', 'Eric Alcaide', 'Quentin Anthony'], 2023, 'State space models', [-0.75, -0.25], ['m:rwkv'], ['d:pile'], ['arxiv:1706.03762', 'arxiv:2205.14135']]
]
const PAPER = new Map(PAPERS.map((p) => [p[0], p]))
const METHOD_LABEL: Record<string, string> = {
  'm:transformer': 'Transformer', 'm:post-ln': 'Post-LN', 'm:pre-ln': 'Pre-LN', 'm:layer-norm': 'Layer normalization', 'm:mlm': 'Masked language modelling',
  'm:rope': 'Rotary position embedding', 'm:sliding-window': 'Sliding-window attention', 'm:flash': 'IO-aware exact attention',
  'm:rmsnorm': 'RMSNorm', 'm:ssm': 'Selective state space model', 'm:rwkv': 'Linear-attention RNN', 'm:rms-gate': 'RMS-Gate'
}
const QUESTION_LABEL: Record<string, string> = {
  q1: 'Where should layer norm go in a Transformer block?', q2: 'Does warm-up matter with pre-LN?', q3: 'How do position encodings extrapolate?',
  q4: 'Can exact attention be memory-efficient?', q5: 'Do SSMs match attention on recall tasks?', q6: 'Which normalisation trains most stably at depth?',
  'uq:pre-ln-long-seq': 'Is pre-LN better than post-LN for long sequences?'
}
const OPP_TITLE: Record<string, string> = {
  'op-preln-long': 'Pre-LN for 100k-token contexts', 'op-gated-ssm': 'Gated RMSNorm inside SSM blocks'
}

const row = (p: P): PaperRow => ({
  id: p[0], title: p[1], authors: p[2], year: p[3], paper_type: 'method', category: p[4], origin: 'extracted',
  maps: { topic: p[5], problem: [p[5][1], p[5][0]], method: [p[5][0] * 0.8, -p[5][1]] },
  summary: `${p[1]} (${p[3]}).`, keywords: [p[4].toLowerCase()], question_ids: [], n_methods: p[6].length, n_datasets: p[7].length
})

// ---------- fixture trajectory ----------
function hex12(key: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193
  for (let i = 0; i < key.length; i++) { h1 = Math.imul(h1 ^ key.charCodeAt(i), 16777619); h2 = Math.imul(h2 + key.charCodeAt(i), 2246822519) }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')).slice(0, 12)
}
const sid = (k: string) => `s_${hex12(k)}`
const EMPTY = { papers: [] as string[], methods: [] as string[], questions: [] as string[], opportunities: [] as string[] }

interface MockState { research: string; checked_out: string; steps: Step[]; branches: Branch[]; annotations: Annotation[]; forks: Trajectory['forks']; forked_from: Trajectory['forked_from'] }

function fixture(slug: string): MockState {
  const steps: Step[] = []
  const S = (key: string, branch: string, parents: string[], kind: string, title: string, at: string, author: string, refs: Partial<typeof EMPTY> = {}, extra: Partial<Step> = {}): string => {
    const id = sid(`${slug}:${key}`)
    steps.push({ id, parents: parents.map((p) => sid(`${slug}:${p}`)), branch, kind, title, author, at: `2026-${at}:00+00:00`, payload: {}, refs: { ...EMPTY, ...refs }, stats: { likes: 0, comments: 0 }, status: null, ...extra })
    return id
  }
  const paper = (k: string, branch: string, parent: string, pid: string, at: string, author: string) =>
    S(k, branch, [parent], 'paper_added', `Added ${PAPER.get(pid)![1]}`, at, author, { papers: [pid] }, { payload: { type: 'paper_added', id: pid } })
  S('root', 'main', [], 'research_created', 'Created research “Transformers lineage”', '11-20T09:00', userName(), {}, { payload: { type: 'research_created', slug, name: 'Transformers lineage' } })
  S('corpus', 'main', ['root'], 'corpus_loaded', 'Loaded the NeurIPS 2026 corpus (9,094 papers, 882 questions)', '11-20T09:04', 'pipeline', {}, { payload: { type: 'corpus_loaded', corpus: 'neurips-2026' } })
  paper('attn', 'main', 'corpus', 'arxiv:1706.03762', '11-20T09:30', userName())
  paper('bert', 'main', 'attn', 'arxiv:1810.04805', '11-21T10:15', 'chat')
  paper('preln', 'main', 'bert', 'arxiv:2002.04745', '11-22T14:02', userName())
  S('link', 'main', ['preln'], 'entity_linked', 'Linked “Pre-LN” to “Layer normalization”', '11-22T14:10', 'pipeline', { methods: ['m:pre-ln', 'm:layer-norm'] }, { payload: { type: 'entity_linked', alias: 'm:pre-ln', target: 'm:layer-norm' } })
  S('an1', 'main', ['link'], 'analysis_completed', 'Analysis: 4 questions, 3 verified', '11-23T08:40', 'pipeline', { questions: ['q1', 'q2', 'q3', 'q4'] }, { status: 'verified', payload: { type: 'analysis_completed', questions: 4 } })
  S('opp1', 'main', ['an1'], 'opportunity_saved', `Saved opportunity: ${OPP_TITLE['op-preln-long']}`, '11-23T09:05', 'chat', { opportunities: ['op-preln-long'] })
  paper('rope', 'main', 'opp1', 'arxiv:2104.09864', '11-25T11:20', userName())
  // q/ branch: a user question
  S('q1', 'q/pre-ln-long-seq', ['rope'], 'question_asked', `Asked: ${QUESTION_LABEL['uq:pre-ln-long-seq']}`, '11-26T10:00', userName(), { questions: ['uq:pre-ln-long-seq'] }, { payload: { type: 'question_asked', question: QUESTION_LABEL['uq:pre-ln-long-seq'] } })
  paper('q2', 'q/pre-ln-long-seq', 'q1', 'arxiv:2004.05150', '11-26T10:30', 'chat')
  S('q3', 'q/pre-ln-long-seq', ['q2'], 'analysis_completed', 'Analysis on q/pre-ln-long-seq: papers disagree', '11-27T16:45', 'pipeline', { questions: ['uq:pre-ln-long-seq'] }, { status: 'disputed' })
  paper('flash', 'main', 'rope', 'arxiv:2205.14135', '11-28T09:10', userName())
  // m/ branch: a user-defined method, merged back
  S('m1', 'm/rms-gate', ['flash'], 'method_added', 'Added method RMS-Gate (extends RMSNorm, Pre-LN)', '11-29T13:00', userName(), { methods: ['m:rms-gate'], papers: ['arxiv:2002.04745'] },
    { payload: { type: 'method_added', name: 'RMS-Gate', description: 'A learned gate on the RMS-normalised residual stream.', formalization: 'y = σ(Wx) ⊙ x / RMS(x)', builds_on: ['m:rmsnorm', 'arxiv:2002.04745'], basis: 'method' } })
  S('m2', 'm/rms-gate', ['m1'], 'note', 'Formalised the gate: y = σ(Wx) ⊙ x / RMS(x)', '11-30T15:20', userName())
  paper('m3', 'm/rms-gate', 'm2', 'arxiv:1910.07467', '12-01T10:05', 'chat')
  S('rm', 'main', ['flash'], 'node_removed', 'Removed RoFormer (out of scope)', '12-02T09:00', userName(), { papers: ['arxiv:2104.09864'] }, { payload: { type: 'node_removed', id: 'arxiv:2104.09864' } })
  S('merge', 'main', ['rm', 'm3'], 'merge', 'Merged m/rms-gate into main', '12-03T11:30', userName(), { methods: ['m:rms-gate'] }, { payload: { type: 'merge', source: 'm/rms-gate', target: 'main' } })
  S('an2', 'main', ['merge'], 'analysis_completed', 'Analysis: 6 questions, 4 verified, 1 no consensus', '12-04T08:15', 'pipeline', { questions: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'] }, { status: 'verified' })
  // a plain branch, not merged
  S('b1', 'explore-ssm', ['an2'], 'branch_created', 'Created branch explore-ssm', '12-05T10:00', userName(), {}, { payload: { type: 'branch_created', name: 'explore-ssm' } })
  paper('b2', 'explore-ssm', 'b1', 'arxiv:2305.13048', '12-05T10:20', 'chat')
  paper('mamba', 'main', 'an2', 'arxiv:2312.00752', '12-06T14:00', userName())
  S('fork', 'main', ['mamba'], 'fork', 'Forked into “Pre-LN study”', '12-07T09:30', userName(), {}, { payload: { type: 'fork', name: 'Pre-LN study' } })
  S('opp2', 'main', ['fork'], 'opportunity_saved', `Saved opportunity: ${OPP_TITLE['op-gated-ssm']}`, '12-08T08:00', 'chat', { opportunities: ['op-gated-ssm'] })

  const id = (k: string) => sid(`${slug}:${k}`)
  const B = (name: string, kind: string, title: string | null, head: string, base: string | null, merged_into: string | null = null): Branch =>
    ({ name, kind, title, head: id(head), base: base ? id(base) : null, created_at: steps.find((s) => s.id === id(base ?? 'root'))!.at, ahead: 0, behind: 0, merged_into, stats: { likes: 0, comments: 0 } })
  const branches = [
    B('main', 'main', null, 'opp2', null),
    B('q/pre-ln-long-seq', 'question', QUESTION_LABEL['uq:pre-ln-long-seq'], 'q3', 'rope'),
    B('m/rms-gate', 'method', 'RMS-Gate', 'm3', 'flash', 'main'),
    B('explore-ssm', 'branch', 'Do SSMs replace attention here?', 'b2', 'an2')
  ]
  const A = (k: string, type: Annotation['target']['type'], tid: string, kind: 'comment' | 'like', author: string, at: string, text?: string): Annotation =>
    ({ id: `a_${hex12(slug + k)}`, target: { type, id: tid }, kind, text: text ?? null, author, at: `2026-${at}:00+00:00` })
  const annotations = [
    A('1', 'step', id('an1'), 'like', 'alex', '11-23T10:00'),
    A('2', 'step', id('an2'), 'like', 'alex', '12-04T09:00'),
    A('3', 'step', id('an2'), 'like', 'sam', '12-04T09:30'),
    A('4', 'step', id('an2'), 'comment', 'alex', '12-04T09:40', 'q5 looks under-sampled: only two SSM papers.'),
    A('5', 'branch', 'q/pre-ln-long-seq', 'comment', 'sam', '11-27T17:00', 'Check the warm-up ablation in Xiong et al. before concluding.'),
    A('6', 'branch', 'q/pre-ln-long-seq', 'like', 'alex', '11-27T18:00'),
    A('7', 'step', id('q1'), 'comment', 'alex', '11-26T11:00', 'Worth adding a 32k-context baseline.'),
    A('8', 'step', id('m1'), 'like', 'sam', '11-29T14:00')
  ]
  return { research: slug, checked_out: 'main', steps, branches, annotations, forks: [], forked_from: null }
}

// ---------- state ----------
const db = new Map<string, MockState>()
const log: { method: string; path: string; body: unknown; at: string }[] = []
;(window as any).__pmrMock = { log, db }

function state(slug: string): MockState {
  let s = db.get(slug)
  if (!s) { s = fixture(slug); db.set(slug, s) }
  return s
}
const byId = (s: MockState) => new Map(s.steps.map((x) => [x.id, x]))
function ancestors(s: MockState, id: string): Set<string> {
  const m = byId(s)
  const out = new Set<string>()
  const stack = [id]
  while (stack.length) {
    const x = stack.pop()!
    if (out.has(x) || !m.has(x)) continue
    out.add(x)
    stack.push(...m.get(x)!.parents)
  }
  return out
}
const head = (s: MockState, name: string) => s.branches.find((b) => b.name === name)?.head
const tip = (s: MockState) => head(s, s.checked_out)!

interface Fold { papers: Set<string>; methods: Set<string>; questions: Set<string>; opportunities: Set<string> }
function stateAt(s: MockState, id: string | undefined): Fold {
  const f: Fold = { papers: new Set(), methods: new Set(), questions: new Set(), opportunities: new Set() }
  if (!id) return f
  const anc = ancestors(s, id)
  const steps = s.steps.filter((x) => anc.has(x.id)).sort((a, b) => a.at.localeCompare(b.at))
  for (const x of steps) {
    if (x.kind === 'node_removed') { x.refs.papers.forEach((p) => f.papers.delete(p)); x.refs.methods.forEach((m) => f.methods.delete(m)); continue }
    if (x.kind === 'paper_added' || x.kind === 'node_restored') for (const p of x.refs.papers) { f.papers.add(p); PAPER.get(p)?.[6].forEach((m) => f.methods.add(m)) }
    if (x.kind === 'method_added') x.refs.methods.forEach((m) => f.methods.add(m))
    x.refs.questions.forEach((q) => f.questions.add(q))
    x.refs.opportunities.forEach((o) => f.opportunities.add(o))
  }
  return f
}

function trajectory(s: MockState): Trajectory {
  const mainHead = head(s, 'main')!
  const mainAnc = ancestors(s, mainHead)
  const count = (type: string, tid: string) => {
    const a = s.annotations.filter((x) => x.target.type === type && x.target.id === tid)
    return { likes: a.filter((x) => x.kind === 'like').length, comments: a.filter((x) => x.kind === 'comment').length }
  }
  const branches = s.branches.map((b) => {
    const anc = ancestors(s, b.head)
    return { ...b, ahead: [...anc].filter((x) => !mainAnc.has(x)).length, behind: [...mainAnc].filter((x) => !anc.has(x)).length, stats: count('branch', b.name) }
  })
  return {
    research: s.research, checked_out: s.checked_out, tip: tip(s), branches,
    steps: s.steps.map((x) => ({ ...x, stats: count('step', x.id) })), forked_from: s.forked_from, forks: s.forks
  }
}

function linksOf(x: Step): StepLink[] {
  const out: StepLink[] = []
  for (const p of x.refs.papers) {
    const e = PAPER.get(p)
    if (!e || x.kind !== 'paper_added') continue
    e[6].forEach((m, i) => out.push({ src: p, dst: m, kind: i === 0 ? 'introduces' : 'uses', basis: 'method' }))
    e[8].forEach((c) => out.push({ src: p, dst: c, kind: 'cites', basis: 'citation' }))
    e[7].forEach((d) => out.push({ src: p, dst: d, kind: 'evaluates_on', basis: 'dataset' }))
  }
  if (x.kind === 'method_added') {
    for (const b of (x.payload.builds_on as string[]) || []) out.push({ src: x.refs.methods[0], dst: b, kind: x.payload.basis === 'citation' ? 'cites' : 'extends', basis: x.payload.basis === 'citation' ? 'citation' : 'method' })
  }
  if (x.kind === 'entity_linked') out.push({ src: x.payload.alias, dst: x.payload.target, kind: 'originates_in', basis: 'method' })
  return out
}

function detail(s: MockState, id: string): StepDetail {
  const x = s.steps.find((y) => y.id === id)
  if (!x) throw new Error(`GET steps/${id}: 404 unknown step`)
  const a = stateAt(s, x.parents[0])
  const b = stateAt(s, x.id)
  const plus = (A: Set<string>, B: Set<string>) => [...B].filter((v) => !A.has(v))
  const diff: StepDiff = {
    papers_added: plus(a.papers, b.papers).map((id) => ({ id, title: PAPER.get(id)?.[1] ?? id })),
    papers_removed: plus(b.papers, a.papers).map((id) => ({ id, title: PAPER.get(id)?.[1] ?? id })),
    methods_added: plus(a.methods, b.methods).map((id) => ({ id, label: METHOD_LABEL[id] ?? id })),
    methods_removed: plus(b.methods, a.methods).map((id) => ({ id, label: METHOD_LABEL[id] ?? id })),
    questions_added: plus(a.questions, b.questions).map((id) => ({ id, label: QUESTION_LABEL[id] ?? id })),
    opportunities_added: plus(a.opportunities, b.opportunities).map((id) => ({ id, title: OPP_TITLE[id] ?? id }))
  }
  const t = trajectory(s)
  return { step: t.steps.find((y) => y.id === id)!, diff, links: linksOf(x), annotations: s.annotations.filter((y) => y.target.type === 'step' && y.target.id === id) }
}

function snapshot(s: MockState, id: string): Snapshot {
  const f = stateAt(s, id)
  const papers = [...f.papers].map((p) => PAPER.get(p)).filter(Boolean).map((p) => row(p!))
  const datasets = new Set(papers.flatMap((p) => PAPER.get(p.id)![7]))
  return {
    step: id, papers, questions: [...f.questions].map((q) => ({ id: q, label: QUESTION_LABEL[q] ?? q })),
    counts: { papers: papers.length, methods: f.methods.size, datasets: datasets.size, questions: f.questions.size, opportunities: f.opportunities.size }
  }
}

const slugify = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x'
const now = () => new Date().toISOString().replace(/\.\d+Z$/, '+00:00')

function addStep(s: MockState, branch: string, parents: string[], kind: string, title: string, refs: Partial<typeof EMPTY> = {}, payload: Record<string, any> = {}): Step {
  const x: Step = { id: sid(`${s.research}:${branch}:${kind}:${Date.now()}:${Math.random()}`), parents, branch, kind, title, author: userName(), at: now(), payload: { type: kind, ...payload }, refs: { ...EMPTY, ...refs }, stats: { likes: 0, comments: 0 }, status: null }
  s.steps.push(x)
  const b = s.branches.find((y) => y.name === branch)
  if (b) b.head = x.id
  return x
}

function newBranch(s: MockState, name: string, kind: string, title: string | null, from: string | undefined): Branch {
  if (s.branches.some((b) => b.name === name)) throw new Error(`POST branches: 409 branch ${name} exists`)
  const base = from || tip(s)
  const b: Branch = { name, kind, title, head: base, base, created_at: now(), ahead: 0, behind: 0, merged_into: null, stats: { likes: 0, comments: 0 } }
  s.branches.push(b)
  return b
}

function emit(slug: string, reload = false) {
  setTimeout(() => {
    const st = useStore.getState()
    st.handleEvent({ type: 'trajectory', research: slug })
    if (reload) st.handleEvent({ type: 'records', research: slug, reload: true })
  }, 30)
}

// ---------- router ----------
function route(method: string, path: string, body: any): unknown {
  const m = path.match(/^\/api\/r\/([^/?]+)\/([^?]*)(?:\?(.*))?$/)
  if (!m) return undefined
  const slug = decodeURIComponent(m[1])
  const rest = m[2]
  const q = new URLSearchParams(m[3] || '')
  const handled = (v: unknown) => {
    if (method !== 'GET') { log.push({ method, path, body, at: now() }); console.info('[mock]', method, path, JSON.stringify(body ?? null)) }
    return v
  }
  if (method === 'GET' && rest === 'trajectory') {
    const s = state(slug)
    if (!s.forks.length && !s.forked_from) {
      const other = useStore.getState().researches.find((r) => r.slug !== slug)
      if (other) s.forks = [{ research: other.slug, name: other.name, step: head(s, 'main')! }]
    }
    return trajectory(s)
  }
  if (method === 'GET' && rest.startsWith('steps/')) return detail(state(slug), decodeURIComponent(rest.slice(6)))
  if (method === 'GET' && rest === 'snapshot') return snapshot(state(slug), q.get('step') || tip(state(slug)))
  if (method === 'GET' && rest === 'similar-links') {
    const ids = (q.get('papers') || '').split(',').filter(Boolean)
    const k = Number(q.get('k') || 5)
    const th = Number(q.get('threshold') || 0.8)
    const out: { src: string; dst: string; score: number; kind: 'similar_to'; basis: 'similarity' }[] = []
    for (const a of ids) {
      const scored = ids.filter((b) => b !== a).map((b) => ({ b, score: 0.7 + (parseInt(hex12([a, b].sort().join('|')).slice(0, 4), 16) / 0xffff) * 0.28 }))
      scored.sort((x, y) => y.score - x.score).slice(0, k).filter((x) => x.score >= th && a < x.b)
        .forEach((x) => out.push({ src: a, dst: x.b, score: Math.round(x.score * 1000) / 1000, kind: 'similar_to', basis: 'similarity' }))
    }
    return out
  }
  if (method === 'GET' && rest === 'annotations') {
    const s = state(slug)
    return s.annotations.filter((a) => a.target.type === q.get('target_type') && a.target.id === q.get('target_id'))
  }
  if (method === 'POST' && rest === 'branches') {
    const s = state(slug)
    const b = newBranch(s, body.name, body.kind || 'branch', body.title ?? null, body.from)
    addStep(s, b.name, [b.base!], 'branch_created', `Created branch ${b.name}`, {}, { name: b.name })
    if (body.checkout !== false) s.checked_out = b.name
    emit(slug, body.checkout !== false)
    return handled(trajectory(s).branches.find((x) => x.name === b.name))
  }
  if (method === 'POST' && rest === 'checkout') {
    const s = state(slug)
    if (!head(s, body.branch)) throw new Error(`POST checkout: 404 unknown branch ${body.branch}`)
    s.checked_out = body.branch
    emit(slug, true)
    return handled({ checked_out: s.checked_out, tip: tip(s) })
  }
  if (method === 'POST' && rest === 'questions') {
    const s = state(slug)
    const name = `q/${slugify(body.label || body.question)}`
    const qid = `uq:${slugify(body.label || body.question)}`
    QUESTION_LABEL[qid] = body.label || body.question
    newBranch(s, name, 'question', body.question, body.from)
    const step = addStep(s, name, [head(s, name)!], 'question_asked', `Asked: ${body.question}`, { questions: [qid] }, { question: body.question, label: body.label })
    s.checked_out = name
    emit(slug, true)
    const t = trajectory(s)
    return handled({ branch: t.branches.find((x) => x.name === name), step: t.steps.find((x) => x.id === step.id) })
  }
  if (method === 'POST' && rest === 'methods') {
    const s = state(slug)
    const key = slugify(body.name)
    const name = `m/${key}`
    METHOD_LABEL[`m:${key}`] = body.name
    newBranch(s, name, 'method', body.name, body.from)
    const step = addStep(s, name, [head(s, name)!], 'method_added', `Added method ${body.name}`, { methods: [`m:${key}`], papers: (body.builds_on || []).filter((x: string) => PAPER.has(x)) },
      { name: body.name, description: body.description, formalization: body.formalization, builds_on: body.builds_on, basis: body.basis || 'method' })
    s.checked_out = name
    emit(slug, true)
    const t = trajectory(s)
    return handled({ branch: t.branches.find((x) => x.name === name), step: t.steps.find((x) => x.id === step.id), node_id: `m:${key}` })
  }
  if (method === 'POST' && rest === 'merge') {
    const s = state(slug)
    const target = body.target || 'main'
    const src = s.branches.find((b) => b.name === body.source)
    if (!src || !head(s, target)) throw new Error('POST merge: 404 unknown branch')
    const step = addStep(s, target, [head(s, target)!, src.head], 'merge', `Merged ${src.name} into ${target}`, {}, { source: src.name, target })
    src.merged_into = target
    emit(slug, s.checked_out === target)
    return handled({ step: trajectory(s).steps.find((x) => x.id === step.id) })
  }
  if (method === 'POST' && rest === 'fork') {
    const s = state(slug)
    const at = body.step || tip(s)
    // A real (empty) research stands in for the fork, so "Open" works against the running backend.
    return handled(rawReq<{ slug: string }>('POST', '/api/researches', { name: body.name, origin: 'empty' }).then((r) => {
      s.forks.push({ research: r.slug, name: body.name, step: at })
      const f = state(r.slug)
      const src = useStore.getState().researches.find((x) => x.slug === slug)
      f.forked_from = { research: slug, step: at, name: src?.name || slug }
      addStep(s, s.checked_out, [tip(s)], 'fork', `Forked into “${body.name}”`, {}, { research: r.slug, step: at })
      emit(slug)
      return { research: r.slug }
    }))
  }
  if (method === 'POST' && rest === 'annotations') {
    const s = state(slug)
    const me = userName()
    if (body.kind === 'like') {
      const dup = s.annotations.find((a) => a.kind === 'like' && a.author === me && a.target.type === body.target.type && a.target.id === body.target.id)
      if (dup) return handled(dup)
    }
    const a: Annotation = { id: `a_${hex12(String(Math.random()))}`, target: body.target, kind: body.kind, text: body.text ?? null, author: me, at: now() }
    s.annotations.push(a)
    emit(slug)
    return handled(a)
  }
  if (method === 'DELETE' && rest.startsWith('annotations/')) {
    const s = state(slug)
    const aid = decodeURIComponent(rest.slice('annotations/'.length))
    s.annotations = s.annotations.filter((a) => a.id !== aid)
    emit(slug)
    return handled({ ok: true })
  }
  return undefined
}

export function mockRoute(method: string, path: string, body: unknown): Promise<unknown> | undefined {
  try {
    const r = route(method, path, body)
    return r === undefined ? undefined : Promise.resolve(r)
  } catch (e) {
    return Promise.reject(e)
  }
}
