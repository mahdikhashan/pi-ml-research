// Shared helpers for the trajectory views (Lineage → Trajectory): icons, branch colours,
// dates, and the edge-kind → basis mapping of the Graph tab.
import type { IconName } from '../components/Icon'
import type { Basis, Branch, Step, Trajectory } from './types'

/** Step kind → icon (components/Icon.tsx); unknown kinds use 'note'. */
export const KIND_ICON: Record<string, IconName> = {
  research_created: 'research', corpus_loaded: 'corpus', paper_added: 'add', node_removed: 'remove', node_restored: 'restore',
  entity_linked: 'link', analysis_completed: 'analysis', opportunity_saved: 'opportunity', question_asked: 'question',
  method_added: 'method', dataset_added: 'dataset', eval_added: 'eval', branch_created: 'branch', merge: 'merge', fork: 'fork', note: 'note', code_written: 'method', code_removed: 'remove'
}
export const KIND_LABEL: Record<string, string> = {
  research_created: 'Research created', corpus_loaded: 'Corpus loaded', paper_added: 'Paper added', node_removed: 'Removed',
  node_restored: 'Restored', entity_linked: 'Entity linked', analysis_completed: 'Analysis', opportunity_saved: 'Opportunity',
  question_asked: 'Question', method_added: 'Method', dataset_added: 'Dataset', eval_added: 'Eval', branch_created: 'Branch', merge: 'Merge', fork: 'Fork', note: 'Note', code_written: 'Code', code_removed: 'Code deleted'
}
export const BRANCH_ICON: Record<string, IconName> = { main: 'branch', question: 'question', method: 'method', dataset: 'dataset', eval: 'eval', branch: 'branch' }

const PALETTE = ['#ad7061', '#5f9180', '#c29a55', '#b96f82', '#5a8f9c', '#7d749f', '#8c9a5f', '#c07c52', '#647f9c', '#8f7396']

/** Branch name → colour; main first, then the order the backend lists them in. */
export function branchColors(t: Trajectory | null): Record<string, string> {
  const out: Record<string, string> = {}
  if (!t) return out
  const names = [...t.branches.map((b) => b.name), ...t.steps.map((s) => s.branch)]
  const ordered = ['main', ...names.filter((n) => n !== 'main')]
  for (const n of ordered) if (!(n in out)) out[n] = PALETTE[Object.keys(out).length % PALETTE.length]
  return out
}

export const shortId = (id: string) => id.replace(/^s_/, '').slice(0, 7)

export function relTime(at: string, now = Date.now()): string {
  const t = Date.parse(at)
  if (Number.isNaN(t)) return at
  const s = Math.round((now - t) / 1000)
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: new Date(t).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' })
}

export const fullTime = (at: string) => {
  const t = Date.parse(at)
  return Number.isNaN(t) ? at : new Date(t).toLocaleString(undefined, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** Steps newest first, children before parents (ties keep the backend's oldest→newest order reversed). */
export function newestFirst(steps: Step[]): Step[] {
  return steps.map((s, i) => ({ s, i, t: Date.parse(s.at) || 0 })).sort((a, b) => b.t - a.t || b.i - a.i).map((x) => x.s)
}

/** Heads: step id → branches whose head it is (checked-out first). */
export function headsByStep(t: Trajectory | null): Record<string, Branch[]> {
  const out: Record<string, Branch[]> = {}
  if (!t) return out
  for (const b of t.branches) (out[b.head] ||= []).push(b)
  for (const k in out) out[k].sort((a, b) => Number(b.name === t.checked_out) - Number(a.name === t.checked_out))
  return out
}

export const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, Math.max(1, n - 1)).trimEnd() + '…' : s)

export const BASES: Basis[] = ['citation', 'method', 'similarity', 'dataset', 'task']
export const BASIS_KINDS: Record<Basis, string[]> = {
  citation: ['cites'], method: ['introduces', 'uses', 'extends', 'compares', 'originates_in'], similarity: ['similar_to'],
  dataset: ['evaluates_on'], task: ['addresses']
}
export function basisOf(kind: string): Basis | null {
  for (const b of BASES) if (BASIS_KINDS[b].includes(kind)) return b
  return null
}
export const BASIS_COLOR: Record<string, string> = { citation: 'blue', method: 'teal', similarity: 'gray', dataset: 'orange', task: 'grape' }
