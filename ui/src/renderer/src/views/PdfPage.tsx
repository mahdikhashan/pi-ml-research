// The PDF viewer: the paper's pages (rendered by the backend) with highlighted passages drawn over them. The
// chat agent highlights with highlight_text, which opens the Files page at the passage. The Files page shows these
// views next to code; the paper drawer's window uses PdfPage.
import { ActionIcon, Group, Loader, Stack, Text, Tooltip, UnstyledButton } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { AuthorModal, MagicButton, PageLayer, PaperTags, usePdfAi } from '../components/PdfAi'
import { api, apiBase, enc } from '../lib/api'
import type { PdfContext } from '../lib/pdfContext'
import { byId } from '../lib/popout'
import { useStore } from '../lib/store'

interface Highlight { id: string; paper_id: string; page: number; quote: string; rects: number[][]; note?: string | null; author: string }
interface Doc { pages: { width: number; height: number }[]; highlights: Highlight[] }

/** What the chat is told about each open paper (GET …/pdf/context); also the tab titles. */
function usePdfContexts() {
  const slug = useStore((s) => s.slug)
  const open = useStore((s) => s.pdfs)
  useEffect(() => {
    if (!slug) return
    for (const paper of open) {
      if (useStore.getState().pdfContexts[paper]) continue
      api.get<PdfContext>(`/api/r/${slug}/pdf/context?paper=${enc(paper)}`).then(
        (c) => useStore.setState((s) => (s.slug === slug ? { pdfContexts: { ...s.pdfContexts, [paper]: c } } : {})),
        () => undefined // no PDF: the viewer says so
      )
    }
  }, [slug, open])
}

/** The open PDFs, all kept loaded (the one on show, and the others hidden) so switching keeps the place and what
 * was found. `visible` false hides them all, e.g. while a code file is shown in the Files page. */
export function PdfViews({ visible = true, inModal = false }: { visible?: boolean; inModal?: boolean }) {
  const slug = useStore((s) => s.slug)
  const open = useStore((s) => s.pdfs)
  const active = useStore((s) => s.pdf?.paper)
  usePdfContexts()
  return <>{open.map((p) => <PdfView key={`${slug}:${p}`} paper={p} shown={visible && p === active} inModal={inModal} />)}</>
}

/** The tab title of an open paper. */
export function usePdfTitle(paper: string): string {
  return useStore((s) => s.pdfContexts[paper]?.title ?? s.papers[paper]?.title ?? paper)
}

/** The PDF viewer of the paper drawer's window: a tab each, then the pages. */
export function PdfPage({ inModal = false }: { inModal?: boolean }) {
  const open = useStore((s) => s.pdfs)
  const active = useStore((s) => s.pdf?.paper)
  usePdfContexts()
  if (!open.length || !active) return <Text size="sm" c="dimmed" p="md">Open a paper and choose “PDF”, or ask the chat to highlight a passage.</Text>
  return (
    <div className="pdf-tabs-page">
      <div className="pdf-tabs" role="tablist" aria-label="Open PDFs">
        {open.map((p) => <PdfTab key={p} paper={p} on={p === active} />)}
      </div>
      <PdfViews inModal={inModal} />
    </div>
  )
}

/** A PDF's tab: choosing it shows the paper; the cross closes it. */
export function PdfTab({ paper, on }: { paper: string; on: boolean }) {
  const title = usePdfTitle(paper)
  return (
    <div className={`pdf-tab${on ? ' on' : ''}`}>
      <button type="button" role="tab" aria-selected={on} className="pdf-tab-name" title={title}
        onClick={() => useStore.setState({ pdf: { paper }, viewing: 'pdf', pdfPick: null, focused: null, selection: [] })}>{title}</button>
      <button type="button" className="pdf-tab-close" aria-label={`Close ${title}`} onClick={() => useStore.getState().closePdf(paper)}><Icon name="close" size={11} /></button>
    </div>
  )
}

