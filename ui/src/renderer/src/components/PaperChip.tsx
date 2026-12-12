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

/** Every mention has a PDF button beside it: the viewer for a paper of this research, else the PDF (or a search for it) on arXiv. */
function PdfButton({ paper }: { paper: Mentionable }) {
  const arxiv = paper.id.startsWith('arxiv:') ? paper.id.slice(6) : null
  const label = paper.inResearch ? 'Open the PDF' : arxiv ? 'Open the PDF on arXiv' : 'Find the PDF on arXiv'
  return (
    <Tooltip label={label} openDelay={300}>
      {paper.inResearch ? (
        <button type="button" className="chat-inline-pdf" aria-label={label} onClick={() => useStore.getState().openPdf(paper.inResearch!)}><Icon name="corpus" size={11} />PDF</button>
      ) : (
        <a className="chat-inline-pdf" aria-label={label} target="_blank" rel="noreferrer"
          href={arxiv ? `https://arxiv.org/pdf/${arxiv}` : `https://arxiv.org/search/?searchtype=title&query=${encodeURIComponent(paper.title || paper.id)}`}>
          <Icon name={arxiv ? 'corpus' : 'search'} size={11} />PDF
        </a>
      )}
    </Tooltip>
  )
}

/** What can be done with a paper that was mentioned or cited. `openable` adds opening it when it is in the research. */
export function PaperMenuItems({ paper, onRelated, openable }: { paper: Mentionable; onRelated: (text: string) => void; openable?: boolean }) {
  const slug = useStore((s) => s.slug)
  const busy = useStore((s) => s.chat.busy)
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
    <>
      {openable && paper.inResearch && <Menu.Item leftSection={<Icon name="papers" size={14} />} onClick={() => useStore.getState().set({ focused: paper.inResearch! })}>Open in this research</Menu.Item>}
        {!(openable && paper.inResearch) && <Menu.Item leftSection={<Icon name="add" size={14} />} disabled={!slug || !input} onClick={() => void add()}>Add to research</Menu.Item>}
        <Menu.Item leftSection={<Icon name="cite" size={14} />} disabled={!slug} onClick={() => void cite(arxiv ? { paper_id: paper.id, title: paper.title || undefined, year: paper.year } : paper.id.startsWith('ref:') ? { title: paper.title, year: paper.year } : { paper_id: paper.id, title: paper.title || undefined, year: paper.year })}>Cite</Menu.Item>
        <Menu.Item leftSection={<Icon name="search" size={14} />} disabled={busy} onClick={() => onRelated(`Find papers related to “${name}”${arxiv ? ` (${paper.id})` : ''}.`)}>Find related papers</Menu.Item>
        {arxiv && <Menu.Item leftSection={<Icon name="external" size={14} />} component="a" href={`https://arxiv.org/abs/${arxiv}`} target="_blank">Open on arXiv</Menu.Item>}
    </>
  )
}

export function PaperChip({ paper, children, onRelated }: { paper: Mentionable; children: ReactNode; onRelated: (text: string) => void }) {
  if (paper.inResearch) {
    return (
      <><Tooltip label={`In this research — open ${paper.title || paper.inResearch}`} openDelay={300} multiline maw={360}>
        <button type="button" className="chat-inline-action" onClick={() => useStore.getState().set({ focused: paper.inResearch! })}>
          <Icon name="papers" size={11} />{children}
        </button>
      </Tooltip><PdfButton paper={paper} /></>
    )
  }
  const name = paper.title || paper.id
  return (
    <><Menu position="bottom-start" shadow="md" width={320}>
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
        <PaperMenuItems paper={paper} onRelated={onRelated} />
      </Menu.Dropdown>
    </Menu><PdfButton paper={paper} /></>
  )
}
