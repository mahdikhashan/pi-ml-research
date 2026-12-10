// The center's Chat view: the chat merged with the research's vertical timeline, GitHub-PR style.
// One centered column, oldest at the top: chat messages, trajectory steps and jobs interleaved by
// time (new steps/jobs land after the messages they follow). A step row expands inline with
// Step / Changes / Snapshot. The composer sits at the bottom: "+" adds papers or images, a
// review/research mode switch and the chat model picker, and the send button lives inside the box.
import { ActionIcon, Badge, Button, CloseButton, Group, Loader, Menu, ScrollArea, Select, Text, Textarea, Tooltip } from '@mantine/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api, apiBase } from '../../lib/api'
import { useStore } from '../../lib/store'
import { branchColors, KIND_ICON, relTime, shortId } from '../../lib/trajectory'
import type { ChatMsg, Job, Step } from '../../lib/types'
import { Icon } from '../../components/Icon'
import { AddPapersDialog } from '../../components/Dialogs'
import { JobCard } from '../../components/JobCard'
import { ModelPickerButton } from '../../components/ModelPicker'
import { StepBody } from './StepDetail'
import { TrajActions } from './TrajActions'

const TOOL_LABEL: Record<string, string> = {
  ui_select: 'selected on map', ui_focus: 'opened', ui_show_lineage: 'opened lineage', ui_set_view: 'switched view',
  ui_filter: 'filtered', ui_highlight_gap: 'highlighted gap', search_papers: 'searched papers', get_paper: 'read paper',
  lineage: 'traced lineage', similar: 'found similar', gap_matrix: 'read gap matrix', get_question: 'read question',
  get_answer: 'read answer', add_papers: 'added papers', remove_node: 'removed', save_opportunity: 'saved opportunity',
  run_analysis: 'started analysis', list_papers: 'listed papers', list_questions: 'listed questions', recent_changes: 'read recent changes'
}

function toolLabel(name: string): string {
  // pi tool names: research tools as-is, external MCP tools prefixed by server (neurips_…)
  const short = name.replace(/^mcp__[^_]+(?:-[^_]+)*__/, '')
  if (short.startsWith('neurips_')) return 'NeurIPS: ' + short.slice(8).replace(/_/g, ' ')
  return TOOL_LABEL[short] || short.replace(/_/g, ' ')
}

type FeedItem =
  | { kind: 'msg'; at: number; order: number; msg: ChatMsg }
  | { kind: 'step'; at: number; order: number; step: Step }
  | { kind: 'job'; at: number; order: number; job: Job }