function PdfView({ paper, shown, inModal }: { paper: string; shown: boolean; inModal: boolean }) {
  const slug = useStore((s) => s.slug)
  const target = useStore((s) => (s.pdf?.paper === paper ? s.pdf : null))
  const rev = useStore((s) => s.highlightsRev)
  const title = useStore((s) => s.papers[paper]?.title ?? s.pdfContexts[paper]?.title)
  const [doc, setDoc] = useState<Doc | null>(null)
  const [error, setError] = useState('')
  const pageRefs = useRef<(HTMLDivElement | null)[]>([])
  const ai = usePdfAi(slug, paper)
  // the agent asked for this paper to be read
  const ask = useStore((s) => (s.magicAsk && s.magicAsk.paper === paper && s.magicAsk.modal === inModal ? s.magicAsk : null))
  useEffect(() => {
    if (!ask) return
    useStore.setState({ magicAsk: null })
    if (!ai.busy && !ai.done) void ai.start()
  }, [ask?.n])
  const [author, setAuthor] = useState<string | null>(null)
  const flash = useStore((s) => (s.pdfFlash?.paper === paper ? s.pdfFlash : null))
  const flashRef = useRef<HTMLDivElement>(null)
  // scroll to what was referenced once it is drawn; it blinks, then goes
  useEffect(() => {
    if (!doc || !flash) return
    const go = setTimeout(() => {
      if (flash.rects.length) flashRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      else pageRefs.current[flash.page - 1]?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }, 150)
    const done = setTimeout(() => useStore.setState({ pdfFlash: null }), 3200)
    return () => { clearTimeout(go); clearTimeout(done) }
  }, [doc, flash])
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
      const el = (h && byId(h.id)) || pageRefs.current[n - 1]
      el?.scrollIntoView({ block: h ? 'center' : 'start', behavior: 'smooth' })
    }, 150)
    return () => clearTimeout(t)
  }, [doc, target])

  const zoom = usePinchZoom(!!doc)
  if (!shown && !doc) return null
  if (error) return shown && <Text size="sm" c="dimmed" p="md">{error.includes('404') ? 'There is no PDF of this paper in the library.' : error}</Text> || null
  if (!doc) return <Loader size="sm" m="md" />
  // text selected on a page is what the next message is about
  const pickText = (page: number, at: Element) => {
    const text = at.ownerDocument.defaultView?.getSelection()?.toString().replace(/\s+/g, ' ').trim() ?? ''
    if (text.length >= 3) useStore.setState({ pdfPick: { paper, page, kind: 'text', label: `“${text.length > 40 ? `${text.slice(0, 40)}…` : text}”`, text: text.slice(0, 3000) }, focused: null, selection: [] })
  }
  const jump = (h: Highlight) => useStore.setState({ pdf: { paper, page: h.page, highlight: h.id }, pdfFlash: { paper, page: h.page, rects: h.rects, n: Date.now() } })
  const remove = (h: Highlight) => api.del(`/api/r/${slug}/highlights/${h.id}`).then(
    () => useStore.setState((s) => ({ highlightsRev: s.highlightsRev + 1 })),
    (e) => notifications.show({ color: 'red', title: 'Could not remove the highlight', message: String((e as Error).message ?? e) })
  )
  return (
    <div className={ai.busy ? 'pdf-viewer reading' : 'pdf-viewer'} style={shown ? undefined : { display: 'none' }}>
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
      <div ref={zoom.scroller} className="pdf-scroll">
        <Stack ref={zoom.pages} gap={8} p="xs" mx="auto">
          {doc.pages.map((p, i) => (
            <div key={i} ref={(el) => { pageRefs.current[i] = el }} className="pdf-page" onMouseUp={(e) => pickText(i + 1, e.currentTarget)} style={{ aspectRatio: `${p.width} / ${p.height}` }}>
              <TextLayer paper={paper} page={i + 1} ratio={p.height / p.width} />
              <img loading="lazy" alt={`Page ${i + 1}`} src={`${apiBase()}/api/r/${slug}/pdf/page?paper=${enc(paper)}&n=${i + 1}${zoom.level > 1.4 ? '&scale=4' : ''}`} />
              {doc.highlights.filter((h) => h.page === i + 1).map((h) => h.rects.map((r, j) => (
                <div key={`${h.id}-${j}`} id={j === 0 ? h.id : undefined} className={`pdf-highlight${target?.highlight === h.id ? ' current' : ''}`} title={h.note ?? h.quote}
                  style={{ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${(r[2] - r[0]) * 100}%`, height: `${(r[3] - r[1]) * 100}%` }} />
              )))}
              {flash?.page === i + 1 && (flash.rects.length ? flash.rects : [[0, 0, 1, 1]]).map((r, j) => (
                <div key={`${flash.n}-${j}`} ref={j === 0 ? flashRef : undefined} className="pdf-flash" style={{ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${(r[2] - r[0]) * 100}%`, height: `${(r[3] - r[1]) * 100}%` }} />
              ))}
              {ai.shown && ai.pages[i + 1] && <PageLayer data={ai.pages[i + 1]} paper={paper} onAuthor={setAuthor} />}
            </div>
          ))}
        </Stack>
      </div>
      {zoom.level !== 1 && <UnstyledButton className="pdf-zoom" onClick={zoom.reset} title="Back to fit the width">{Math.round(zoom.level * 100)}%</UnstyledButton>}
      <MagicButton ai={ai} />
      <AuthorModal name={author} onClose={() => setAuthor(null)} onAuthor={setAuthor} />
    </div>
  )
}

