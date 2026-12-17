// The center's Chat view: the chat merged with the research's vertical timeline, GitHub-PR style.
// One centered column, oldest at the top: chat messages, trajectory steps and jobs interleaved by
// time (new steps/jobs land after the messages they follow). A step row expands inline with
// Step / Changes / Snapshot. The composer sits at the bottom: "+" adds papers or images, a
// review/research mode switch and the chat model picker, and the send button lives inside the box.
import { useAppearance } from '../../lib/theme'
import { copyText } from '../../lib/popout'
import { ActionIcon, Badge, Button, CloseButton, Group, Loader, Menu, Select, Stack, Text, Textarea, Tooltip } from '@mantine/core'
import { memo, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { api, apiBase } from '../../lib/api'
import { useFollowBottom } from '../../lib/followBottom'
import { prepareMath } from '../../lib/math'
import { contextLabel, withPdfFacts } from '../../lib/pdfContext'
import { paperOfReply, PDF_HREF, remarkPdfRefs, showInPdf } from '../../lib/pdfRefs'
import { useSettings } from '../../lib/settings'
import { idsInText, mentionIndex, PAPER_HREF, refsOfParts, remarkPaperMentions, type MentionIndex } from '../../lib/paperMentions'
import { usePaperLookup } from '../../lib/usePaperLookup'
import { PaperChip } from '../../components/PaperChip'
import { AskCard } from '../../components/AskCard'
import { proposal } from '../../lib/proposals'
import { ChatError, explain, firstLine } from '../../components/ChatError'
import { useShallow } from 'zustand/react/shallow'
import { analyseSince, needsAnalyse, useStore } from '../../lib/store'
import { branchColors, KIND_ICON, relTime, shortId } from '../../lib/trajectory'
import type { ChatMsg, ChatPart, Job, Step } from '../../lib/types'
import { Icon } from '../../components/Icon'
import { AddPapersDialog } from '../../components/Dialogs'
import { JobCard } from '../../components/JobCard'
import { Thumb } from '../../components/Thumb'
import { ModelPickerButton } from '../../components/ModelPicker'
import { PlanAsk, cardOnly, planOf } from './PlanAsk'
import { JudgeAsk, judgeWaitOf } from './JudgeAsk'
import { GithubAsk, syncOf } from './GithubAsk'
import { commandsIn, Marked, mentionsIn, useSlash } from './slash'
import { loadPdfAi, paperAi, usePdfAiStore } from '../../lib/pdfAi'
import { StepBody } from './StepDetail'
import { ChatTable } from './ChatTable'

const TOOL_LABEL: Record<string, string> = {
  ui_select: 'selected on map', ui_focus: 'opened', ui_show_lineage: 'opened lineage', ui_set_view: 'switched view',
  ui_filter: 'filtered', ui_highlight_gap: 'highlighted gap', ui_show_map: 'showed the map', ui_open_pdf: 'opened PDF', read_pdf_layout: 'read PDF layout', paper_review_start: 'started review', paper_review_answer: 'review step', procedure_start: 'started procedure', procedure_answer: 'procedure step', create_branch: 'created branch', checkout_branch: 'switched branch', github_sync_preview: 'prepared GitHub sync', write_code: 'wrote code', list_code: 'listed code', search_papers: 'searched papers', get_paper: 'read paper',
  lineage: 'traced lineage', similar: 'found similar', gap_matrix: 'read gap matrix', get_question: 'read question',
  get_answer: 'read answer', add_papers: 'added papers', remove_node: 'removed', save_opportunity: 'saved opportunity',
  run_analysis: 'started analysis', list_papers: 'listed papers', list_questions: 'listed questions', recent_changes: 'read recent changes'
}

function toolLabel(name: string): string {
  // pi tool names: research tools as-is, external MCP tools prefixed by server (neurips_…)
  const short = name.replace(/^mcp__[^_]+(?:-[^_]+)*__/, '')
  if (short.startsWith('corpus_')) return 'Literature: ' + short.slice(7).replace(/_/g, ' ')
  if (short.startsWith('neurips_')) return 'NeurIPS: ' + short.slice(8).replace(/_/g, ' ')
  return TOOL_LABEL[short] || short.replace(/_/g, ' ')
}

type FeedItem =
  | { kind: 'msg'; at: number; order: number; msg: ChatMsg; mi: number }
  | { kind: 'step'; at: number; order: number; step: Step }
  | { kind: 'job'; at: number; order: number; job: Job }
  | { kind: 'suggest'; at: number; order: number }
type FlowItem = Extract<FeedItem, { kind: 'step' } | { kind: 'job' } | { kind: 'suggest' }>

// Trajectory timestamps are whole seconds; message and part timestamps are milliseconds. Compare
// at the coarser resolution so a step that happened in the same second as a chat event does not
// jump ahead of it (ties then keep arrival order).
const sec = (t: number) => Math.floor(t / 1000)

// The assistant keeps an idea in prose ("I saved this as an opportunity"). Turn that word into an
// inline chip that opens the Opportunities page and highlights the opportunity it refers to.
const OPPORTUNITY_HREF = '#pmr-opportunity'
const withOpportunityAction = (text: string) =>
  text.replace(/\b(as (?:an? )?(?:new |research )?)(\*\*|__|\*|_)?opportunity\2/gi, (_m, pre: string) => `${pre}[opportunity](${OPPORTUNITY_HREF})`)

/** The opportunity this turn saved (by its save_opportunity title), or the newest one as a fallback. */
function opportunityOfTurn(parts: ChatPart[]) {
  const st = useStore.getState()
  const call = parts.find((p) => p.kind === 'tool' && p.name === 'save_opportunity')
  const title = call?.kind === 'tool' ? String(call.input?.title ?? '').trim().toLowerCase() : ''
  const byTitle = title ? st.opportunities.find((o) => o.title.trim().toLowerCase() === title) : undefined
  return byTitle ?? st.opportunities[st.opportunities.length - 1] ?? null
}

function openOpportunity(parts: ChatPart[]) {
  const st = useStore.getState()
  const opp = opportunityOfTurn(parts)
  st.openPage('opportunities')
  st.set({ highlightedOpportunity: opp?.id ?? null })
}

const HOLD_MS = 1500
// a formula KaTeX cannot parse stays readable as its source, in red, instead of breaking the reply
const REHYPE: [typeof rehypeKatex, { throwOnError: boolean; strict: boolean }][] = [[rehypeKatex, { throwOnError: false, strict: false }]]

/** What goes with the next message. Reads much of the store, so it is kept small and apart from the feed. */
function ContextChip() {
  useStore() // re-render on any change: the label is derived from many fields
  return <Badge size="xs" variant="light" color="gray" tt="none" style={{ maxWidth: '100%' }}>context: {contextLabel(useStore.getState().uiContext())}</Badge>
}

function DropPick() {
  const picked = useStore((st) => !!st.uiContext().selected_part)
  return picked ? <CloseButton size="xs" aria-label="Drop the selected part from the context" onClick={() => useStore.setState({ pdfPick: null })} /> : null
}

const FIRST_SHOWN = 40
const MORE_SHOWN = 40

export function ChatFeed() {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ chat: st.chat, chatMode: st.chatMode, jobs: st.jobs, openSideChat: st.openSideChat, pending: st.pending, set: st.set, slug: st.slug, trajectory: st.trajectory, papers: st.papers })))
  const [images, setImages] = useState<{ path: string; url: string }[]>([])
  const [drag, setDrag] = useState(false)
  const [addPapers, setAddPapers] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const bottom = useFollowBottom(s.chat.id, s.chat.messages.filter((m) => m.role === 'user').length, [s.chat.messages, s.chat.busy, s.trajectory, s.jobs])
  const viewport = bottom.ref
  // What is typed stays in this component and reaches the store after a pause (or on send): a store update
  // re-renders everything that reads the store, which on every key press made typing lag.
  const stored = s.chat.draft
  const [draft, setTyped] = useState(stored)
  const typed = useRef(stored)
  const saveLater = useRef<number | undefined>(undefined)
  useEffect(() => { // set elsewhere (a paper's "Ask", a sent message clearing it, another research)
    if (stored !== typed.current) { window.clearTimeout(saveLater.current); typed.current = stored; setTyped(stored) }
  }, [stored])
  const keep = (d: string) => {
    window.clearTimeout(saveLater.current)
    if (useStore.getState().chat.draft !== d) useStore.setState((st) => ({ chat: { ...st.chat, draft: d } }))
  }
  useEffect(() => () => keep(typed.current), []) // nothing typed is lost when the feed goes away
  // The analyse suggestion: new papers or changes since the last analysis, and none running. It sits after the change
  // that made it due.
  const canAnalyse = !!s.slug && needsAnalyse(s) && !Object.values(s.jobs).some((j) => (j.status === 'running' || j.status === 'queued') && j.kind.includes('analy'))
  const dueSince = canAnalyse ? analyseSince(s)?.id : undefined
  const setDraft = (d: string) => {
    typed.current = d
    setTyped(d)
    window.clearTimeout(saveLater.current)
    saveLater.current = window.setTimeout(() => keep(d), 400)
  }

  // Merge the conversation and the timeline by timestamp. Messages carry their own time; older
  // steps/jobs stay above the chat and new ones land after the messages they follow. Steps and jobs
  // that happen while an assistant turn is running are kept with that turn (`nested`) so the turn's
  // thinking, text, tool calls and pipeline events render in the order they happened.
  const { feed: items, nested } = useMemo(() => {
    const out: FeedItem[] = []
    const now = Date.now()
    const msgTimes = s.chat.messages.map((m, i) => {
      const t = Date.parse(m.at || '')
      return Number.isNaN(t) ? now + i : t
    })
    s.chat.messages.forEach((m, i) => {
      out.push({ kind: 'msg', at: msgTimes[i], order: i, msg: m, mi: i })
    })
    const later: FlowItem[] = []
    s.trajectory?.steps.forEach((st, i) => {
      const t = Date.parse(st.at || '')
      later.push({ kind: 'step', at: Number.isNaN(t) ? 0 : t, order: 100000 + i, step: st })
    })
    Object.values(s.jobs).forEach((j, i) => {
      if (j.research && j.research !== s.slug) return
      later.push({ kind: 'job', at: (j.started || 0) * 1000, order: 200000 + i, job: j })
    })
    if (canAnalyse) {
      // with no step to hang it on (an older research), it goes at the end
      const i = s.trajectory?.steps.findIndex((st) => st.id === dueSince) ?? -1
      const t = i < 0 ? NaN : Date.parse(s.trajectory!.steps[i].at || '')
      later.push({ kind: 'suggest', at: Number.isNaN(t) ? Number.MAX_SAFE_INTEGER : t, order: i < 0 ? 300000 : 100000.5 + i })
    }
    // A turn owns the steps/jobs between its start and its end (still running: until now).
    const windows = s.chat.messages.flatMap((m, i) => {
      if (m.role !== 'assistant') return []
      const start = msgTimes[i]
      let end = Date.parse(m.done_at || '')
      if (Number.isNaN(end)) end = m.pending ? Infinity : (msgTimes[i + 1] ?? start)
      return [{ mi: i, start, end }]
    })
    const nested = new Map<number, FlowItem[]>()
    for (const it of later) {
      let owner: (typeof windows)[number] | undefined
      for (const w of windows) if (sec(it.at) >= sec(w.start) && sec(it.at) <= sec(w.end) && (!owner || w.start > owner.start)) owner = w
      if (owner) nested.set(owner.mi, [...(nested.get(owner.mi) ?? []), it])
      else out.push(it)
    }
    out.sort((a, b) => sec(a.at) - sec(b.at) || a.order - b.order)
    return { feed: out, nested }
  }, [s.chat.messages, s.trajectory, s.jobs, s.slug, canAnalyse, dueSince])

  // a figure, table or formula picked in the PDF arrives here: attached, with the start of a question
  useEffect(() => {
    const p = s.pending
    if (!p) return
    setImages((xs) => [...xs, ...p.images])
    useStore.setState((st) => ({ pending: null, chat: { ...st.chat, draft: st.chat.draft ? `${st.chat.draft}\n${p.draft}` : p.draft } }))
  }, [s.pending])

  const addImages = async (files: File[]) => {
    if (!s.slug) return
    for (const f of files.filter((f) => f.type.startsWith('image/'))) {
      const r = await api.upload<{ path: string }>(`/api/r/${s.slug}/attachments`, [f], 'file')
      setImages((xs) => [...xs, { path: r.path, url: URL.createObjectURL(f) }])
    }
  }

  // "#" completes the parts of the papers the message mentions and of the one open in the PDF page
  const openPdf = useStore((st) => st.pdf?.paper)
  const partPapers = draft.includes('#') ? [...new Set([...mentionsIn(draft, s.papers).map((m) => m.id), ...(openPdf ? [openPdf] : [])])] : []
  useEffect(() => { if (s.slug) for (const p of partPapers) void loadPdfAi(s.slug, p) }, [s.slug, partPapers.join()])
  const read = usePdfAiStore(useShallow((st) => partPapers.map((p) => paperAi(s.slug, p)(st).items)))
  const parts = [...new Map(read.flat().reverse().map((x) => [x.name, x])).values()].reverse() // first paper wins a name
  const slash = useSlash(draft, s.papers, (next, c) => { if (c?.mode) s.set({ chatMode: c.mode }); setDraft(next) }, parts)

  const send = async () => {
    const text = draft.trim()
    if (!s.slug || (!text && !images.length)) return
    if (s.chat.busy && !text) return // images wait for a message of their own
    // Clear the box here: sending writes the draft to the store and empties it in the same tick, which React
    // batches into no change, so the effect above would leave the text in the box.
    setDraft('')
    keep('')
    const mode = commandsIn(text).find((c) => c.mode)?.mode // the first command's, also when typed out
    if (mode) s.set({ chatMode: mode })
    if (s.chat.busy) { // steer the running reply
      if (!(await steerMessage(text))) { setDraft(text); keep(text) }
      return
    }
    await postMessage(text, images)
    setImages([])
  }

  const stop = (force = false) => s.slug && s.chat.id && api.post(`/api/r/${s.slug}/chats/${s.chat.id}/stop${force ? '?force=true' : ''}`)
  // Holding Stop for HOLD_MS force-stops the turn (a click only asks it to stop).
  const holdTimer = useRef<number | undefined>(undefined)
  const heldFired = useRef(false)
  const [holding, setHolding] = useState(false)
  const startHold = () => {
    heldFired.current = false
    setHolding(true)
    holdTimer.current = window.setTimeout(() => { holdTimer.current = undefined; heldFired.current = true; setHolding(false); void stop(true) }, HOLD_MS)
  }
  const endHold = () => {
    if (holdTimer.current !== undefined) { window.clearTimeout(holdTimer.current); holdTimer.current = undefined }
    setHolding(false)
  }
  // Selected text in a message offers a side chat about it.
  const [pick, setPick] = useState<{ x: number; y: number; text: string; from: string } | null>(null)
  const pickSelection = () => {
    const sel = window.getSelection()
    const text = sel?.toString().trim() ?? ''
    const node = sel?.anchorNode
    const msg = (node instanceof Element ? node : node?.parentElement)?.closest('.chat-msg')
    if (!sel || sel.isCollapsed || text.length < 3 || !msg || !viewport.current?.contains(msg)) return setPick(null)
    const r = sel.getRangeAt(0).getBoundingClientRect()
    setPick({ x: r.left + r.width / 2, y: r.top, text: text.slice(0, 4000), from: (msg.textContent ?? '').slice(0, 4000) })
  }
  // A long conversation draws its newest items first; earlier ones are added as the reader scrolls up.
  const [shown, setShown] = useState(FIRST_SHOWN)
  useEffect(() => setShown(FIRST_SHOWN), [s.chat.id, s.slug])
  // the newest `shown` messages, with the steps and jobs among them, but never more than 3 x `shown` items
  const from = useMemo(() => {
    let msgs = 0
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].kind === 'msg' && ++msgs > shown) return i + 1
      if (items.length - i > shown * 3) return i + 1
    }
    return 0
  }, [items, shown])
  const top = useRef<HTMLDivElement>(null)
  const keepBottom = useRef<number | null>(null)
  const earlier = () => {
    const el = viewport.current
    if (el) keepBottom.current = el.scrollHeight - el.scrollTop
    setShown((n) => n + MORE_SHOWN)
  }
  useLayoutEffect(() => { // the items added above should not move what the reader is looking at
    const el = viewport.current
    if (el && keepBottom.current !== null) el.scrollTop = el.scrollHeight - keepBottom.current
    keepBottom.current = null
  }, [shown])
  useEffect(() => {
    const el = top.current
    if (!el || !from) return
    const seen = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) earlier() }, { root: viewport.current, rootMargin: '600px 0px 0px 0px' })
    seen.observe(el)
    return () => seen.disconnect()
  }, [from, items.length])
  const colors = useMemo(() => branchColors(s.trajectory), [s.trajectory])
  // the inbox asked for the suggestion: draw back to it, then bring it into view and flash it
  const suggestAsk = useStore((st) => st.suggestAsk)
  useEffect(() => {
    if (!suggestAsk) return
    if (from) { setShown(items.length); return }
    const t = setTimeout(() => {
      const el = viewport.current?.querySelector<HTMLElement>('[data-suggest]')
      el?.scrollIntoView({ block: 'center' })
      el?.animate([{ background: 'var(--pmr-selected)' }, { background: 'transparent' }], { duration: 1200, iterations: 2 })
      useStore.setState({ suggestAsk: null })
    }, 150) // after the feed has followed its own end
    return () => clearTimeout(t)
  }, [suggestAsk, from, items.length])
  // the suggestion after the last message does not make that message an earlier one
  const lastAt = items.length - (items[items.length - 1]?.kind === 'suggest' ? 2 : 1)

  return (
    <div className="feed">
      {pick && (
        <Button className="side-pick" size="compact-xs" leftSection={<Icon name="comment" size={12} />} style={{ left: pick.x, top: pick.y }}
          onMouseDown={(e) => e.preventDefault()} onClick={() => { s.openSideChat(pick.text, pick.from); setPick(null); window.getSelection()?.removeAllRanges() }}>
          Ask in side chat
        </Button>
      )}
      {/* A plain scroll container: Mantine's ScrollArea measures itself in layout effects, which can loop
          ("Maximum update depth exceeded") while the feed grows from streamed chat events. */}
      <div className="feed-scroll" ref={viewport} onMouseUp={() => setTimeout(pickSelection, 0)} onScroll={(e) => { bottom.onScroll(e); setPick(null) }} onWheel={bottom.onWheel} onMouseDown={() => setPick(null)}>
        <div className="feed-col">
          <div className="feed-items">
            {s.chat.messages.length === 0 && (
              <Text size="sm" c="dimmed" py="md">
                Ask about the papers in this research. The chat sees what you have open (pages, selection, focused paper) and can drive it:
                select papers, open a lineage, highlight a gap. Paste or drop figures and tables as images.
                <br /><br />Try: <i>“Which gaps here are worth a paper?”</i>, <i>“Show me the lineage of the selected paper”</i>, <i>“Which of these methods were never tested on ImageNet?”</i>
              </Text>
            )}
            {from > 0 && (
              <div ref={top}><Button size="compact-xs" variant="subtle" color="gray" onClick={earlier}>Show earlier</Button></div>
            )}
            {items.slice(from).map((it, j) => {
              const i = from + j
              const isLast = i === lastAt
              return it.kind === 'msg' ? (
                <Message key={`m${i}`} m={it.msg} isLast={isLast && !s.chat.busy} nested={nested.get(it.mi)} colors={colors} />
              ) : it.kind === 'step' ? (
                <StepEvent key={`s${it.step.id}`} step={it.step} color={colors[it.step.branch]} />
              ) : it.kind === 'job' ? (
                <JobCard key={`j${it.job.id}`} job={it.job} compact />
              ) : (
                <AnalyseSuggestion key="suggest" />
              )
            })}
          </div>
        </div>
      </div>
      <div className="feed-col" style={{ paddingTop: 0, paddingBottom: 12, flexShrink: 0 }}>
        <Group gap={6} mb={4} wrap="nowrap">
          <Tooltip label="Sent with your message so the chat knows what you're looking at">
            <ContextChip />
          </Tooltip>
          <DropPick />
        </Group>
        <Queued chatId={s.chat.id} />
        <div className={`composer-box${drag ? ' drag' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); addImages([...e.dataTransfer.files]) }}>
          {images.length > 0 && (
            <Group gap={6} p="xs" pb={0}>
              {images.map((im) => (
                <div key={im.path} style={{ position: 'relative' }}>
                  <Thumb src={im.url} />
                  <CloseButton size="xs" style={{ position: 'absolute', top: -6, right: -6, background: 'var(--pmr-surface)' }} onClick={() => setImages((xs) => xs.filter((x) => x !== im))} />
                </div>
              ))}
            </Group>
          )}
          {slash.menu}
          <div style={{ position: 'relative' }}>
          <Textarea variant="unstyled" autosize minRows={2} maxRows={8} placeholder={s.chat.busy ? 'Add to the reply being written…' : 'Ask, / for commands, @ for papers, # for figures and formulas, or paste an image (⌘V)…'} value={draft}
            style={{ padding: '8px 12px 0' }} className="composer-input" onScroll={slash.onScroll} onSelect={slash.onSelect}
            onChange={(e) => { slash.onSelect(e); setDraft(e.currentTarget.value) }}
            onPaste={(e) => {
              const files = [...e.clipboardData.files]
              if (files.some((f) => f.type.startsWith('image/'))) { e.preventDefault(); addImages(files) }
            }}
            onKeyDown={(e) => { if (!slash.onKey(e) && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
            {slash.mark}
          </div>
          <Group justify="space-between" gap={4} px={6} py={6} wrap="nowrap">
            <Group gap={2} wrap="nowrap" style={{ minWidth: 0 }}>
              <Menu position="top-start" offset={6} shadow="md" radius="md" withinPortal>
                <Menu.Target>
                  <ActionIcon size="md" variant="subtle" color="gray" aria-label="Add papers or images"><Icon name="add" /></ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item leftSection={<Icon name="papers" size={15} />} onClick={() => setAddPapers(true)}>Add papers…</Menu.Item>
                  <Menu.Item leftSection={<Icon name="link" size={15} />} onClick={() => fileRef.current?.click()}>Add images…</Menu.Item>
                </Menu.Dropdown>
              </Menu>
              <input ref={fileRef} type="file" accept="image/*" multiple hidden
                onChange={(e) => { if (e.target.files) void addImages([...e.target.files]); e.target.value = '' }} />
              <Tooltip label="Chat mode" openDelay={400}>
                <Select variant="unstyled" size="xs" w={112} allowDeselect={false} aria-label="Chat mode"
                  value={s.chatMode} onChange={(v) => v && s.set({ chatMode: v as 'review' | 'research' })}
                  data={[{ value: 'research', label: 'Research' }, { value: 'review', label: 'Review' }]} />
              </Tooltip>
              <ModelPickerButton />
            </Group>
            {s.chat.busy && !!draft.trim() && (
              <ActionIcon size="lg" radius="md" variant="filled" onClick={send} aria-label="Add to the running reply" title="Add to the running reply"><Icon name="send" size={16} /></ActionIcon>
            )}
            {s.chat.busy ? (
              <ActionIcon size="lg" radius="md" variant="filled" color="red" className={`stop-btn${holding ? ' holding' : ''}`} title="Click to stop, hold to force stop"
                onPointerDown={startHold} onPointerUp={endHold} onPointerLeave={endHold} onPointerCancel={endHold}
                onClick={() => { if (heldFired.current) { heldFired.current = false; return } void stop() }} aria-label="Stop (hold to force stop)"><Icon name="stop" size={14} fill="currentColor" /></ActionIcon>
            ) : (
              <ActionIcon size="lg" radius="md" variant="filled" onClick={send} disabled={!draft.trim() && !images.length} aria-label="Send"><Icon name="send" size={16} /></ActionIcon>
            )}
          </Group>
        </div>
      </div>
      <AddPapersDialog opened={addPapers} onClose={() => setAddPapers(false)} />
    </div>
  )
}

/** A trajectory step inside the feed: a commit-like row that expands inline into Step / Changes / Snapshot. */
/** The offer to analyse, as a row among the chat's events. */
function AnalyseSuggestion() {
  const slug = useStore((s) => s.slug)
  return (
    <div className="feed-suggest" data-suggest>
      <Icon name="analysis" size={13} />
      <span className="feed-title">Suggested: analyse the new papers and changes</span>
      <Button size="compact-xs" variant="light" leftSection={<Icon name="play" size={11} />} onClick={() => slug && api.post(`/api/r/${slug}/analyze`)}>Analyse</Button>
    </div>
  )
}

function StepEvent({ step, color }: { step: Step; color?: string }) {
  const selected = useStore((s) => s.selectedStep)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'step' | 'changes' | 'snapshot'>('step')
  const active = open || selected === step.id
  return (
    <div className={`feed-step-wrap${active ? ' open' : ''}`}>
      <div className="feed-step" title={`${step.title}\n${step.branch} · ${step.author}`}
        onClick={() => { useStore.getState().selectStep(step.id); setOpen(!open) }}>
        <span className="kind-icon" style={{ color: color ?? 'var(--pmr-muted)' }}><Icon name={KIND_ICON[step.kind] ?? 'note'} size={13} /></span>
        <span className="feed-title">{step.title}</span>
        {step.status === 'verified' && <Icon name="verified" size={12} color="var(--mantine-color-teal-6)" />}
        {step.status === 'disputed' && <Icon name="disputed" size={12} color="var(--mantine-color-red-6)" />}
        <span className="feed-meta">{step.author} · {shortId(step.id)} · {relTime(step.at)}</span>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} color="var(--pmr-muted)" style={{ flexShrink: 0 }} />
      </div>
      {open && (
        <div className="feed-step-detail">
          <Group px="sm" pt={6} style={{ borderBottom: '1px solid var(--pmr-border)' }}>
            <Select variant="unstyled" size="xs" w={104} allowDeselect={false} value={tab}
              onChange={(v) => v && setTab(v as 'step' | 'changes' | 'snapshot')}
              data={[{ value: 'step', label: 'Step' }, { value: 'changes', label: 'Changes' }, { value: 'snapshot', label: 'Snapshot' }]} />
          </Group>
          <StepBody stepId={step.id} tab={tab} />
        </div>
      )}
    </div>
  )
}

function imgSrc(u: string): string {
  if (!u.startsWith('/')) return u
  return `${apiBase()}/api/r/${useStore.getState().slug}/attachments/${u.split('/').pop()}`
}

/** Markdown for a text part: the "as an opportunity" marker and paper mentions become inline buttons. */
function markdownComponents(onOpen: () => void, mentions: MentionIndex, target: 'chat' | 'side', pdf?: string) {
  return {
    a: ({ node: _node, href, children, ...rest }: any) => {
      const paper = href?.startsWith(PAPER_HREF) ? mentions.byId.get(decodeURIComponent(href.slice(PAPER_HREF.length))) : undefined
      if (paper) return <PaperChip paper={paper} onRelated={(text) => void postMessage(text, [], {}, true, target)}>{children}</PaperChip>
      if (pdf && href?.startsWith(PDF_HREF)) {
        const [kind, ref] = href.slice(PDF_HREF.length).split(':')
        return <button type="button" className="chat-pdf-ref" title="Show in the PDF" onClick={() => void showInPdf(pdf, kind, decodeURIComponent(ref))}>{children}</button>
      }
      return href === OPPORTUNITY_HREF ? (
        <Tooltip label="Open this opportunity in the Opportunities page" openDelay={300}>
          <button type="button" className="chat-inline-action" onClick={onOpen}>
            <Icon name="opportunity" size={11} />opportunity
          </button>
        </Tooltip>
      ) : <a href={href} {...rest}>{children}</a>
    },
    table: ChatTable
  }
}

/** A text part's Markdown, parsed again only when its text or its plugins change. */
const Markdown = memo(function Markdown({ text, plugins, components }: { text: string; plugins: any; components: any }) {
  return <ReactMarkdown remarkPlugins={plugins} rehypePlugins={REHYPE} components={components}>{withOpportunityAction(prepareMath(text))}</ReactMarkdown>
})

const NO_ITEMS: FlowItem[] = []
const NO_COLORS: Record<string, string> = {}

// Memoised: a message re-renders when it, the papers, or its place at the end of the thread change, not on every
// keystroke or click elsewhere.
export const Message = memo(function Message({ m, isLast = false, nested = NO_ITEMS, colors = NO_COLORS }: { m: ChatMsg; isLast?: boolean; nested?: FlowItem[]; colors?: Record<string, string> }) {
  const target = useContext(ChatTarget)
  const papers = useStore((st) => st.papers)
  const openDialog = useStore((st) => st.openDialog)
  const from = useStore((st) => st.selectedStep ?? st.trajectory?.tip)
  // where this message stands in its thread: these change rarely, unlike the thread itself
  const busy = useStore((st) => !!st[target]?.busy)
  const isTail = useStore((st) => { const t = st[target]?.messages; return !!t && t[t.length - 1] === m })
  const askedText = useStore((st) => {
    const t = st[target]?.messages ?? []
    if (!m.error || t[t.length - 1] !== m) return undefined
    const q = [...t].reverse().find((x) => x.role === 'user')
    return q && !q.images?.length ? q.text : undefined
  })
  const pdf = useStore((st) => (m.role === 'assistant' ? paperOfReply(m, st[target]?.messages ?? []) : undefined))
  const [copied, setCopied] = useState(false)
  const toolRefs = useMemo(
    () => (m.role === 'assistant' ? refsOfParts(m.parts?.length ? m.parts : (m.tools || []).map((t) => ({ kind: 'tool' as const, ...t }))) : []),
    [m.parts, m.tools, m.role]
  )
  const named = useMemo(() => (m.role === 'assistant' && !m.pending ? idsInText(m.text).filter((id) => !papers[id] && !toolRefs.some((r) => r.id === id)) : []), [m.role, m.pending, m.text, papers, toolRefs])
  const lookedUp = usePaperLookup(named)
  const mentions = useMemo(() => mentionIndex(papers, [...toolRefs, ...lookedUp]), [papers, toolRefs, lookedUp])
  // Kept stable across renders: new component functions would remount every button and close an open menu.
  const partsRef = useRef<ChatPart[]>([])
  const components = useMemo(() => markdownComponents(() => openOpportunity(partsRef.current), mentions, target, pdf), [mentions, target, pdf])
  const plugins = useMemo(() => [remarkGfm, remarkMath, remarkPaperMentions(mentions), ...(pdf ? [remarkPdfRefs] : [])], [mentions, pdf])
  const copy = async () => {
    await copyText(m.text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  if (m.role === 'user') {
    return (
      <div className="chat-user-row">
        <div className="chat-msg user">
          <Marked text={m.text} papers={papers} />
          {!!m.images?.length && (
            <Group gap={4} mt={4}>{m.images.map((u) => <Thumb key={u} src={imgSrc(u)} />)}</Group>
          )}
        </div>
        <div className="chat-user-meta">
          {m.at && <Text size="xs" c="dimmed">{relTime(m.at)}</Text>}
          <Tooltip label={copied ? 'Copied' : 'Copy'}>
            <ActionIcon size="sm" variant="subtle" color="gray" onClick={copy} aria-label="Copy message"><Icon name={copied ? 'check' : 'copy'} size={14} /></ActionIcon>
          </Tooltip>
        </div>
      </div>
    )
  }
  // Old saved turns have text + tools but no ordered parts: show the tools before the final text.
  const parts: ChatPart[] = m.parts?.length ? m.parts : [
    ...(m.tools || []).map((t) => ({ kind: 'tool' as const, done: true, ...t })),
    ...(m.text ? [{ kind: 'text' as const, text: m.text, at: m.at }] : [])
  ]
  partsRef.current = parts
  // A failed last reply can be asked again (text only: a message with images is re-sent by hand).

  // asked only while this is the last reply: once the conversation moves on, the question is moot
  const lastReply = !m.pending && !busy && isTail
  const proposals = m.pending ? [] : parts.filter((p): p is Extract<ChatPart, { kind: 'tool' }> => p.kind === 'tool' && p.name.startsWith('propose_') && !!p.done && !p.is_error)
  const asks = lastReply
    ? parts.filter((p, i): p is Extract<ChatPart, { kind: 'tool' }> =>
        p.kind === 'tool' && p.name === 'mcp_turn_on' && !!p.output?.startsWith('Not turned on')
        && parts.findIndex((q) => q.kind === 'tool' && q.name === 'mcp_turn_on' && (q.input as { server?: string })?.server === (p.input as { server?: string })?.server) === i)
    : []
  const plan = m.pending ? null : planOf(parts)
  const sync = m.pending ? null : syncOf(parts)
  const judging = m.pending ? null : judgeWaitOf(parts)
  const retry = askedText !== undefined && !busy ? () => void postMessage(askedText, [], {}, true, target) : undefined
  // The turn's parts and the trajectory steps/jobs that ran during it, in the order they happened.
  type Row = { at: number; seq: number; part?: ChatPart; item?: FlowItem }
  const rows: Row[] = cardOnly(parts).map((part, idx) => ({ at: Date.parse(part.at || '') || 0, seq: idx, part }))
  nested.forEach((it, idx) => rows.push({ at: it.at, seq: 100000 + idx, item: it }))
  rows.sort((a, b) => sec(a.at) - sec(b.at) || a.seq - b.seq)
  const lastPart = parts[parts.length - 1]
  return (
    <div className="chat-msg assistant">
      {rows.map((r, i) => {
        if ('item' in r && r.item) {
          return r.item.kind === 'step'
            ? <StepEvent key={`n${i}`} step={r.item.step} color={colors[r.item.step.branch]} />
            : r.item.kind === 'job' ? <JobCard key={`n${i}`} job={r.item.job} compact />
              : <AnalyseSuggestion key="suggest" />
        }
        const part = r.part!
        if (part.kind === 'thinking') {
          return <ThinkingBlock key={`p${i}`} text={part.text} live={!!m.pending && part === lastPart} />
        }
        if (part.kind === 'tool') return <ToolRow key={`p${i}`} t={part} />
        if (part.kind === 'steer') return <div key={`p${i}`} className="chat-user-row"><div className="chat-msg user"><Marked text={part.text} papers={papers} /></div></div>
        return (
          <div key={`p${i}`} className="chat-text">
            <Markdown text={part.text} plugins={plugins} components={components} />
          </div>
        )
      })}
      {m.route && (
        <Text size="xs" c="dimmed" title={`${m.route.provider}/${m.route.model}`}>
          Auto: {m.route.name || m.route.model}{m.route.reason ? ` · ${m.route.reason}` : ''}{m.route.after ? ` · after ${m.route.after}` : ''}
        </Text>
      )}
      {m.error && <ChatError message={m.error} onRetry={retry} />}
      {plan && <PlanAsk key={plan.call} plan={plan} open={lastReply} send={(text, extra) => postMessage(text, [], extra, true, target)} />}
      {sync && <GithubAsk key={sync.call} sync={sync} open={lastReply} />}
      {judging && <JudgeAsk key={judging.call} wait={judging} open={lastReply} send={(text, extra) => postMessage(text, [], extra, true, target)} />}
      {asks.map((call, i) => <McpAsk key={call.id} call={call} first={i === 0} />)}
      {proposals.map((call) => <ProposalAsk key={call.id} call={call} open={lastReply} first={!asks.length && call === proposals.find((p) => !answered()[p.id])} />)}
      {isLast && !!m.text && !m.pending ? (
        <Group gap={2} mt={4} wrap="nowrap">
          <Tooltip label={copied ? 'Copied' : 'Copy'}><ActionIcon size="xs" variant="subtle" color="gray" onClick={copy} aria-label="Copy"><Icon name={copied ? 'check' : 'copy'} size={13} /></ActionIcon></Tooltip>
          <Tooltip label="New branch from here"><ActionIcon size="xs" variant="subtle" color="gray" disabled={!from} onClick={() => openDialog({ kind: 'branch', from })} aria-label="New branch"><Icon name="branch" size={13} /></ActionIcon></Tooltip>
          <Tooltip label="Add a method from here"><ActionIcon size="xs" variant="subtle" color="gray" disabled={!from} onClick={() => openDialog({ kind: 'method', from })} aria-label="Add a method"><Icon name="method" size={13} /></ActionIcon></Tooltip>
          <Tooltip label="Add a dataset from here"><ActionIcon size="xs" variant="subtle" color="gray" disabled={!from} onClick={() => openDialog({ kind: 'dataset', from })} aria-label="Add a dataset"><Icon name="dataset" size={13} /></ActionIcon></Tooltip>
          <Tooltip label="Add an eval from here"><ActionIcon size="xs" variant="subtle" color="gray" disabled={!from} onClick={() => openDialog({ kind: 'eval', from })} aria-label="Add an eval"><Icon name="eval" size={13} /></ActionIcon></Tooltip>
          <Tooltip label="Ask a question from here"><ActionIcon size="xs" variant="subtle" color="gray" disabled={!from} onClick={() => openDialog({ kind: 'question', from })} aria-label="Ask a question"><Icon name="question" size={13} /></ActionIcon></Tooltip>
          <Tooltip label="Fork research from here"><ActionIcon size="xs" variant="subtle" color="gray" disabled={!from} onClick={() => openDialog({ kind: 'fork', from })} aria-label="Fork research"><Icon name="fork" size={13} /></ActionIcon></Tooltip>
          <div style={{ flex: 1 }} />
          {m.at && <Text size="xs" c="dimmed">{relTime(m.at)}</Text>}
        </Group>
      ) : m.at && !m.pending ? (
        <Text size="xs" c="dimmed" mt={2}>{relTime(m.at)}</Text>
      ) : null}
      {m.pending && (
        <div className="chat-working" role="status" aria-live="polite">
          <span className="chat-working-text">Working</span>
          {m.at && <Elapsed since={m.at} />}
        </div>
      )}
    </div>
  )
})

/** How long the running turn has taken, counting up each second. */
function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const s = Math.max(0, Math.floor((now - Date.parse(since)) / 1000) || 0)
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60
  // hidden from the live region, so a screen reader is not told the time every second
  return <span className="chat-working-time" aria-hidden>{h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`}</span>
}

