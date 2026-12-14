// The chat input's "/" commands (procedures and actions), "@" paper mentions and "#" parts of a paper (a figure,
// table, formula or algorithm the magic button read). Any can be typed anywhere in a message, so commands chain. All
// are completed from a menu and highlighted in the input and in the sent message.
import { Text, UnstyledButton } from '@mantine/core'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PaperPart } from '../../lib/pdfAi'

export interface Command { name: string; hint: string; mode?: 'review' | 'research' }

export const COMMANDS: Command[] = [
  { name: 'reproduce', hint: 'code and a run command for a paper’s results' },
  { name: 'literature-review', hint: 'agree the papers, then write the related work', mode: 'research' },
  { name: 'gap-to-opportunity', hint: 'check that empty gap cells are really empty', mode: 'research' },
  { name: 'disagreement-check', hint: 'read both sides of contested points', mode: 'research' },
  { name: 'method-comparison', hint: 'reported results, each with a quote and page', mode: 'research' },
  { name: 'review', hint: 'plan the checks, then verify each with a quote', mode: 'review' },
  { name: 'novelty-check', hint: 'closest prior work for each claimed contribution', mode: 'review' },
  { name: 'baseline-audit', hint: 'baselines and datasets similar papers use', mode: 'review' },
  { name: 'citation-accuracy', hint: 'do the cited works say what the paper says they do', mode: 'review' },
  { name: 'analyse', hint: 'recompute questions, answers, maps and opportunities' },
  { name: 'gap-analyse', hint: 'show the gap matrix and check the gaps that matter' },
  { name: 'implement', hint: 'write a formula or method as Python + NumPy in a new branch' },
  { name: 'github-sync', hint: 'preview, then push this research to a private GitHub repo' }
]

interface Titled { title: string }

/** A short name for each paper, to mention it by: the part of its title before a colon, else its first words. */
export function handlesOf(papers: Record<string, Titled>): Map<string, { id: string; title: string }> {
  const out = new Map<string, { id: string; title: string }>()
  for (const [id, p] of Object.entries(papers)) {
    const head = p.title.split(':')[0]
    const words = (head.length <= 24 && head !== p.title ? head : p.title).split(/[^A-Za-z0-9]+/).filter((w) => w && !/^(a|an|the|on|of|for|to|in|and|with|how|do|does)$/i.test(w))
    const base = words.slice(0, head.length <= 24 && head !== p.title ? 4 : 2).join('-') || 'paper'
    let handle = base
    for (let n = 2; out.has(handle); n++) handle = `${base}-${n}`
    out.set(handle, { id, title: p.title })
  }
  return out
}

