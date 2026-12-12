// Papers mentioned in an assistant reply become inline buttons. What can be mentioned: the research's papers,
// and the papers the reply's tool calls returned (literature corpus, MCP servers, …). A mention is an id
// (arxiv:…, local:…), a title, or a distinctive short name ("LinearRAG").
import type { ChatPart, PaperRow } from './types'

export interface PaperRef { id: string; title: string; year?: number }
export interface Mentionable extends PaperRef {
  /** The id in this research, when the paper is in it (opens in place); otherwise it can be added. */
  inResearch?: string
}

export const PAPER_HREF = '#pmr-paper:'
const ID = /(?:arxiv|local):[\w./-]*\w|\bp\d{5,6}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi

/** Every paper id written in a text, known or not. */
export const idsInText = (text: string): string[] => [...new Set(text.match(ID) ?? [])]
const titleKey = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Papers the reply's tools returned. `papers` is sent by the agent; older turns only kept the (cut) output text. */
export function refsOfParts(parts: ChatPart[]): PaperRef[] {
  const out: PaperRef[] = []
  for (const p of parts) {
    if (p.kind !== 'tool') continue
    if (p.papers?.length) { out.push(...p.papers); continue }
    for (const m of (p.output ?? '').matchAll(/"(?:paper_id|id)"\s*:\s*"((?:arxiv|local):[^"]+|p\d{4,}|[0-9a-f]{8}-[0-9a-f-]{27})"\s*,\s*"title"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      try { out.push({ id: m[1], title: JSON.parse(`"${m[2]}"`) }) } catch { /* a cut escape */ }
    }
  }
  return out
}

export interface MentionIndex {
  byId: Map<string, Mentionable>
  /** lower-cased text → paper id; `exact` entries (short names) must also match case. */
  forms: Map<string, { id: string; exact?: string }>
  pattern: RegExp
}

export function mentionIndex(research: Record<string, PaperRow>, refs: PaperRef[]): MentionIndex {
  const byId = new Map<string, Mentionable>()
  const byTitle = new Map<string, Mentionable>()
  const add = (m: Mentionable) => {
    const known = m.title ? byTitle.get(titleKey(m.title)) : undefined
    if (known) { byId.set(m.id, known); return } // the same paper under another id (corpus vs arXiv)
    byId.set(m.id, m)
    if (m.title) byTitle.set(titleKey(m.title), m)
  }
  for (const r of Object.values(research)) add({ id: r.id, title: r.title, year: r.year, inResearch: r.id })
  for (const r of refs) add({ ...r })

  const forms: MentionIndex['forms'] = new Map()
  const short = new Map<string, Set<Mentionable>>()
  for (const [id, m] of byId) {
    forms.set(id.toLowerCase(), { id })
    if (m.title.length >= 12) forms.set(m.title.toLowerCase(), { id })
    const head = m.title.includes(':') ? m.title.split(':')[0].trim() : ''
    // a coined name ("LinearRAG", "Interact-RAG", "GPT4Tools"), not an ordinary word
    if (/^[A-Za-z0-9+-]{4,30}$/.test(head) && /[a-z].*[A-Z]|[A-Z].*[A-Z]|\d|[A-Za-z]-[A-Z]/.test(head)) {
      if (!short.has(head)) short.set(head, new Set())
      short.get(head)!.add(m)
    }
    // a title written without its subtitle ("Junk DNA Hypothesis"): long enough not to be ordinary words
    if (head.length >= 15 && head.includes(' ') && !forms.has(head.toLowerCase())) forms.set(head.toLowerCase(), { id })
  }
  for (const [name, papers] of short) {
    if (papers.size === 1 && !forms.has(name.toLowerCase())) forms.set(name.toLowerCase(), { id: [...papers][0].id, exact: name })
  }
  const alternatives = [...forms.keys()].sort((a, b) => b.length - a.length).map(escape)
  // any arXiv id is a mention, known or not
  alternatives.push('arxiv[: ]\\s?\\d{4}\\.\\d{4,5}(?:v\\d+)?')
  return { byId, forms, pattern: new RegExp(`(?<![\\w-])(?:${alternatives.join('|')})(?![\\w-])`, 'gi') }
}

/** The paper a matched piece of text refers to; unknown arXiv ids are added to the index on the way. */
function resolve(index: MentionIndex, text: string): { id: string; byId: boolean } | null {
  const low = text.toLowerCase()
  const f = index.forms.get(low)
  if (f) return f.exact && f.exact !== text ? null : { id: f.id, byId: f.id.toLowerCase() === low }
  const arxiv = /(\d{4}\.\d{4,5})/.exec(text)
  if (!arxiv || !low.startsWith('arxiv')) return null
  const id = `arxiv:${arxiv[1]}`
  if (!index.byId.has(id)) index.byId.set(id, { id, title: '' })
  return { id, byId: true }
}

type Node = { type: string; value?: string; url?: string; children?: Node[] }
const link = (id: string, child: Node): Node => ({ type: 'link', url: PAPER_HREF + encodeURIComponent(id), children: [child] })

/** remark plugin: wrap mentions in links the chat renders as buttons. A title or name is marked once per
 *  paragraph or table cell; ids every time. Code blocks and existing links are left alone. */
export function remarkPaperMentions(index: MentionIndex) {
  return () => (tree: Node) => {
    const seen = new Set<string>()
    const take = (text: string) => {
      const hit = resolve(index, text)
      if (!hit) return null
      const paper = index.byId.get(hit.id)!
      if (!hit.byId && seen.has(paper.id)) return null
      seen.add(paper.id)
      return hit.id
    }
    const walk = (node: Node) => {
      if (!node.children || node.type === 'link' || node.type === 'linkReference') return
      if (node.type === 'paragraph' || node.type === 'tableCell' || node.type === 'heading') seen.clear()
      node.children = node.children.flatMap((child): Node[] => {
        if (child.type === 'inlineCode') {
          const m = (child.value ?? '').match(index.pattern)
          const id = m && m[0] === child.value ? take(child.value!) : null
          return id ? [link(id, { type: 'text', value: child.value })] : [child]
        }
        if (child.type !== 'text') { walk(child); return [child] }
        const value = child.value ?? ''
        const out: Node[] = []
        let at = 0
        for (const m of value.matchAll(index.pattern)) {
          const id = take(m[0])
          if (!id) continue
          if (m.index > at) out.push({ type: 'text', value: value.slice(at, m.index) })
          out.push(link(id, { type: 'text', value: m[0] }))
          at = m.index + m[0].length
        }
        if (!out.length) return [child]
        if (at < value.length) out.push({ type: 'text', value: value.slice(at) })
        return out
      })
    }
    walk(tree)
  }
}