/** The model's reasoning for one stretch of the turn: collapsed when done, open while it streams. */
function ThinkingBlock({ text, live }: { text: string; live: boolean }) {
  const expand = useAppearance((s) => s.reading.expandThinking)
  const [open, setOpen] = useState(live || expand)
  const touched = useRef(false)
  useEffect(() => { if (!touched.current) setOpen(live || expand) }, [live, expand])
  const toggle = () => { touched.current = true; setOpen((o) => !o) }
  return (
    <div className="chat-thinking">
      <button type="button" className="chat-thinking-head" onClick={toggle} aria-expanded={open}>
        <Icon name="thinking" size={13} />
        <span className="chat-thinking-label">Thinking{live ? '…' : ''}</span>
        {!live && <span className="feed-meta">{text.trim().split(/\s+/).filter(Boolean).length} words</span>}
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
      </button>
      {open && <div className="chat-thinking-body">{text}{live && <span className="caret">▍</span>}</div>}
    </div>
  )
}

/** Which conversation a message's buttons belong to: the main chat or the side chat in the right panel. */
export const ChatTarget = createContext<'chat' | 'side'>('chat')

/** Send one chat message. `extra` adds to the UI context (e.g. the MCP server the researcher just approved). */
export async function postMessage(text: string, images: { url: string; path: string }[], extra: Record<string, unknown> = {}, keepDraft = false, target: 'chat' | 'side' = 'chat') {
  const s = useStore.getState()
  const chat = s[target]
  if (!s.slug || !chat || chat.busy) return
  const side = target === 'side' ? s.side! : null
  // the first message of a side chat carries the selection it is about
  const first = side && !side.messages.length ? { side_chat: { selected_text: side.quote, from_message: side.from } } : {}
  const mentions = mentionsIn(text, s.papers)
  const context = withPdfFacts({ ...s.uiContext(), ...first, ...extra, ...(mentions.length ? { mentions } : {}), ...(text.includes('#') && s.pdf ? { open_pdf: s.pdf.paper } : {}) }, chat.messages, s.pdfContexts)
  if (context.selected_part) useStore.setState({ pdfPick: null }) // a pick is for one message
  const at = new Date().toISOString()
  const user: ChatMsg = { role: 'user', text, at, images: images.map((i) => i.url), context }
  const chatId = side ? side.id ?? `c_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}` : s.chat.id
  const added: ChatMsg[] = [user, { role: 'assistant', text: '', at, tools: [], parts: [], pending: true }]
  if (side) useStore.setState({ side: { ...side, id: chatId, messages: [...side.messages, ...added], busy: true } })
  else useStore.setState((st) => ({ chat: { ...st.chat, messages: [...st.chat.messages, ...added], busy: true, draft: keepDraft ? st.chat.draft : '' } }))
  const r = await api.post<{ chat_id: string }>(`/api/r/${s.slug}/chat`, { chat_id: chatId, text: text || 'What does this image show, and how does it relate to the papers here?', images: images.map((i) => i.path), context })
  if (!side) useStore.setState((st) => ({ chat: { ...st.chat, id: r.chat_id } }))
}

