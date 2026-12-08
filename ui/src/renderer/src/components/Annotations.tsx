// Comments and likes on a branch, step, question or opportunity (GET/POST/DELETE annotations).
// Annotations live in the ledger but do not change the research's state.
import { ActionIcon, Button, Group, Stack, Text, Textarea, Tooltip } from '@mantine/core'
import { useEffect, useState } from 'react'
import { api, enc } from '../lib/api'
import { useSettings, userName } from '../lib/settings'
import { useStore } from '../lib/store'
import { relTime } from '../lib/trajectory'
import type { Annotation, AnnotationTargetType } from '../lib/types'
import { Icon } from './Icon'

export function useAnnotations(type: AnnotationTargetType, id: string | null) {
  const slug = useStore((s) => s.slug)
  // Refetch when the trajectory changes: the backend publishes a trajectory event after each annotation.
  const t = useStore((s) => s.trajectory)
  const [items, setItems] = useState<Annotation[] | null>(null)
  const [error, setError] = useState('')
  const load = async () => {
    if (!slug || !id) return setItems(null)
    try {
      setItems(await api.get<Annotation[]>(`/api/r/${slug}/annotations?target_type=${type}&target_id=${enc(id)}`))
      setError('')
    } catch (e) {
      setItems([])
      setError(String((e as Error)?.message ?? e))
    }
  }
  useEffect(() => {
    if (!useSettings.getState().settings) void useSettings.getState().loadSettings().catch(() => undefined)
  }, [])
  useEffect(() => { void load() }, [slug, type, id, t])
  const add = async (kind: 'comment' | 'like', text?: string) => {
    if (!slug || !id) return
    await api.post(`/api/r/${slug}/annotations`, { target: { type, id }, kind, ...(text ? { text } : {}) })
    await load()
  }
  const remove = async (aid: string) => {
    if (!slug) return
    await api.del(`/api/r/${slug}/annotations/${enc(aid)}`)
    await load()
  }
  return { items, error, add, remove, reload: load }
}

/** Like button + comment count; `expanded` shows the comment thread and the composer. */
export function Annotations({ type, id, compact = false }: { type: AnnotationTargetType; id: string; compact?: boolean }) {
  const { items, error, add, remove } = useAnnotations(type, id)
  const [open, setOpen] = useState(!compact)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const me = userName()
  const likes = (items ?? []).filter((a) => a.kind === 'like')
  const comments = (items ?? []).filter((a) => a.kind === 'comment').sort((a, b) => a.at.localeCompare(b.at))
  const mine = likes.find((a) => a.author === me)
  const toggleLike = async () => {
    setBusy(true)
    try { await (mine ? remove(mine.id) : add('like')) } finally { setBusy(false) }
  }
  const send = async () => {
    if (!text.trim()) return
    setBusy(true)
    try { await add('comment', text.trim()); setText('') } finally { setBusy(false) }
  }
  return (
    <Stack gap={6}>
      <Group gap={6}>
        <Tooltip label={likes.length ? `Liked by ${[...new Set(likes.map((l) => l.author))].join(', ')}` : 'Like'}>
          <Button size="compact-xs" variant={mine ? 'light' : 'default'} color={mine ? 'yellow' : 'gray'} onClick={toggleLike} disabled={busy || items === null}
            leftSection={<Icon name="like" size={13} fill={mine ? 'currentColor' : 'none'} />} aria-label={mine ? 'Unlike' : 'Like'}>{likes.length}</Button>
        </Tooltip>
        <Button size="compact-xs" variant={open ? 'light' : 'default'} color="gray" onClick={() => setOpen(!open)}
          leftSection={<Icon name="comment" size={13} />} aria-label="Comments">{comments.length}</Button>
        {error && <Text size="xs" c="dimmed" truncate maw={260} title={error}>Annotations unavailable</Text>}
      </Group>
      {open && (
        <Stack gap={6}>
          {comments.map((c) => (
            <div key={c.id} className="comment">
              <Group gap={6} justify="space-between" wrap="nowrap">
                <Text size="xs"><b>{c.author}</b> <Text span size="xs" c="dimmed">{relTime(c.at)}</Text></Text>
                {c.author === me && (
                  <Tooltip label="Delete comment">
                    <ActionIcon size="xs" variant="subtle" color="gray" onClick={() => remove(c.id)} aria-label="Delete comment"><Icon name="close" size={12} /></ActionIcon>
                  </Tooltip>
                )}
              </Group>
              <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{c.text}</Text>
            </div>
          ))}
          <Group gap={6} align="flex-end" wrap="nowrap">
            <Textarea size="xs" style={{ flex: 1 }} autosize minRows={1} maxRows={5} placeholder={`Comment as ${me}…`} value={text}
              onChange={(e) => setText(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send() }} />
            <Button size="xs" variant="default" onClick={send} disabled={!text.trim() || busy}>Comment</Button>
          </Group>
        </Stack>
      )}
    </Stack>
  )
}

/** Small inline counts (★ n 💬 n) for list rows. */
export function AnnotationCounts({ likes, comments }: { likes: number; comments: number }) {
  if (!likes && !comments) return null
  return (
    <span className="icon-counts">
      {likes > 0 && <span><Icon name="like" size={11} />{likes}</span>}
      {comments > 0 && <span><Icon name="comment" size={11} />{comments}</span>}
    </span>
  )
}