/** Trackpad pinch, or ⌘/Ctrl with the scroll wheel, zooms the pages about the pointer; plain scrolling scrolls. */
function usePinchZoom(ready: boolean) {
  const scroller = useRef<HTMLDivElement>(null)
  const pages = useRef<HTMLDivElement>(null)
  const current = useRef(1)
  const [level, setLevel] = useState(1)
  const apply = (next: number, x: number, y: number) => {
    const box = scroller.current, inner = pages.current
    if (!box || !inner) return
    // keep what is under the pointer where it is: the same fraction of the same page
    const at = [...inner.querySelectorAll<HTMLElement>('.pdf-page')].find((p) => p.getBoundingClientRect().bottom >= y)
    const before = at?.getBoundingClientRect()
    current.current = next
    inner.style.width = `${next * 100}%`
    if (at && before) {
      const after = at.getBoundingClientRect()
      box.scrollLeft += after.left + ((x - before.left) / before.width) * after.width - x
      box.scrollTop += after.top + ((y - before.top) / before.height) * after.height - y
    }
    setLevel(next)
  }
  useEffect(() => {
    const box = scroller.current
    if (!box) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return // macOS sends a pinch as a wheel event with ctrlKey
      e.preventDefault()
      // a wheel notch is far bigger than a pinch step, so each event is capped
      const step = Math.max(-25, Math.min(25, e.deltaY))
      const next = Math.round(Math.max(0.5, Math.min(4, current.current * Math.exp(-step / 100))) * 100) / 100
      apply(next, e.clientX, e.clientY)
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [ready])
  const reset = () => {
    const r = scroller.current?.getBoundingClientRect()
    if (r) apply(1, r.left + r.width / 2, r.top + r.height / 2)
  }
  return { scroller, pages, level, reset }
}

/** The page's words as invisible text over the image, so it can be selected. Loaded when the page is near view. */
function TextLayer({ paper, page, ratio }: { paper: string; page: number; ratio: number }) {
  const slug = useStore((s) => s.slug)
  const ref = useRef<HTMLDivElement>(null)
  const [words, setWords] = useState<[number, number, number, number, string][] | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || words) return
    const View = (el.ownerDocument.defaultView ?? window) as Window & typeof globalThis
    const seen = new View.IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      seen.disconnect()
      api.get<{ words: [number, number, number, number, string][] }>(`/api/r/${slug}/pdf/words?paper=${enc(paper)}&page=${page}`).then((r) => setWords(r.words), () => undefined)
    }, { rootMargin: '400px' })
    seen.observe(el)
    return () => seen.disconnect()
  }, [slug, paper, page, words])
  return (
    <div ref={ref} className="pdf-text">
      {words?.map((w, i) => (
        // font size in container units, so the text scales with the page; the space keeps copied words apart
        <span key={i} style={{ left: `${w[0] * 100}%`, top: `${w[1] * 100}%`, width: `${(w[2] - w[0]) * 100}%`, height: `${(w[3] - w[1]) * 100}%`, fontSize: `${(w[3] - w[1]) * ratio * 82}cqw` }}>{`${w[4]} `}</span>
      ))}
    </div>
  )
}