/** A message typed while the reply is running: queued for this turn. Sent as a normal message if it just ended. */
export async function steerMessage(text: string, target: 'chat' | 'side' = 'chat') {
  const s = useStore.getState()
  const id = s[target]?.id
  if (!s.slug || !id) return false
  useStore.setState((st) => ({ queued: { ...st.queued, [id]: [...(st.queued[id] ?? []), text] } }))
  try {
    const r = await api.post<{ accepted: boolean }>(`/api/r/${s.slug}/chats/${id}/steer`, { text })
    if (r.accepted) return true
  } catch { /* fall through: keep the text */ }
  useStore.setState((st) => ({ queued: { ...st.queued, [id]: (st.queued[id] ?? []).filter((t) => t !== text) } }))
  if (useStore.getState()[target]?.busy) return false
  await postMessage(text, [], {}, true, target)
  return true
}

/** Messages waiting to reach the model. */
export function Queued({ chatId }: { chatId: string | null }) {
  const queued = useStore((s) => (chatId ? s.queued[chatId] : undefined))
  if (!queued?.length) return null
  return (
    <Stack gap={2} mb={4}>
      {queued.map((t, i) => <Text key={i} size="xs" c="dimmed" lineClamp={2}>Queued for this reply: {t}</Text>)}
    </Stack>
  )
}