export function ChatFeed() {
  const s = useStore()
  const [images, setImages] = useState<{ path: string; url: string }[]>([])
  const [drag, setDrag] = useState(false)
  const [addPapers, setAddPapers] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const draft = s.chat.draft
  const setDraft = (d: string) => useStore.setState((st) => ({ chat: { ...st.chat, draft: d } }))

  // Merge the conversation and the timeline by timestamp. Messages carry their own time; older
  // steps/jobs stay above the chat and new ones land after the messages they follow.
  const items = useMemo<FeedItem[]>(() => {
    const out: FeedItem[] = []
    const now = Date.now()
    s.chat.messages.forEach((m, i) => {
      const t = Date.parse(m.at || '')
      out.push({ kind: 'msg', at: Number.isNaN(t) ? now + i : t, order: i, msg: m })
    })
    s.trajectory?.steps.forEach((st, i) => {
      const t = Date.parse(st.at || '')
      out.push({ kind: 'step', at: Number.isNaN(t) ? 0 : t, order: 100000 + i, step: st })
    })
    Object.values(s.jobs).forEach((j, i) => {
      if (j.research && j.research !== s.slug) return
      out.push({ kind: 'job', at: (j.started || 0) * 1000, order: 200000 + i, job: j })
    })
    out.sort((a, b) => a.at - b.at || a.order - b.order)
    return out
  }, [s.chat.messages, s.trajectory, s.jobs, s.slug])

  useEffect(() => {
    viewport.current?.scrollTo({ top: viewport.current.scrollHeight })
  }, [items.length, s.chat.busy])

  const addImages = async (files: File[]) => {
    if (!s.slug) return
    for (const f of files.filter((f) => f.type.startsWith('image/'))) {
      const r = await api.upload<{ path: string }>(`/api/r/${s.slug}/attachments`, [f], 'file')
      setImages((xs) => [...xs, { path: r.path, url: URL.createObjectURL(f) }])
    }
  }

  const send = async () => {
    const text = draft.trim()
    if (!s.slug || (!text && !images.length) || s.chat.busy) return
    const context = s.uiContext()
    const at = new Date().toISOString()
    const user: ChatMsg = { role: 'user', text, at, images: images.map((i) => i.url), context }
    useStore.setState((st) => ({ chat: { ...st.chat, messages: [...st.chat.messages, user, { role: 'assistant', text: '', at, tools: [], pending: true }], busy: true, draft: '' } }))
    const r = await api.post<{ chat_id: string }>(`/api/r/${s.slug}/chat`, { chat_id: s.chat.id, text: text || 'What does this image show, and how does it relate to the papers here?', images: images.map((i) => i.path), context })
    useStore.setState((st) => ({ chat: { ...st.chat, id: r.chat_id } }))
    setImages([])
  }

  const stop = () => s.slug && s.chat.id && api.post(`/api/r/${s.slug}/chats/${s.chat.id}/stop`)
  const ctx = s.uiContext()
  const ctxLabel = ctx.focused?.label || (ctx.selection?.length ? `${ctx.selection.length} selected` : 'trajectory')
  const colors = useMemo(() => branchColors(s.trajectory), [s.trajectory])
  const last = items[items.length - 1]
  const lastMsg = last?.kind === 'msg' ? last.msg : undefined

  return (
    <div className="feed">
      <ScrollArea style={{ flex: 1, minHeight: 0 }} viewportRef={viewport}>
        <div className="feed-col">
          <div className="feed-items">
            {s.chat.messages.length === 0 && (
              <Text size="sm" c="dimmed" py="md">
                Ask about the papers in this research. The chat sees what you have open (pages, selection, focused paper) and can drive it:
                select papers, open a lineage, highlight a gap. Paste or drop figures and tables as images.
                <br /><br />Try: <i>“Which gaps here are worth a paper?”</i>, <i>“Show me the lineage of the selected paper”</i>, <i>“Which of these methods were never tested on ImageNet?”</i>
              </Text>
            )}
            {items.map((it, i) => {
              const isLast = i === items.length - 1
              return it.kind === 'msg' ? (
                <Message key={`m${i}`} m={it.msg} isLast={isLast && !s.chat.busy} />
              ) : it.kind === 'step' ? (
                <StepEvent key={`s${it.step.id}`} step={it.step} color={colors[it.step.branch]} />
              ) : (
                <JobCard key={`j${it.job.id}`} job={it.job} compact />
              )
            })}
            {/* Only right after the assistant's last reply: bare buttons to pick the next step. */}
            {!s.chat.busy && lastMsg?.role === 'assistant' && !lastMsg.pending && (
              <div className="feed-next-actions"><TrajActions /></div>
            )}
          </div>
        </div>
      </ScrollArea>
      <div className="feed-col" style={{ paddingTop: 0, paddingBottom: 12, flexShrink: 0 }}>
        <Group gap={6} mb={4} wrap="nowrap">
          <Tooltip label="Sent with your message so the chat knows what you're looking at">
            <Badge size="xs" variant="light" color="gray" tt="none" style={{ maxWidth: '100%' }}>context: {ctxLabel}</Badge>
          </Tooltip>
        </Group>
        <div className={`composer-box${drag ? ' drag' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); addImages([...e.dataTransfer.files]) }}>
          {images.length > 0 && (
            <Group gap={6} p="xs" pb={0}>
              {images.map((im) => (
                <div key={im.path} style={{ position: 'relative' }}>
                  <img className="thumb" src={im.url} />
                  <CloseButton size="xs" style={{ position: 'absolute', top: -6, right: -6, background: 'var(--pmr-surface)' }} onClick={() => setImages((xs) => xs.filter((x) => x !== im))} />
                </div>
              ))}
            </Group>
          )}
          <Textarea variant="unstyled" autosize minRows={2} maxRows={8} placeholder="Ask, or paste an image (⌘V)…" value={draft}
            style={{ padding: '8px 12px 0' }} className="composer-input"
            onChange={(e) => setDraft(e.currentTarget.value)}
            onPaste={(e) => {
              const files = [...e.clipboardData.files]
              if (files.some((f) => f.type.startsWith('image/'))) { e.preventDefault(); addImages(files) }
            }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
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
            {s.chat.busy ? (
              <ActionIcon size="lg" radius="md" variant="filled" color="red" onClick={stop} aria-label="Stop"><Icon name="stop" size={14} fill="currentColor" /></ActionIcon>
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

function Message({ m, isLast = false }: { m: ChatMsg; isLast?: boolean }) {
  const s = useStore()
  const [copied, setCopied] = useState(false)
  if (m.role === 'user') {
    return (
      <div className="chat-msg user">
        {m.text}
        {!!m.images?.length && (
          <Group gap={4} mt={4}>{m.images.map((u) => <img key={u} className="thumb" src={imgSrc(u)} />)}</Group>
        )}
      </div>
    )
  }
  const from = s.selectedStep ?? s.trajectory?.tip
  const copy = async () => {
    await navigator.clipboard.writeText(m.text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="chat-msg assistant">
      {!!m.tools?.length && (
        <Group gap={4} mb={4}>
          {m.tools.map((t) => (
            <Tooltip key={t.id} label={<pre style={{ margin: 0, fontSize: 11, maxWidth: 360, whiteSpace: 'pre-wrap' }}>{JSON.stringify(t.input, null, 1)}</pre>}>
              <Badge size="xs" variant="light" tt="none" color={t.is_error ? 'red' : t.name?.startsWith('ui_') || t.name?.includes('__ui_') ? 'indigo' : 'gray'}>
                {toolLabel(t.name || '')}
              </Badge>
            </Tooltip>
          ))}
        </Group>
      )}
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.text}</ReactMarkdown>
      {m.pending && !m.text && <Loader size="xs" type="dots" />}
      {m.error && <Text size="xs" c="red">{m.error}</Text>}
      {isLast && !!m.text && !m.pending ? (
        <Group gap={2} mt={4} wrap="nowrap">
          <Tooltip label={copied ? 'Copied' : 'Copy'}><ActionIcon size="xs" variant="subtle" color="gray" onClick={copy} aria-label="Copy"><Icon name={copied ? 'check' : 'copy'} size={13} /></ActionIcon></Tooltip>
          <Tooltip label="New branch from here"><ActionIcon size="xs" variant="subtle" color="gray" disabled={!from} onClick={() => s.openDialog({ kind: 'branch', from })} aria-label="New branch"><Icon name="branch" size={13} /></ActionIcon></Tooltip>
          <Tooltip label="Add a method from here"><ActionIcon size="xs" variant="subtle" color="gray" disabled={!from} onClick={() => s.openDialog({ kind: 'method', from })} aria-label="Add a method"><Icon name="method" size={13} /></ActionIcon></Tooltip>
          <Tooltip label="Ask a question from here"><ActionIcon size="xs" variant="subtle" color="gray" disabled={!from} onClick={() => s.openDialog({ kind: 'question', from })} aria-label="Ask a question"><Icon name="question" size={13} /></ActionIcon></Tooltip>
          <Tooltip label="Fork research from here"><ActionIcon size="xs" variant="subtle" color="gray" disabled={!from} onClick={() => s.openDialog({ kind: 'fork', from })} aria-label="Fork research"><Icon name="fork" size={13} /></ActionIcon></Tooltip>
          <div style={{ flex: 1 }} />
          {m.at && <Text size="xs" c="dimmed">{relTime(m.at)}</Text>}
        </Group>
      ) : m.at ? (
        <Text size="xs" c="dimmed" mt={2}>{relTime(m.at)}</Text>
      ) : null}
    </div>
  )
}
