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
export interface Job { id: string; kind: string; research?: string; label: string; status: 'queued' | 'running' | 'done' | 'error'; step?: string; detail?: any; error?: string; started: number; paper_id?: string }
export interface ChatMsg { role: 'user' | 'assistant'; text: string; images?: string[]; tools?: { id: string; name: string; input: any; done?: boolean; is_error?: boolean }[]; error?: string; context?: any; pending?: boolean }
export interface Opportunity { id: string; title: string; kind: string; rationale: string; from: Record<string, any>; supporting_evidence: { paper: string; evidence: string }[]; related_methods: string[]; related_datasets: string[]; novelty_check?: string; created_at: string }