/** Rows of the on-demand MCP tools name the server, not the gateway tool. */
function mcpLabel(t: Extract<ChatPart, { kind: 'tool' }>): string | null {
  const a = (t.input ?? {}) as { server?: string; tool?: string }
  if (t.name === 'mcp_turn_on') return t.output?.startsWith('Not turned on') ? `suggests the MCP server ${a.server}` : `turned on ${a.server} for this reply`
  if (t.name === 'mcp_call') return `${a.server}: ${(a.tool ?? '').replace(/_/g, ' ')}`
  if (t.name === 'mcp_turn_off') return `turned off ${a.server}`
  return null
}

function useMcpServer(name: string) {
  const settings = useSettings((s) => s.settings)
  const loadSettings = useSettings((s) => s.loadSettings)
  const saveSettings = useSettings((s) => s.saveSettings)
  useEffect(() => { if (!settings) void loadSettings() }, [])
  const server = settings?.mcp_servers?.find((m) => m.name === name)
  const keepOn = () => saveSettings({ mcp_servers: settings!.mcp_servers!.map((m) => (m.name === name ? { ...m, enabled: true } : m)) })
  return { server, keepOn }
}

/** Under a server the agent used for one reply: it is off again, unless kept on. */
function KeepServerOn({ name }: { name: string }) {
  const { server, keepOn } = useMcpServer(name)
  if (!server) return null
  return (
    <Group gap="xs" ml={20} mb={4}>
      <Text size="xs" c="dimmed">{server.enabled ? `${name} is now on for every message.` : `${name} is off again after this reply.`}</Text>
      {!server.enabled && <Button size="compact-xs" variant="subtle" onClick={() => void keepOn()}>Keep it on</Button>}
    </Group>
  )
}

