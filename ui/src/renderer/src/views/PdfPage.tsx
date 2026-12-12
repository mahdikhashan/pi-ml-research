// The PDF viewer: the paper's pages (rendered by the backend) with highlighted passages drawn over them. The
// chat agent highlights with highlight_text, which opens this page at the passage.
import { ActionIcon, Group, Loader, ScrollArea, Stack, Text, Tooltip, UnstyledButton } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { AuthorModal, MagicButton, PageLayer, PaperTags, usePdfAi } from '../components/PdfAi'
import { api, apiBase, enc } from '../lib/api'
import { useStore } from '../lib/store'

interface Highlight { id: string; paper_id: string; page: number; quote: string; rects: number[][]; note?: string | null; author: string }
interface Doc { pages: { width: number; height: number }[]; highlights: Highlight[] }

export function PdfPage() {
  const slug = useStore((s) => s.slug)
  const target = useStore((s) => s.pdf)
  const rev = useStore((s) => s.highlightsRev)
  const title = useStore((s) => (s.pdf ? s.papers[s.pdf.paper]?.title : undefined))
  const [doc, setDoc] = useState<Doc | null>(null)
  const [error, setError] = useState('')
  const pageRefs = useRef<(HTMLDivElement | null)[]>([])
  const paper = target?.paper
  const ai = usePdfAi(slug, paper)
  const [author, setAuthor] = useState<string | null>(null)
  useEffect(() => { setDoc(null); setError('') }, [slug, paper])
  useEffect(() => {
    if (!slug || !paper) return
    api.get<Doc>(`/api/r/${slug}/pdf?paper=${enc(paper)}`).then(setDoc, (e) => setError(String((e as Error).message ?? e)))
  }, [slug, paper, rev])
  // jump to the passage (or page) asked for, once the pages are laid out
  useEffect(() => {
    if (!doc || !target) return
    const h = doc.highlights.find((x) => x.id === target.highlight)
    const n = h?.page ?? target.page
    if (!n) return
    const t = setTimeout(() => {
      const el = (h && document.getElementById(h.id)) || pageRefs.current[n - 1]
      el?.scrollIntoView({ block: h ? 'center' : 'start', behavior: 'smooth' })
    }, 150)
    return () => clearTimeout(t)
  }, [doc, target])

  if (!paper) return <Text size="sm" c="dimmed" p="md">Open a paper and choose “PDF”, or ask the chat to highlight a passage.</Text>
  if (error) return <Text size="sm" c="dimmed" p="md">{error.includes('404') ? 'There is no PDF of this paper in the library.' : error}</Text>
  if (!doc) return <Loader size="sm" m="md" />
  const jump = (h: Highlight) => useStore.setState({ pdf: { paper, page: h.page, highlight: h.id } })
  const remove = (h: Highlight) => api.del(`/api/r/${slug}/highlights/${h.id}`).then(
    () => useStore.setState((s) => ({ highlightsRev: s.highlightsRev + 1 })),
    (e) => notifications.show({ color: 'red', title: 'Could not remove the highlight', message: String((e as Error).message ?? e) })
  )
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
      <Stack gap={4} px="sm" py="xs" style={{ flexShrink: 0, maxHeight: '30%', overflowY: 'auto' }}>
        <Text size="sm" fw={600} lineClamp={1}>{title ?? ai.info?.title ?? paper}</Text>
        {ai.info && <PaperTags info={ai.info} onAuthor={setAuthor} />}
        {doc.highlights.map((h) => (
          <Group key={h.id} gap={4} wrap="nowrap" align="flex-start">
            <UnstyledButton style={{ flex: 1, minWidth: 0 }} onClick={() => jump(h)}>
              <Text size="xs" lineClamp={2}><span className="pdf-mark">“{h.quote}”</span></Text>
              <Text size="xs" c="dimmed">p. {h.page}{h.note ? ` · ${h.note}` : ''}</Text>
            </UnstyledButton>
            <Tooltip label="Remove highlight"><ActionIcon size="xs" variant="subtle" color="gray" onClick={() => void remove(h)} aria-label="Remove highlight"><Icon name="close" size={12} /></ActionIcon></Tooltip>
          </Group>
        ))}
      </Stack>
      <ScrollArea style={{ flex: 1 }}>
        <Stack gap={8} p="xs">
          {doc.pages.map((p, i) => (
            <div key={i} ref={(el) => { pageRefs.current[i] = el }} className={`pdf-page${ai.running === i + 1 ? ' reading' : ''}`} style={{ aspectRatio: `${p.width} / ${p.height}` }}>
              <img loading="lazy" alt={`Page ${i + 1}`} src={`${apiBase()}/api/r/${slug}/pdf/page?paper=${enc(paper)}&n=${i + 1}`} />
              {doc.highlights.filter((h) => h.page === i + 1).map((h) => h.rects.map((r, j) => (
                <div key={`${h.id}-${j}`} id={j === 0 ? h.id : undefined} className={`pdf-highlight${target?.highlight === h.id ? ' current' : ''}`} title={h.note ?? h.quote}
                  style={{ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${(r[2] - r[0]) * 100}%`, height: `${(r[3] - r[1]) * 100}%` }} />
              )))}
              {ai.shown && ai.pages[i + 1] && <PageLayer data={ai.pages[i + 1]} paper={paper} onAuthor={setAuthor} />}
            </div>
          ))}
        </Stack>
      </ScrollArea>
      <MagicButton ai={ai} />
      <AuthorModal name={author} onClose={() => setAuthor(null)} onAuthor={setAuthor} />
    </div>
  )
}
