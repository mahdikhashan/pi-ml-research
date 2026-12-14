// UI-side shapes of API responses. Record types mirror /schema (see generated/schema.ts).
export type Kind = 'paper' | 'method' | 'dataset' | 'task' | 'question' | 'ref'
export interface GNode { id: string; kind: Kind; label: string; attrs?: Record<string, any> | null; removed?: boolean }
export interface GEdge { src: string; dst: string; kind: string }
export interface Delta { rev: number; added_nodes: GNode[]; removed_nodes: string[]; changed_nodes: GNode[]; added_edges: GEdge[]; removed_edges: GEdge[] }
export type MapName = 'topic' | 'problem' | 'method'
export interface PaperRow {
  id: string; title: string; authors: string[]; year?: number; paper_type: string; category: string; group?: string
  origin: 'extracted' | 'corpus'; maps: Partial<Record<MapName, [number, number]>>; summary?: string; keywords: string[]
  question_ids: string[]; n_methods: number; n_datasets: number
}
export interface QuestionRow {
  id: string; question: string; label: string; n_papers: number; status?: string; answered: boolean
  bottom_line?: string; approaches: string[]; paper_ids: string[]; map: [number, number]; origin: 'analysis' | 'corpus'
}
export interface Research { slug: string; name: string; origin: string; data_source?: string; created_at: string; n_papers?: number }
export interface Job { id: string; kind: string; research?: string; label: string; status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'; step?: string; detail?: any; error?: string; started: number; finished?: number; paper_id?: string; input?: string; calls?: JobCall[] }
/** One model call of a job: a pi subagent run. */
export interface JobCall { role: string; model: string; duration_ms?: number; cost_usd?: number | null; attempts?: number; tool_calls?: number; error?: string }
/** One step of an assistant turn, in the order it happened: thinking, text, or a tool call (with its result). */
export type ChatPart =
  | { kind: 'text'; text: string; at?: string }
  | { kind: 'thinking'; text: string; at?: string; done?: boolean }
  | { kind: 'steer'; text: string; at?: string }
  | { kind: 'tool'; id: string; name: string; input?: any; at?: string; done?: boolean; is_error?: boolean; ms?: number; output?: string; papers?: { id: string; title: string; year?: number }[] }
export interface ChatMsg {
  role: 'user' | 'assistant'; text: string; at?: string; images?: string[]; context?: any; error?: string; pending?: boolean
  /** Assistant turns with the Auto model: the model the router picked, why, and which one failed before it. */
  route?: { provider: string; model: string; name?: string; reason?: string; after?: string }
  /** Assistant turns only: the ordered stream (thinking / text / tool) the feed renders inline. */
  parts?: ChatPart[]
  /** Assistant turns only: when the turn finished (its steps and jobs are interleaved up to here). */
  done_at?: string
  tools?: { id: string; name: string; input: any; done?: boolean; is_error?: boolean; ms?: number; output?: string; papers?: { id: string; title: string; year?: number }[] }[]
}
export interface Opportunity { id: string; title: string; kind: string; rationale: string; from: Record<string, any>; supporting_evidence: { paper: string; evidence: string }[]; related_methods: string[]; related_datasets: string[]; novelty_check?: string; created_at: string }

// Research trajectory (Lineage → Trajectory): shapes of the /api/r/{slug} trajectory endpoints.
export type StepKind = 'research_created' | 'paper_added' | 'node_removed' | 'node_restored' | 'entity_linked' | 'analysis_completed'
  | 'opportunity_saved' | 'corpus_loaded' | 'question_asked' | 'method_added' | 'dataset_added' | 'eval_added' | 'branch_created' | 'merge' | 'fork' | 'note'
export interface StepRefs { papers: string[]; methods: string[]; questions: string[]; opportunities: string[] }
export interface Stats { likes: number; comments: number }
export interface Step {
  id: string; parents: string[]; branch: string; kind: StepKind | string; title: string; author: string; at: string
  payload: Record<string, any>; refs: StepRefs; stats: Stats; status?: 'verified' | 'disputed' | null
}
export type BranchKind = 'main' | 'question' | 'method' | 'dataset' | 'eval' | 'branch'
export interface Branch {
  name: string; kind: BranchKind | string; title?: string | null; head: string; base: string | null; created_at: string
  ahead: number; behind: number; merged_into: string | null; archived?: boolean; stats: Stats
}
export interface ForkRef { research: string; name: string; step: string }
export interface Trajectory {
  research: string; checked_out: string; tip: string; branches: Branch[]; steps: Step[]
  forked_from: ForkRef | null; forks: ForkRef[]
}
export type Basis = 'citation' | 'method' | 'similarity' | 'dataset' | 'task'
export interface StepLink { src: string; dst: string; kind: string; basis: Basis | string }
export type AnnotationTargetType = 'branch' | 'step' | 'question' | 'opportunity'
export interface Annotation { id: string; target: { type: AnnotationTargetType; id: string }; kind: 'comment' | 'like'; text?: string | null; author: string; at: string }
export interface StepDiff {
  papers_added: { id: string; title: string }[]; papers_removed: { id: string; title: string }[]
  methods_added: { id: string; label: string }[]; methods_removed: { id: string; label: string }[]
  datasets_added?: { id: string; label: string }[]; evals_added?: { id: string; label: string }[]
  questions_added: { id: string; label: string }[]; opportunities_added: { id: string; title: string }[]
}
export interface StepDetail { step: Step; diff: StepDiff; links: StepLink[]; annotations: Annotation[] }
export interface Snapshot {
  step: string; papers: PaperRow[]; questions: { id: string; label: string }[]
  counts: { papers: number; methods: number; datasets: number; questions: number; opportunities: number }
}
export interface SimilarLink { src: string; dst: string; score: number; kind: 'similar_to'; basis: 'similarity' }
