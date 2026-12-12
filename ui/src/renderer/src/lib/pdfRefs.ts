// References in a reply to parts of a paper ("Figure 1", "Eq. 13", a quoted passage) become links that show the
// place in the PDF.
import { notifications } from '@mantine/notifications'
import { api, enc } from './api'
import { useStore } from './store'
import type { ChatMsg } from './types'

export const PDF_HREF = '#pmr-pdf:'
const REF = /(?<![\w-])(figures?|figs?\.|tables?|algorithms?|equations?|eqs?\.|eqn\.|sections?|sec\.|§|pages?|pp?\.)\s*(?:\(\s?(?=[^()\s]+\s?(?:\)|[–-])))?((?:[A-Z]\.?)?\d+(?:\.\d+)*)(?![\w])(?:(?<=\(\d)\)|(?<=\(\d\d)\)|(?<=\(\s\d)\))?(?:\s?[–-]\s?\(?\d+(?:\.\d+)*\)?)?|[“"]([^“”"\n]{15,300})[”"]/gi

const kindOf = (word: string): string => {
  const w = word.toLowerCase()
  return w.startsWith('fig') ? 'figure' : w.startsWith('tab') ? 'table' : w.startsWith('alg') ? 'algorithm' : w.startsWith('eq') ? 'equation'
    : w.startsWith('p') ? 'page' : 'section'
}

type Node = { type: string; value?: string; url?: string; children?: Node[] }

export function remarkPdfRefs() {
  const walk = (node: Node) => {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return
    node.children = node.children.flatMap((child): Node[] => {
      if (child.type !== 'text') { walk(child); return [child] }
      const value = child.value ?? ''
      const out: Node[] = []
      let at = 0
      for (const m of value.matchAll(REF)) {
        const quote = m[3]
        if (quote && quote.trim().split(/\s+/).length < 4) continue
        const [kind, ref] = quote ? ['quote', quote.replace(/[.,;:]$/, '')] : [kindOf(m[1]), m[2]]
        if (m.index > at) out.push({ type: 'text', value: value.slice(at, m.index) })
        out.push({ type: 'link', url: `${PDF_HREF}${kind}:${encodeURIComponent(ref)}`, children: [{ type: 'text', value: m[0] }] })
        at = m.index + m[0].length
      }
      if (!out.length) return [child]
      if (at < value.length) out.push({ type: 'text', value: value.slice(at) })
      return out
    })
  }
  return (tree: Node) => walk(tree)
}

const PAPER = /^(arxiv|local):/

/** The paper a reply is about: the one its tools read, else the one open when it was asked, going back in the chat. */
export function paperOfReply(m: ChatMsg, thread: ChatMsg[]): string | undefined {
  const at = thread.indexOf(m)
  for (let i = at < 0 ? thread.length - 1 : at; i >= 0; i--) {
    const x = thread[i]
    const parts: any[] = x.parts?.length ? x.parts : x.tools ?? []
    const read = parts.map((p) => p.input?.paper_id).filter((id): id is string => typeof id === 'string' && PAPER.test(id))
    if (read.length) return read[read.length - 1]
    const asked = x.context?.active_pdf?.id
    if (asked) return asked
  }
  return undefined
}

/** Open the paper at the referenced place and make it blink. */
export async function showInPdf(paper: string, kind: string, ref: string) {
  const slug = useStore.getState().slug
  try {
    const hit = await api.get<{ page: number; rects: number[][] }>(`/api/r/${slug}/pdf/locate?paper=${enc(paper)}&kind=${kind}&ref=${enc(ref)}`)
    useStore.getState().openPdf(paper)
    useStore.setState({ pdfFlash: { paper, page: hit.page, rects: hit.rects, n: Date.now() } })
  } catch (e) {
    const why = String((e as Error).message ?? e)
    const title = useStore.getState().pdfContexts[paper]?.title ?? useStore.getState().papers[paper]?.title ?? paper
    // a missing route (an app started before this feature) is not a missing figure
    const message = why.includes('"Not Found"') ? 'Restart the app to use links into the PDF.'
      : kind === 'quote' ? `That passage is not in “${title}” word for word.` : `Couldn’t find ${kind} ${ref} in “${title}”.`
    notifications.show({ message })
  }
}
