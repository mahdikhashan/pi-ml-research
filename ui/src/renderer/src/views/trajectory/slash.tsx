// "/" at the start of the chat input: the procedures to start. Picking one sets the chat mode it runs in and keeps
// the command, highlighted, at the start of the message; the researcher adds the rest and sends it.
import { Text, UnstyledButton } from '@mantine/core'
import { useEffect, useState } from 'react'

export interface Command { name: string; hint: string; mode: 'review' | 'research' }

export const COMMANDS: Command[] = [
  { name: 'literature-review', hint: 'agree the papers, then write the related work', mode: 'research' },
  { name: 'gap-to-opportunity', hint: 'check that empty gap cells are really empty', mode: 'research' },
  { name: 'disagreement-check', hint: 'read both sides of contested points', mode: 'research' },
  { name: 'method-comparison', hint: 'reported results, each with a quote and page', mode: 'research' },
  { name: 'paper-review', hint: 'plan the checks, then verify each with a quote', mode: 'review' },
  { name: 'novelty-check', hint: 'closest prior work for each claimed contribution', mode: 'review' },
  { name: 'baseline-audit', hint: 'baselines and datasets similar papers use', mode: 'review' },
  { name: 'citation-accuracy', hint: 'do the cited works say what the paper says they do', mode: 'review' }
]

/** The command a message starts with, if it starts with one. */
export function commandOf(text: string): Command | undefined {
  const name = /^\/([\w-]+)(?=\s|$)/.exec(text)?.[1]
  return COMMANDS.find((c) => c.name === name)
}

/** A message with its command marked, for the thread. */
export function WithCommand({ text }: { text: string }) {
  const c = commandOf(text)
  if (!c) return <>{text}</>
  return <><span className="slash-command">/{c.name}</span>{text.slice(c.name.length + 1)}</>
}

export function useSlash(draft: string, pick: (c: Command) => void) {
  const [active, setActive] = useState(0)
  const [closed, setClosed] = useState('') // the draft Escape was pressed on
  const [scrolled, setScrolled] = useState(false)
  const typed = /^\/([\w-]*)$/.exec(draft)?.[1]?.toLowerCase()
  const found = typed === undefined || closed === draft ? [] : COMMANDS.filter((c) => c.name.includes(typed))
  const at = Math.max(0, Math.min(active, found.length - 1))
  const command = commandOf(draft)
  useEffect(() => { if (!draft) setScrolled(false) }, [draft])

  /** True when the key was the menu's. */
  const onKey = (e: React.KeyboardEvent) => {
    if (!found.length) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setActive((at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length)
    else if (e.key === 'Enter' && !e.shiftKey || e.key === 'Tab' && !e.shiftKey) pick(found[at])
    else if (e.key === 'Escape') setClosed(draft)
    else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }

  const menu = found.length > 0 && (
    <div role="listbox" aria-label="Procedures" style={{ padding: 4, borderBottom: '1px solid var(--pmr-border)', maxHeight: 220, overflowY: 'auto' }}>
      {found.map((c, i) => (
        <UnstyledButton key={c.name} role="option" aria-selected={i === at} w="100%" px={8} py={5}
          ref={i === at ? (el: HTMLButtonElement | null) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
          style={{ display: 'flex', gap: 8, alignItems: 'baseline', borderRadius: 6, background: i === at ? 'var(--mantine-color-default-hover)' : undefined }}
          onMouseMove={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(c)}>
          <Text size="sm" fw={600}>/{c.name}</Text>
          <Text size="xs" c="dimmed" truncate>{c.hint}</Text>
          <Text size="xs" c="dimmed" ml="auto">{c.mode === 'review' ? 'Review' : 'Research'}</Text>
        </UnstyledButton>
      ))}
    </div>
  )

  // Drawn over the same characters of the input; hidden once the input scrolls, where it would not line up.
  const mark = command && !scrolled && <span className="slash-mark" aria-hidden>/{command.name}</span>
  const onScroll = (e: React.UIEvent<HTMLTextAreaElement>) => setScrolled(e.currentTarget.scrollTop > 0)

  return { menu, mark, onKey, onScroll }
}
