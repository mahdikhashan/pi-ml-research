// Side chats: ask about a piece of a reply without adding to the main conversation. Opened from selected text in
// the chat; each is its own chat session over the same research, shown in the right panel.
import { ActionIcon, Button, Group, ScrollArea, Stack, Text, Textarea, Tooltip, UnstyledButton } from '@mantine/core'
import { useEffect, useState } from 'react'
import { Icon } from '../components/Icon'
import { api } from '../lib/api'
import { useFollowBottom } from '../lib/followBottom'
import { useStore } from '../lib/store'
import { relTime } from '../lib/trajectory'
import type { ChatMsg } from '../lib/types'
import { ChatTarget, Message, postMessage, Queued, steerMessage } from './trajectory/ChatFeed'

interface SideRow { id: string; title: string; updated: string; side?: { quote: string; from?: string } | null }

export function SideChatPage() {
  const slug = useStore((s) => s.slug)
  const side = useStore((s) => s.side)
  const [rows, setRows] = useState<SideRow[]>([])
  const [draft, setDraft] = useState('')
  const bottom = useFollowBottom(side?.id, side?.messages.filter((m) => m.role === 'user').length ?? 0, [side?.messages])
  useEffect(() => {
    if (!slug || side) return
    api.get<{ chats: SideRow[] }>(`/api/r/${slug}/chats`).then((r) => setRows(r.chats.filter((c) => c.side)), () => setRows([]))
  }, [slug, side])

  const open = async (row: SideRow) => {
    const h = await api.get<{ id: string; messages: ChatMsg[] }>(`/api/r/${slug}/chats/${row.id}`)
    useStore.setState({ side: { id: h.id, quote: row.side?.quote ?? '', from: row.side?.from, messages: h.messages, busy: false } })
  }
  if (!side) {
    return (
      <Stack gap="xs" p="md">
        <Text size="sm" c="dimmed">Select text in the chat and choose “Ask in side chat”. The main conversation is not touched.</Text>
        {rows.map((r) => (
          <UnstyledButton key={r.id} className="sidechat-row" onClick={() => void open(r)}>
            <Text size="sm" lineClamp={1}>{r.title}</Text>
            <Text size="xs" c="dimmed" lineClamp={2}>“{r.side?.quote}” · {relTime(r.updated)}</Text>
          </UnstyledButton>
        ))}
      </Stack>
    )
  }
  const send = async () => {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    if (side.busy) { if (!(await steerMessage(text, 'side'))) setDraft(text) }
    else await postMessage(text, [], {}, true, 'side')
  }
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Group gap="xs" px="md" pt="xs" wrap="nowrap" align="flex-start">
        <Text size="xs" c="dimmed" lineClamp={4} className="side-quote" style={{ flex: 1 }}>{side.quote}</Text>
        <Button size="compact-xs" variant="subtle" color="gray" onClick={() => useStore.setState({ side: null })}>All side chats</Button>
      </Group>
      <ScrollArea style={{ flex: 1 }} viewportRef={bottom.ref} viewportProps={{ onScroll: bottom.onScroll, onWheel: bottom.onWheel }}>
        <Stack gap={14} px="md" py="sm">
          <ChatTarget.Provider value="side">
            {side.messages.map((m, i) => <Message key={i} m={m} />)}
          </ChatTarget.Provider>
        </Stack>
      </ScrollArea>
      <div style={{ padding: '0 10px' }}><Queued chatId={side.id} /></div>
      <Group gap="xs" p="xs" wrap="nowrap" align="flex-end">
        <Textarea size="xs" style={{ flex: 1 }} autosize minRows={1} maxRows={6} autoFocus placeholder={side.busy ? 'Add to the reply being written…' : 'Ask about the selection…'} value={draft}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }} />
        {side.busy ? (
          <Tooltip label="Stop"><ActionIcon color="red" onClick={() => side.id && void api.post(`/api/r/${slug}/chats/${side.id}/stop`)} aria-label="Stop"><Icon name="stop" size={13} /></ActionIcon></Tooltip>
        ) : (
          <ActionIcon disabled={!draft.trim()} onClick={() => void send()} aria-label="Send"><Icon name="send" size={14} /></ActionIcon>
        )}
      </Group>
    </div>
  )
}
