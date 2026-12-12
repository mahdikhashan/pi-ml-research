// One mentioned paper, inline in a chat reply. In the research: opens it. Not in the research: a menu to add
// it, look for related work, or open it on arXiv.
import { Menu, Text, Tooltip } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import type { ReactNode } from 'react'
import { api } from '../lib/api'
import type { Mentionable } from '../lib/paperMentions'
import { useStore } from '../lib/store'
import { cite } from '../views/CitationsPage'
import { Icon } from './Icon'

export function PaperChip({ paper, children, onRelated }: { paper: Mentionable; children: ReactNode; onRelated: (text: string) => void }) {
  const slug = useStore((s) => s.slug)
  const busy = useStore((s) => s.chat.busy)
  if (paper.inResearch) {
    return (
      <Tooltip label={`In this research — open ${paper.title || paper.inResearch}`} openDelay={300} multiline maw={360}>
        <button type="button" className="chat-inline-action" onClick={() => useStore.getState().set({ focused: paper.inResearch! })}>
          <Icon name="papers" size={11} />{children}
        </button>
      </Tooltip>
    )
  }
  const arxiv = paper.id.startsWith('arxiv:') ? paper.id.slice(6) : null
  // ingest takes an arXiv id or a title; corpus and server ids mean nothing to it
  const input = arxiv ?? paper.title
  const name = paper.title || paper.id
  const add = async () => {
    try {
      await api.post(`/api/r/${slug}/papers`, { inputs: [input] })
      notifications.show({ title: 'Adding to the research', message: name })
    } catch (e) {
      notifications.show({ color: 'red', title: 'Could not add the paper', message: String((e as Error)?.message ?? e).slice(0, 300) })
    }
  }
  return (
    <Menu position="bottom-start" shadow="md" width={320}>
      <Menu.Target>
        <button type="button" className="chat-inline-action outside" aria-label={`Paper not in this research: ${name}`}>
          <Icon name="add" size={11} />{children}
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>
          <Text size="xs" fw={600} c="var(--mantine-color-text)" lineClamp={3}>{name}</Text>
          <Text size="xs" c="dimmed">Not in this research{paper.year ? ` · ${paper.year}` : ''}</Text>
        </Menu.Label>
        <Menu.Item leftSection={<Icon name="add" size={14} />} disabled={!slug || !input} onClick={() => void add()}>Add to research</Menu.Item>
        <Menu.Item leftSection={<Icon name="cite" size={14} />} disabled={!slug} onClick={() => void cite(arxiv || !paper.title ? { paper_id: paper.id } : { paper_id: paper.id, title: paper.title, year: paper.year })}>Cite</Menu.Item>
        <Menu.Item leftSection={<Icon name="search" size={14} />} disabled={busy} onClick={() => onRelated(`Find papers related to “${name}”${arxiv ? ` (${paper.id})` : ''}.`)}>Find related papers</Menu.Item>
        {arxiv && <Menu.Item leftSection={<Icon name="external" size={14} />} component="a" href={`https://arxiv.org/abs/${arxiv}`} target="_blank">Open on arXiv</Menu.Item>}
      </Menu.Dropdown>
    </Menu>
  )
}
