import { ActionIcon, Badge, Button, CloseButton, Group, Loader, ScrollArea, Text, Textarea, Tooltip } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api, apiBase } from '../lib/api'
import { useStore } from '../lib/store'
import type { ChatMsg } from '../lib/types'
import { Icon } from './Icon'

const TOOL_LABEL: Record<string, string> = {
  ui_select: 'selected on map', ui_focus: 'opened', ui_show_lineage: 'opened lineage', ui_set_view: 'switched view',
  ui_filter: 'filtered', ui_highlight_gap: 'highlighted gap', search_papers: 'searched papers', get_paper: 'read paper',
  lineage: 'traced lineage', similar: 'found similar', gap_matrix: 'read gap matrix', get_question: 'read question',
  get_answer: 'read answer', add_papers: 'added papers', remove_node: 'removed', save_opportunity: 'saved opportunity',
  run_analysis: 'started analysis', list_papers: 'listed papers', list_questions: 'listed questions'
}

function toolLabel(name: string): string {
  // pi tool names: research tools as-is, external MCP tools prefixed by server (neurips_…)
  const short = name.replace(/^mcp__[^_]+(?:-[^_]+)*__/, '')
  if (short.startsWith('neurips_')) return 'NeurIPS: ' + short.slice(8).replace(/_/g, ' ')
  return TOOL_LABEL[short] || short.replace(/_/g, ' ')
}

export function ChatPanel({ onClose }: { onClose: () => void }) {
  const s = useStore()
  const [images, setImages] = useState<{ path: string; url: string }[]>([])
  const [drag, setDrag] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const draft = s.chat.draft
  const setDraft = (d: string) => useStore.setState((st) => ({ chat: { ...st.chat, draft: d } }))

  useEffect(() => {
    viewport.current?.scrollTo({ top: viewport.current.scrollHeight })
  }, [s.chat.messages])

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
    const user: ChatMsg = { role: 'user', text, images: images.map((i) => i.url), context }
    useStore.setState((st) => ({ chat: { ...st.chat, messages: [...st.chat.messages, user, { role: 'assistant', text: '', tools: [], pending: true }], busy: true, draft: '' } }))
    const r = await api.post<{ chat_id: string }>(`/api/r/${s.slug}/chat`, { chat_id: s.chat.id, text: text || 'What does this image show, and how does it relate to the papers here?', images: images.map((i) => i.path), context })
    useStore.setState((st) => ({ chat: { ...st.chat, id: r.chat_id } }))
    setImages([])
  }

  const newChat = () => useStore.setState((st) => ({ chat: { ...st.chat, id: null, messages: [], busy: false } }))
  const stop = () => s.slug && s.chat.id && api.post(`/api/r/${s.slug}/chats/${s.chat.id}/stop`)
  const ctx = s.uiContext()
  const ctxLabel = ctx.focused?.label || (ctx.selection?.length ? `${ctx.selection.length} selected` : ctx.view)

  return (
    <div className="panel">
      <Group justify="space-between" px="sm" h={40} style={{ borderBottom: '1px solid var(--pmr-border)' }} wrap="nowrap">
        <Text fw={600} size="sm">Chat</Text>
        <Group gap={4} wrap="nowrap">
          {s.chat.mcp && Object.entries(s.chat.mcp).map(([k, v]) => (
            <Tooltip key={k} label={`${k}: ${v}`}><Badge size="xs" variant="dot" color={v === 'connected' ? 'teal' : 'gray'}>{k}</Badge></Tooltip>
          ))}
          <Button size="compact-xs" variant="subtle" onClick={newChat}>New</Button>
          <CloseButton size="sm" onClick={onClose} aria-label="Close chat" />
        </Group>
      </Group>
      <ScrollArea style={{ flex: 1 }} viewportRef={viewport}>
        {s.chat.messages.length === 0 && (
          <Text size="sm" c="dimmed" p="md">
            Ask about the papers in this research. The chat sees what you see on the right (view, selection, focused paper) and can drive it: select papers, open a lineage, highlight a gap. Paste or drop figures and tables as images.
            <br /><br />Try: <i>“Which gaps here are worth a paper?”</i>, <i>“Show me the lineage of the selected paper”</i>, <i>“Which of these methods were never tested on ImageNet?”</i>
          </Text>
        )}
        {s.chat.messages.map((m, i) => <Message key={i} m={m} />)}
      </ScrollArea>
      <div className={`composer${drag ? ' drag' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); addImages([...e.dataTransfer.files]) }}>
        <Group gap={6} mb={6} wrap="nowrap">
          <Tooltip label="Sent with your message so the chat knows what you're looking at">
            <Badge size="xs" variant="light" color="gray" tt="none" style={{ maxWidth: '100%' }}>context: {ctxLabel}</Badge>
          </Tooltip>
        </Group>
        {images.length > 0 && (
          <Group gap={6} mb={6}>
            {images.map((im) => (
              <div key={im.path} style={{ position: 'relative' }}>
                <img className="thumb" src={im.url} />
                <CloseButton size="xs" style={{ position: 'absolute', top: -6, right: -6, background: 'var(--pmr-surface)' }} onClick={() => setImages((xs) => xs.filter((x) => x !== im))} />
              </div>
            ))}
          </Group>
        )}
        <Group align="flex-end" gap={6} wrap="nowrap">
          <Textarea style={{ flex: 1 }} autosize minRows={2} maxRows={8} placeholder="Ask, or paste an image (⌘V)…" value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
            onPaste={(e) => {
              const files = [...e.clipboardData.files]
              if (files.some((f) => f.type.startsWith('image/'))) { e.preventDefault(); addImages(files) }
            }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
          {s.chat.busy ? (
            <ActionIcon size="lg" variant="light" color="red" onClick={stop} aria-label="Stop"><Icon name="stop" size={14} fill="currentColor" /></ActionIcon>
          ) : (
            <ActionIcon size="lg" onClick={send} aria-label="Send"><Icon name="send" size={18} /></ActionIcon>
          )}
        </Group>
      </div>
    </div>
  )
}

function imgSrc(u: string): string {
  if (!u.startsWith('/')) return u
  return `${apiBase()}/api/r/${useStore.getState().slug}/attachments/${u.split('/').pop()}`
}

function Message({ m }: { m: ChatMsg }) {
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
  return (
    <div className="chat-msg">
      {!!m.tools?.length && (
        <Group gap={4} mb={6}>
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
    </div>
  )
}
