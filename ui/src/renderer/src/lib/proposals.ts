// What each propose_* tool of the agent (agent/src/tools/changes.ts) asks, and what happens on "yes". The
// request is built here from the tool's arguments: a tool's output never says what gets called.
import { api, enc } from './api'

export interface Proposal { question: string; about: string; yes: string; done: string; run: (slug: string) => Promise<unknown> }

const quoted = (s?: string) => `“${s ?? ''}”`
const isBranch = (id: string) => id.startsWith('branch:')
const thing = (id: string) => (isBranch(id) ? `the branch ${id.slice(7)}` : id)

export function proposal(tool: string, input: any): Proposal | null {
  const a = input ?? {}
  const post = (slug: string, path: string, body: unknown) => api.post(`/api/r/${slug}${path}`, body)
  const patch = (slug: string, path: string, body: unknown) => api.patch(`/api/r/${slug}${path}`, body)
  switch (tool) {
    case 'propose_branch':
      return { question: `Create the branch ${a.name}?`, about: `${a.title && a.title !== a.name ? `${a.title}. ` : ''}It starts from the current tip and becomes the checked-out branch.`, yes: 'Yes, create it', done: `Created branch ${a.name}`, run: (s) => post(s, '/branches', { name: a.name, title: a.title ?? '' }) }
    case 'propose_question':
      return { question: 'Ask this question on its own branch?', about: a.question, yes: 'Yes, ask it', done: `Asked ${quoted(a.label ?? a.question)}`, run: (s) => post(s, '/questions', { question: a.question, label: a.label }) }
    case 'propose_method':
      return { question: `Add the method ${quoted(a.name)}?`, about: a.description || 'It gets its own m/ branch.', yes: 'Yes, add it', done: `Added method ${a.name}`, run: (s) => post(s, '/methods', { name: a.name, description: a.description ?? '', builds_on: a.builds_on ?? [] }) }
    case 'propose_dataset':
      return { question: `Add the dataset ${quoted(a.name)}?`, about: a.description || 'It gets its own d/ branch.', yes: 'Yes, add it', done: `Added dataset ${a.name}`, run: (s) => post(s, '/datasets', { name: a.name, description: a.description ?? '', used_by: a.used_by ?? [] }) }
    case 'propose_eval':
      return { question: `Add the eval ${quoted(a.name)}?`, about: a.description || 'It gets its own e/ branch.', yes: 'Yes, add it', done: `Added eval ${a.name}`, run: (s) => post(s, '/evals', { name: a.name, description: a.description ?? '', metric: a.metric, datasets: a.datasets ?? [], evaluates: a.evaluates ?? [] }) }
    case 'propose_fork':
      return { question: `Fork this research as ${quoted(a.name)}?`, about: 'A new research with the same papers and branch state. This one is not changed.', yes: 'Yes, fork it', done: `Forked as ${a.name}`, run: (s) => post(s, '/fork', { name: a.name }) }
    case 'propose_merge':
      return { question: `Merge ${a.source} into ${a.target ?? 'main'}?`, about: 'The branch’s additions and removals are applied to the target.', yes: 'Yes, merge', done: `Merged ${a.source} into ${a.target ?? 'main'}`, run: (s) => post(s, '/merge', { source: a.source, target: a.target ?? 'main' }) }
    case 'propose_switch':
      return { question: `Switch to ${a.branch}?`, about: 'The workspace shows that branch’s papers and items.', yes: 'Yes, switch', done: `Switched to ${a.branch}`, run: (s) => post(s, '/checkout', { branch: a.branch }) }
    case 'propose_edit': {
      const id = String(a.id)
      const changes = [a.name && `${isBranch(id) ? 'title' : 'name'}: ${quoted(a.name)}`, a.description && `description: ${quoted(a.description)}`].filter(Boolean).join(', ')
      return { question: `Edit ${thing(id)}?`, about: changes, yes: 'Yes, save it', done: `Edited ${thing(id)}`, run: (s) => isBranch(id) ? patch(s, `/branches/${enc(id.slice(7))}`, { title: a.name }) : patch(s, `/items/${enc(id)}`, { name: a.name, description: a.description }) }
    }
    case 'propose_delete': {
      const id = String(a.id)
      return { question: `Remove ${thing(id)}?`, about: 'It is hidden, not erased, and can be restored.', yes: 'Yes, remove it', done: `Removed ${thing(id)}`, run: (s) => isBranch(id) ? patch(s, `/branches/${enc(id.slice(7))}`, { archived: true }) : api.del(`/api/r/${s}/nodes/${enc(id)}`) }
    }
    case 'propose_restore': {
      const id = String(a.id)
      return { question: `Restore ${thing(id)}?`, about: 'It comes back as it was.', yes: 'Yes, restore it', done: `Restored ${thing(id)}`, run: (s) => isBranch(id) ? patch(s, `/branches/${enc(id.slice(7))}`, { archived: false }) : post(s, `/nodes/${enc(id)}/restore`, {}) }
    }
    default:
      return null
  }
}