const DISMISSED = 'pmr.mcpDismissed'
const dismissed = (): string[] => { try { return JSON.parse(localStorage.getItem(DISMISSED) || '[]') } catch { return [] } }

/** The servers this reply asked for and did not get: one question each, until answered or dismissed. */
function McpAsk({ call, first }: { call: Extract<ChatPart, { kind: 'tool' }>; first: boolean }) {
  const name = String((call.input as { server?: string })?.server ?? '')
  const { server, keepOn } = useMcpServer(name)
  const target = useContext(ChatTarget)
  const [gone, setGone] = useState(() => dismissed().includes(call.id))
  if (!server || server.enabled || gone) return null
  const offers = server.description || /It offers: (.*)$/s.exec(call.output ?? '')?.[1]
  const no = () => { localStorage.setItem(DISMISSED, JSON.stringify([...dismissed().slice(-199), call.id])); setGone(true) }
  return (
    <AskCard
      about={<>{name} is switched off.{offers && offers !== 'no description' ? ` It offers: ${offers.replace(/\.$/, '')}.` : ''} It is turned on for this reply only, and downloads the first time it starts.</>}
      question={`Turn on ${name} and continue?`}
      yes="Yes, turn it on"
      onYes={() => void postMessage(`Use ${name} for this and continue.`, [], { approved_mcp: [name] }, true, target)}
      onNo={no}
      more={{ label: 'Always on', onClick: () => void keepOn() }}
      shortcut={first}
    />
  )
}

