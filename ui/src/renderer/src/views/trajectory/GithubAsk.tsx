// The chat prepared a GitHub sync: what it would publish, and the button that pushes it. Nothing leaves the machine
// until the researcher presses it.
import { Anchor, Button, Paper, Stack, Text } from '@mantine/core'
import { useState } from 'react'
import { api } from '../../lib/api'
import { useStore } from '../../lib/store'
import type { ChatPart } from '../../lib/types'

export interface Sync { call: string; repo: string; branches: string[]; tags: string[]; files: string[] }

/** The sync a tool call of this reply prepared, if it did. */
export function syncOf(parts: ChatPart[]): Sync | null {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]
    if (p.kind !== 'tool' || !p.name.endsWith('github_sync_preview') || !p.output) continue
    try {
      const out = JSON.parse(p.output)
      if (out.repo) return { call: p.id, ...out }
    } catch {
      continue // an error message
    }
  }
  return null
}

export function GithubAsk({ sync, open }: {
  sync: Sync
  /** Still the last reply: an older one is shown, not asked. */
  open: boolean
}) {
  const slug = useStore((s) => s.slug)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ url: string; repo: string; changed: string[]; tags: string[] } | null>(null)
  const [error, setError] = useState('')
  const push = async () => {
    setBusy(true); setError('')
    try {
      setDone(await api.post(`/api/r/${slug}/github/sync`, {}))
    } catch (e) {
      setError(String((e as Error)?.message ?? e).slice(0, 400))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Paper withBorder radius="md" p="sm" mt={8}>
      <Stack gap={4} align="flex-start">
        <Text size="sm" fw={600}>GitHub sync · private repository {sync.repo}</Text>
        <Text size="xs">Branches: {sync.branches.join(', ')}</Text>
        <Text size="xs">Tags: {sync.tags.join(', ') || 'none'}</Text>
        <Text size="xs" c="dimmed">Files: {sync.files.join(', ')}. No PDFs, chats or keys.</Text>
        {done ? (
          <Text size="xs">Pushed to <Anchor href={done.url} target="_blank">{done.repo}</Anchor>: {done.changed.length} branches updated, {done.tags.length} new tags.</Text>
        ) : open && <Button size="xs" mt={4} loading={busy} onClick={() => void push()}>Push to GitHub</Button>}
        {error && <Text size="xs" c="red">{error}</Text>}
      </Stack>
    </Paper>
  )
}
