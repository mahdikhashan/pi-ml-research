// Banner shown while the Explorer shows a read-only snapshot of an earlier step instead of the live research.
import { Button, Group, Loader, Popover, Stack, Text, TextInput } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useState } from 'react'
import { api } from '../../lib/api'
import { useStore } from '../../lib/store'
import { shortId, truncate } from '../../lib/trajectory'

export function PreviewBanner() {
  const preview = useStore((s) => s.preview)
  const t = useStore((s) => s.trajectory)
  const view = useStore((s) => s.view)
  const set = useStore((s) => s.set)
  const previewStep = useStore((s) => s.previewStep)
  const checkout = useStore((s) => s.checkout)
  const [name, setName] = useState('')
  const [open, setOpen] = useState(false)
  if (!preview) return null
  const heads = t?.branches.filter((b) => b.head === preview.step) ?? []
  const branchHere = async () => {
    const slug = useStore.getState().slug
    if (!slug || !name.trim()) return
    try {
      await api.post(`/api/r/${slug}/branches`, { name: name.trim(), from: preview.step, checkout: true })
      setOpen(false); setName('')
      await previewStep(null)
      await useStore.getState().refreshTrajectory()
    } catch (e) {
      notifications.show({ color: 'red', title: 'Could not create the branch', message: String((e as Error).message ?? e) })
    }
  }
  return (
    <div className="preview-banner" role="status">
      <Text size="xs" fw={600} style={{ flexShrink: 0 }}>Previewing step {shortId(preview.step)}</Text>
      <Text size="xs" truncate style={{ minWidth: 0 }} title={preview.title}>
        “{truncate(preview.title, 80)}” on <b>{preview.branch}</b> — read-only
        {!preview.loading && ` · ${preview.counts.papers} papers · ${preview.counts.methods} methods · ${preview.counts.questions} questions`}
      </Text>
      {preview.loading && <Loader size={12} />}
      <div style={{ flex: 1 }} />
      <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
        {view !== 'explorer' && <Button size="compact-xs" variant="default" onClick={() => set({ view: 'explorer' })}>Show in Explorer</Button>}
        {heads.length > 0 ? (
          heads.filter((b) => b.name !== t?.checked_out).slice(0, 1).map((b) => (
            <Button key={b.name} size="compact-xs" variant="light" onClick={() => checkout(b.name)}>Check out {b.name}</Button>
          ))
        ) : (
          <Popover opened={open} onChange={setOpen} position="bottom-end" withArrow shadow="md" trapFocus>
            <Popover.Target>
              <Button size="compact-xs" variant="light" onClick={() => setOpen((o) => !o)}>Check out as branch…</Button>
            </Popover.Target>
            <Popover.Dropdown>
              <Stack gap={6} w={240}>
                <Text size="xs">New branch from step {shortId(preview.step)}, checked out:</Text>
                <TextInput size="xs" placeholder="branch name" value={name} onChange={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && branchHere()} data-autofocus />
                <Button size="xs" onClick={branchHere} disabled={!name.trim()}>Create and check out</Button>
              </Stack>
            </Popover.Dropdown>
          </Popover>
        )}
        <Button size="compact-xs" variant="subtle" onClick={() => previewStep(null)}>Exit preview</Button>
      </Group>
    </div>
  )
}