const ANSWERED = 'pmr.proposals'
const answered = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(ANSWERED) || '{}') } catch { return {} } }
const remember = (id: string, what: 'done' | 'no') => localStorage.setItem(ANSWERED, JSON.stringify(Object.fromEntries([...Object.entries(answered()).slice(-299), [id, what]])))

/** A change the agent proposed: asked while the reply is the last one; what was approved stays noted. */
function ProposalAsk({ call, open, first }: { call: Extract<ChatPart, { kind: 'tool' }>; open: boolean; first: boolean }) {
  const slug = useStore((s) => s.slug)
  const [state, setState] = useState(() => answered()[call.id])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const p = proposal(call.name, call.input)
  if (!p || !slug) return null
  if (state === 'done') return <Text size="xs" c="dimmed" mt={6}><Icon name="check" size={11} /> {p.done}</Text>
  if (state === 'no' || !open) return null
  const yes = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      await p.run(slug)
      remember(call.id, 'done'); setState('done')
      useStore.getState().refreshTrajectory()
    } catch (e) {
      setError(String((e as Error)?.message ?? e).slice(0, 300))
    } finally {
      setBusy(false)
    }
  }
  return (
    <AskCard
      about={<>{p.about}{error && <Text span size="sm" c="red" display="block" mt={4}>Could not do it: {error}</Text>}</>}
      question={p.question}
      yes={p.yes}
      onYes={() => void yes()}
      onNo={() => { remember(call.id, 'no'); setState('no') }}
      disabled={busy}
      shortcut={first}
    />
  )
}

