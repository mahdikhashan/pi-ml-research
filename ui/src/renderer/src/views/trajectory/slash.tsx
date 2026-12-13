// "/" at the start of the chat input: the procedures to start. Picking one sets the chat mode it runs in and
// writes the start of the request; the researcher finishes and sends it.
import { Text, UnstyledButton } from '@mantine/core'
import { useState } from 'react'

export interface Command { name: string; label: string; hint: string; mode: 'review' | 'research'; text: string }

export const COMMANDS: Command[] = [
  { name: 'paper-review', label: 'Paper review', hint: 'plan the checks, then verify each with a quote', mode: 'review', text: 'Review this paper: ' },
  { name: 'literature-review', label: 'Literature review', hint: 'agree the papers, then write the related work', mode: 'research', text: 'Write a literature review on: ' }
]

export function useSlash(draft: string, pick: (c: Command) => void) {
  const [active, setActive] = useState(0)
  const [closed, setClosed] = useState('') // the draft Escape was pressed on
  const typed = /^\/([\w-]*)$/.exec(draft)?.[1]?.toLowerCase()
  const found = typed === undefined || closed === draft ? [] : COMMANDS.filter((c) => c.name.includes(typed))
  const at = Math.min(active, found.length - 1)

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
    <div role="listbox" aria-label="Procedures" style={{ padding: 4, borderBottom: '1px solid var(--pmr-border)' }}>
      {found.map((c, i) => (
        <UnstyledButton key={c.name} role="option" aria-selected={i === at} w="100%" px={8} py={5}
          style={{ display: 'flex', gap: 8, alignItems: 'baseline', borderRadius: 6, background: i === at ? 'var(--mantine-color-default-hover)' : undefined }}
          onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(c)}>
          <Text size="sm" fw={600}>/{c.name}</Text>
          <Text size="xs" c="dimmed" truncate>{c.hint}</Text>
        </UnstyledButton>
      ))}
    </div>
  )

  return { menu, onKey }
}
