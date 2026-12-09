import { ActionIcon, Badge, Button, Group, Indicator, Popover, ScrollArea, SegmentedControl, Select, Stack, Text, Tooltip } from '@mantine/core'
import { useState } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Job } from '../lib/types'
import { useUpdates } from '../lib/updates'
import { AddPapersDialog, NewResearchDialog } from './Dialogs'
import { SettingsDialog } from './Settings'
import { Icon } from './Icon'

export function TopBar({ onToggleChat }: { onToggleChat: () => void }) {
  const s = useStore()
  const [dlg, setDlg] = useState<'new' | 'add' | 'settings' | null>(null)
  const updateReady = useUpdates((u) => u.state?.status === 'ready')
  const jobs = Object.values(s.jobs).sort((a, b) => b.started - a.started)
  const running = jobs.filter((j) => j.status === 'running' || j.status === 'queued')
  return (
    <div className="topbar">
      <Group gap={6} wrap="nowrap" className="brand">
        <img src="./icon.svg" alt="" width={22} height={22} style={{ display: 'block' }} />
        <Text size="sm" fw={600} visibleFrom="md">pi-ml-research</Text>
      </Group>
      <Tooltip label={s.chat.open ? 'Hide chat' : 'Show chat'}>
        <ActionIcon variant={s.chat.open ? 'light' : 'subtle'} onClick={onToggleChat} aria-label="Toggle chat"><Icon name="chat" /></ActionIcon>
      </Tooltip>
      <Select size="xs" w={220} placeholder="Research" value={s.slug} searchable allowDeselect={false}
        data={s.researches.map((r) => ({ value: r.slug, label: `${r.name} (${r.n_papers ?? 0})` }))}
        onChange={(v) => v && s.openResearch(v)} />
      <Button size="xs" variant="default" onClick={() => setDlg('new')}>New research</Button>
      <Button size="xs" variant="default" disabled={!s.slug} onClick={() => setDlg('add')}>Add papers</Button>
      <div style={{ flex: 1 }} />
      {s.slug && (
        <SegmentedControl size="xs" value={s.view} onChange={(v) => s.set({ view: v as any })}
          data={[{ value: 'explorer', label: 'Explorer' }, { value: 'lineage', label: 'Lineage' }]} />
      )}
      <div style={{ flex: 1 }} />
      <Button size="xs" variant="light" disabled={!s.slug}
        onClick={() => s.slug && api.post(`/api/r/${s.slug}/analyze`)}>Analyse</Button>
      <Popover width={380} position="bottom-end" shadow="md">
        <Popover.Target>
          <Indicator disabled={!running.length} label={running.length} size={16} color="indigo">
            <Button size="xs" variant="subtle">Jobs</Button>
          </Indicator>
        </Popover.Target>
        <Popover.Dropdown p={0}>
          <ScrollArea.Autosize mah={420}>
            <Stack gap={0}>
              {jobs.length === 0 && <Text size="sm" c="dimmed" p="sm">No jobs yet.</Text>}
              {jobs.slice(0, 40).map((j) => <JobRow key={j.id} job={j} />)}
            </Stack>
          </ScrollArea.Autosize>
        </Popover.Dropdown>
      </Popover>
      <Tooltip label={updateReady ? 'Settings — an update is ready' : 'Settings'}>
        <Indicator disabled={!updateReady} size={7} offset={4} color="indigo">
          <ActionIcon variant="subtle" onClick={() => setDlg('settings')} aria-label="Settings"><Icon name="settings" /></ActionIcon>
        </Indicator>
      </Tooltip>
      <Tooltip label={s.connected ? 'Live' : 'Reconnecting'}><Badge size="xs" variant="dot" color={s.connected ? 'teal' : 'gray'}>{s.connected ? 'live' : 'offline'}</Badge></Tooltip>
      <NewResearchDialog opened={dlg === 'new'} onClose={() => setDlg(null)} />
      <AddPapersDialog opened={dlg === 'add'} onClose={() => setDlg(null)} />
      <SettingsDialog opened={dlg === 'settings'} onClose={() => setDlg(null)} initial={updateReady ? 'general' : 'providers'} />
    </div>
  )
}

function JobRow({ job }: { job: Job }) {
  const color = job.status === 'error' ? 'red' : job.status === 'done' ? 'teal' : 'indigo'
  const detail = job.detail?.message || job.detail?.title || (job.detail?.total ? `${job.detail.done}/${job.detail.total}` : '')
  return (
    <Group gap={8} p="xs" wrap="nowrap" style={{ borderBottom: '1px solid var(--pmr-border)' }}>
      <Badge size="xs" color={color} variant="light" w={64}>{job.status === 'running' ? job.step || 'running' : job.status}</Badge>
      <div style={{ minWidth: 0 }}>
        <Text size="xs" truncate>{job.label}</Text>
        {(detail || job.error) && <Text size="xs" c={job.error ? 'red' : 'dimmed'} truncate>{job.error || detail}</Text>}
        {!!job.calls?.length && (
          <Tooltip multiline w={320} openDelay={300} label={job.calls.map((c, i) => (
            <Text key={i} size="xs">{c.role} · {c.model} · {((c.duration_ms ?? 0) / 1000).toFixed(1)} s{c.cost_usd ? ` · $${c.cost_usd.toFixed(4)}` : ''}{(c.attempts ?? 1) > 1 ? ' · retried' : ''}{c.tool_calls ? ` · ${c.tool_calls} tool calls` : ''}{c.error ? ` · ${c.error}` : ''}</Text>
          ))}>
            <Text size="xs" c="dimmed" truncate style={{ cursor: 'default' }}>
              {job.calls.length} model call{job.calls.length === 1 ? '' : 's'} · {(job.calls.reduce((s, c) => s + (c.duration_ms ?? 0), 0) / 1000).toFixed(1)} s{job.calls.some((c) => c.error) ? ' · some failed' : ''}
            </Text>
          </Tooltip>
        )}
      </div>
    </Group>
  )
}