const TOKEN = /(^|\s)([/@#])([\w-]+)/g
const PART = /^(formula|eq|equation|figure|fig|table|algorithm)(-p\d+-\d+|\d+(-\d+)*(-p\d+)?)$/i // e.g. #formula1, #figure-p3-2

/** The commands of a message, in order. */
export function commandsIn(text: string): Command[] {
  return [...text.matchAll(TOKEN)].flatMap((m) => (m[2] === '/' ? COMMANDS.filter((c) => c.name === m[3]) : []))
}

/** The papers a message mentions, for the chat's context. */
export function mentionsIn(text: string, papers: Record<string, Titled>) {
  const handles = handlesOf(papers)
  return [...new Set([...text.matchAll(TOKEN)].filter((m) => m[2] === '@').map((m) => m[3]))]
    .flatMap((h) => (handles.has(h) ? [{ handle: `@${h}`, ...handles.get(h)! }] : []))
}

/** The text with its commands and mentions wrapped in `className`. */
function marked(text: string, handles: Map<string, unknown>, className: string): ReactNode[] {
  const out: ReactNode[] = []
  let done = 0
  for (const m of text.matchAll(TOKEN)) {
    const known = m[2] === '/' ? COMMANDS.some((c) => c.name === m[3]) : m[2] === '#' ? PART.test(m[3]) : handles.has(m[3]) || PART.test(m[3])
    if (!known) continue
    const start = m.index + m[1].length, end = m.index + m[0].length
    out.push(text.slice(done, start), <span key={start} className={className}>{text.slice(start, end)}</span>)
    done = end
  }
  out.push(text.slice(done))
  return out
}

/** A sent message, with its commands and mentions marked. */
export function Marked({ text, papers }: { text: string; papers: Record<string, Titled> }) {
  return <>{marked(text, handlesOf(papers), 'slash-command')}</>
}

interface Option { key: string; insert: string; label: string; hint: string; side: string; pick?: Command }

export function useSlash(draft: string, papers: Record<string, Titled>, change: (draft: string, picked?: Command) => void, parts: PaperPart[] = []) {
  const [active, setActive] = useState(0)
  const [closed, setClosed] = useState('') // the draft Escape was pressed on
  const [caret, setCaret] = useState(0)
  const [scroll, setScroll] = useState(0)
  const input = useRef<HTMLTextAreaElement | null>(null)
  useEffect(() => { if (!draft) setScroll(0) }, [draft])

  const handles = handlesOf(papers)
  const typing = /(^|\s)([/@#])([\w-]*)$/.exec(draft.slice(0, caret))
  const typed = typing?.[3].toLowerCase() ?? ''
  const options: Option[] = !typing || closed === draft ? [] : typing[2] === '/'
    ? COMMANDS.filter((c) => c.name.includes(typed)).sort((a, b) => Number(b.name.startsWith(typed) && !!typed) - Number(a.name.startsWith(typed) && !!typed)).map((c) => ({ key: c.name, insert: `/${c.name}`, label: `/${c.name}`, hint: c.hint, side: c.mode === 'review' ? 'Review' : c.mode ? 'Research' : 'Action', pick: c }))
    : typing[2] === '#'
    ? parts.filter((x) => x.name.includes(typed) || x.caption.toLowerCase().includes(typed))
        // a match on the name before one on the caption, and parts with a printed number first: a reader knows those
        .sort((a, b) => Number(b.name.includes(typed)) - Number(a.name.includes(typed)) || Number(a.name.includes('-p')) - Number(b.name.includes('-p'))).slice(0, 30)
        .map((x) => ({ key: x.name, insert: `#${x.name}`, label: `#${x.name}`, hint: x.caption || x.text, side: `p. ${x.page}` }))
    : [...handles].filter(([h, p]) => h.toLowerCase().includes(typed) || p.title.toLowerCase().includes(typed)).slice(0, 30)
        .map(([h, p]) => ({ key: p.id, insert: `@${h}`, label: `@${h}`, hint: p.title, side: '' }))
  const at = Math.max(0, Math.min(active, options.length - 1))

  const choose = (o: Option) => {
    const head = draft.slice(0, caret - typing![3].length - 1)
    const rest = draft.slice(caret).replace(/^ /, '')
    const next = `${head}${o.insert} ${rest}`
    const pos = head.length + o.insert.length + 1
    change(next, o.pick)
    setCaret(pos)
    setActive(0)
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(pos, pos) })
  }

  /** True when the key was the menu's. */
  const onKey = (e: React.KeyboardEvent) => {
    if (!options.length) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setActive((at + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
    else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) choose(options[at])
    else if (e.key === 'Escape') setClosed(draft)
    else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  /** Where the caret is, which decides what is being typed. */
  const onSelect = (e: React.SyntheticEvent<HTMLTextAreaElement>) => { input.current = e.currentTarget; setCaret(e.currentTarget.selectionStart) }
  const onScroll = (e: React.UIEvent<HTMLTextAreaElement>) => setScroll(e.currentTarget.scrollTop)

  const menu = options.length > 0 && (
    <div role="listbox" aria-label="Commands, papers and their parts" style={{ padding: 4, borderBottom: '1px solid var(--pmr-border)', maxHeight: 220, overflowY: 'auto' }}>
      {options.map((o, i) => (
        <UnstyledButton key={o.key} role="option" aria-selected={i === at} w="100%" px={8} py={5}
          ref={i === at ? (el: HTMLButtonElement | null) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
          style={{ display: 'flex', gap: 8, alignItems: 'baseline', borderRadius: 6, background: i === at ? 'var(--mantine-color-default-hover)' : undefined }}
          onMouseMove={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o)}>
          <Text size="sm" fw={600} style={{ flexShrink: 0 }}>{o.label}</Text>
          <Text size="xs" c="dimmed" truncate>{o.hint}</Text>
          <Text size="xs" c="dimmed" ml="auto">{o.side}</Text>
        </UnstyledButton>
      ))}
    </div>
  )

  // A copy of the input's text drawn over it: invisible but for the marked words, which cover their own characters.
  const mark = (
    <div className="slash-mirror" aria-hidden><div style={{ transform: `translateY(${-scroll}px)` }}>{marked(draft, handles, 'slash-mark')}</div></div>
  )

  return { menu, mark, onKey, onSelect, onScroll }
}
