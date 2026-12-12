// The research's citation list: what you intend to cite, copied out as BibTeX, APA or Markdown.
import { copyText } from '../lib/popout'
import { ActionIcon, Anchor, Button, Group, ScrollArea, SegmentedControl, Stack, Text, TextInput, Tooltip } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useEffect, useState } from 'react'
import { Icon } from '../components/Icon'
import { api, enc } from '../lib/api'
import { useStore } from '../lib/store'

export interface Citation { key: string; title: string; authors?: string[]; year?: number; venue?: string; arxiv?: string; doi?: string; url?: string; paper_id?: string }
const FORMATS = [{ value: 'bibtex', label: 'BibTeX' }, { value: 'apa', label: 'APA' }, { value: 'markdown', label: 'Markdown' }]
const fail = (title: string) => (e: unknown) => notifications.show({ color: 'red', title, message: String((e as Error)?.message ?? e).slice(0, 300) })

export function CitationsPage() {
  const slug = useStore((s) => s.slug)
  const rev = useStore((s) => s.citationsRev)
  const [rows, setRows] = useState<Citation[]>([])
  const [fmt, setFmt] = useState('bibtex')
  const [title, setTitle] = useState('')
  const [copied, setCopied] = useState('')
  useEffect(() => {
    if (!slug) return
    api.get<{ citations: Citation[] }>(`/api/r/${slug}/citations`).then((r) => setRows(r.citations), fail('Could not load citations'))
  }, [slug, rev])
  const reload = () => useStore.setState((s) => ({ citationsRev: s.citationsRev + 1 }))
  const copy = async (keys?: string) => {
    try {
      const r = await api.get<{ text: string }>(`/api/r/${slug}/citations/export?format=${fmt}${keys ? `&keys=${enc(keys)}` : ''}`)
      await copyText(r.text)
      setCopied(keys ?? '*')
      setTimeout(() => setCopied(''), 1500)
    } catch (e) { fail('Could not build the citations')(e) }
  }
  const add = () => api.post(`/api/r/${slug}/citations`, { title: title.trim() }).then(() => { setTitle(''); reload() }, fail('Could not add the citation'))
  const remove = (key: string) => api.del(`/api/r/${slug}/citations/${enc(key)}`).then(reload, fail('Could not remove the citation'))
  return (
    <ScrollArea style={{ flex: 1 }}>
      <Stack gap="sm" p="md">
        <Group gap="xs" wrap="nowrap">
          <SegmentedControl size="xs" value={fmt} onChange={setFmt} data={FORMATS} />
          <div style={{ flex: 1 }} />
          <Button size="xs" variant="default" disabled={!rows.length} onClick={() => void copy()} leftSection={<Icon name={copied === '*' ? 'check' : 'copy'} size={14} />}>Copy all</Button>
        </Group>
        <Group gap="xs" wrap="nowrap">
          <TextInput size="xs" style={{ flex: 1 }} placeholder="Add by title (or use “Cite” on a paper)" value={title} onChange={(e) => setTitle(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter' && title.trim()) void add() }} />
          <Button size="xs" variant="light" disabled={!title.trim()} onClick={() => void add()}>Add</Button>
        </Group>
        {!rows.length && <Text size="sm" c="dimmed">No citations yet. Use “Cite” on a paper, or ask the chat to add, remove or build them.</Text>}
        {rows.map((c) => (
          <Group key={c.key} gap="xs" wrap="nowrap" align="flex-start">
            <div style={{ flex: 1, minWidth: 0 }}>
              <Text size="sm">{c.title}</Text>
              <Text size="xs" c="dimmed">{[c.authors?.slice(0, 3).join(', ') + (c.authors && c.authors.length > 3 ? ' et al.' : ''), c.venue, c.year].filter(Boolean).join(' · ')}</Text>
              <Text size="xs" c="dimmed" ff="monospace">{c.key}{c.arxiv && <> · <Anchor size="xs" href={`https://arxiv.org/abs/${c.arxiv}`} target="_blank">arXiv {c.arxiv}</Anchor></>}</Text>
            </div>
            <Tooltip label={`Copy as ${FORMATS.find((f) => f.value === fmt)!.label}`}><ActionIcon size="sm" variant="subtle" color="gray" onClick={() => void copy(c.key)} aria-label="Copy citation"><Icon name={copied === c.key ? 'check' : 'copy'} size={14} /></ActionIcon></Tooltip>
            <Tooltip label="Remove"><ActionIcon size="sm" variant="subtle" color="gray" onClick={() => void remove(c.key)} aria-label="Remove citation"><Icon name="close" size={14} /></ActionIcon></Tooltip>
          </Group>
        ))}
      </Stack>
    </ScrollArea>
  )
}

/** Add one paper to the research's citations (paper drawer and paper chips). */
export async function cite(data: { paper_id?: string; title?: string; year?: number }) {
  const slug = useStore.getState().slug
  if (!slug) return
  try {
    const r = await api.post<{ citation: Citation; added: boolean }>(`/api/r/${slug}/citations`, data)
    notifications.show({ title: r.added ? 'Added to citations' : 'Already in citations', message: `${r.citation.key}: ${r.citation.title}` })
    useStore.setState((s) => ({ citationsRev: s.citationsRev + 1 }))
  } catch (e) { fail('Could not add the citation')(e) }
}