/** One tool call, inline in the turn: spinner while it runs, then its duration and error state. */
function ToolRow({ t }: { t: Extract<ChatPart, { kind: 'tool' }> }) {
  const expand = useAppearance((s) => s.reading.expandTools)
  const [open, setOpen] = useState(expand)
  useEffect(() => { setOpen(expand) }, [expand])
  const state = !t.done
    ? <Loader size={10} color="gray" />
    : t.is_error
      ? <Icon name="disputed" size={12} color="var(--mantine-color-red-6)" />
      : <Icon name="check" size={12} color="var(--mantine-color-teal-6)" />
  return (
    <div className={`chat-tool${t.is_error ? ' error' : ''}`}>
      <button type="button" className="chat-tool-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {state}
        <span className="chat-tool-label">{mcpLabel(t) ?? toolLabel(t.name || '')}</span>
        {t.done && t.ms != null && <span className="feed-meta">{Math.round(t.ms)} ms</span>}
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
      </button>
      {t.done && t.is_error && !open && <div className="chat-tool-why">{explain(t.output || '').tone === 'stopped' ? 'Stopped before it finished.' : firstLine(t.output || 'No details given.')}</div>}
      {t.name === 'mcp_turn_on' && t.done && !t.is_error && !t.output?.startsWith('Not turned on') && <KeepServerOn name={String((t.input as { server?: string })?.server ?? '')} />}
      {open && (
        <>
          {t.done && t.is_error && <div className="chat-tool-problem">{(t.output || 'No details given.').replace(/^error:\s*/i, '')}</div>}
          <div className="chat-tool-section">Input</div>
          <pre className="chat-tool-args">{JSON.stringify(t.input ?? {}, null, 1)}</pre>
          {t.done && !t.is_error && (
            <>
              <div className="chat-tool-section">Output</div>
              <pre className="chat-tool-args">{t.output || '(no output)'}</pre>
            </>
          )}
        </>
      )}
    </div>
  )
}
