import { ActionIcon, Badge, Button, Group, Indicator, Menu, Select, Text, Tooltip } from '@mantine/core'
import { useState } from 'react'
import { api } from '../lib/api'
import { needsAnalyse, useStore } from '../lib/store'
import { restartToUpdate, useUpdates } from '../lib/updates'
import { AddPapersDialog, NewResearchDialog } from './Dialogs'
import { SettingsDialog } from './Settings'
import { Icon } from './Icon'

export function TopBar() {
  const s = useStore()
  const [dlg, setDlg] = useState<'new' | 'papers' | 'settings' | null>(null)
  const updateReady = useUpdates((u) => u.state?.status === 'ready')
  const update = useUpdates((u) => u.state)
  const lastReady = useUpdates((u) => u.lastReady)
  // An update is on its way (found, downloading) or ready to install; a periodic re-check of the
  // prepared version must not make the chip flicker.
  const updateAvailable = !!update?.latest && (['available', 'downloading', 'ready'].includes(update.status) || (update.status === 'checking' && lastReady === update.latest))
  const settingsOpen = !!s.settingsSection || dlg === 'settings'
  const initialSection = (s.settingsSection as 'providers' | 'agent') ?? (updateReady ? 'general' : 'providers')
  const running = Object.values(s.jobs).filter((j) => j.status === 'running' || j.status === 'queued')
  const needs = needsAnalyse(s)
  const analysing = running.some((j) => j.kind.includes('analy'))
  const canAnalyse = !!s.slug && needs && !analysing
  // The trajectory actions start from the selected step, else from the tip (as in the chat's message actions).
  const from = s.selectedStep ?? s.trajectory?.tip
  const canBranch = !!s.slug && !!from
  return (
    <div className="topbar">
      <Group gap={6} wrap="nowrap" className="brand">
        <img src="./icon-256.png" alt="" width={22} height={22} style={{ display: 'block', borderRadius: 5 }} />
        <Text size="sm" fw={600} visibleFrom="md">pi-ml-research</Text>
      </Group>
      <Tooltip label={s.railPinned ? 'Close trajectory nav' : 'Trajectory nav'}>
        <ActionIcon variant={s.railPinned ? 'light' : 'subtle'} onClick={() => s.set({ railPinned: !s.railPinned })} aria-label="Toggle trajectory nav"><Icon name="panelLeft" /></ActionIcon>
      </Tooltip>
      <Select size="xs" w={220} placeholder="Research" value={s.slug} searchable allowDeselect={false}
        data={s.researches.map((r) => ({ value: r.slug, label: `${r.name} (${r.n_papers ?? 0})` }))}
        onChange={(v) => v && s.openResearch(v)} />
      <Menu position="bottom-start" offset={6} shadow="md" radius="md" width={240} withinPortal>
        <Menu.Target>
          <Button variant="default" h={34} px={9} aria-label="New…" title="New…" styles={{ label: { gap: 4 } }}><Icon name="add" /><Icon name="chevronDown" size={12} color="var(--pmr-muted)" /></Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item leftSection={<Icon name="research" size={16} />} onClick={() => setDlg('new')}>New research</Menu.Item>
          <Menu.Item leftSection={<Icon name="papers" size={16} />} disabled={!s.slug} onClick={() => setDlg('papers')}>Add papers…</Menu.Item>
          <Menu.Divider />
          <Menu.Item leftSection={<Icon name="branch" size={16} />} disabled={!canBranch} onClick={() => s.openDialog({ kind: 'branch', from })}>New branch</Menu.Item>
          <Menu.Item leftSection={<Icon name="question" size={16} />} disabled={!canBranch} onClick={() => s.openDialog({ kind: 'question', from })}>Ask a question</Menu.Item>
          <Menu.Item leftSection={<Icon name="method" size={16} />} disabled={!canBranch} onClick={() => s.openDialog({ kind: 'method', from })}>Add a method</Menu.Item>
          <Menu.Item leftSection={<Icon name="dataset" size={16} />} disabled={!canBranch} onClick={() => s.openDialog({ kind: 'dataset', from })}>Add a dataset</Menu.Item>
          <Menu.Item leftSection={<Icon name="eval" size={16} />} disabled={!canBranch} onClick={() => s.openDialog({ kind: 'eval', from })}>Add an eval</Menu.Item>
          <Menu.Divider />
          <Menu.Item leftSection={<Icon name="fork" size={16} />} disabled={!canBranch} onClick={() => s.openDialog({ kind: 'fork', from })}>Fork this research</Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <div style={{ flex: 1 }} />
      <Tooltip label={analysing ? 'Analysis running…' : needs ? 'Analyse — new papers or changes since the last analysis' : 'Analysis is up to date'}>
        <Indicator disabled={!canAnalyse} size={7} offset={4} color="indigo">
          <ActionIcon size="lg" variant={canAnalyse ? 'filled' : 'subtle'} disabled={!canAnalyse}
            onClick={() => s.slug && api.post(`/api/r/${s.slug}/analyze`)} aria-label="Analyse"><Icon name="analysis" /></ActionIcon>
        </Indicator>
      </Tooltip>
      <Tooltip label={s.pagesPinned ? 'Close pages panel' : 'Pages panel'}>
        <ActionIcon variant={s.pagesPinned ? 'light' : 'subtle'} onClick={() => s.set({ pagesPinned: !s.pagesPinned })} aria-label="Toggle pages panel"><Icon name="panelRight" /></ActionIcon>
      </Tooltip>
      <Tooltip label={updateReady ? 'Settings — an update is ready' : 'Settings'}>
        <Indicator disabled={!updateReady} size={7} offset={4} color="indigo">
          <ActionIcon variant="subtle" onClick={() => setDlg('settings')} aria-label="Settings"><Icon name="settings" /></ActionIcon>
        </Indicator>
      </Tooltip>
      {updateAvailable && update?.latest && (
        <Tooltip label={updateReady ? `Update available: v${update.latest.replace(/^v/, '')}. Click to restart and install` : `Update available: v${update.latest.replace(/^v/, '')}. Downloading… ${update.progress ?? 0}%`}>
          <ActionIcon radius="xl" size="lg" variant="light" color="teal" loading={!updateReady} disabled={!updateReady}
            onClick={() => void restartToUpdate()} aria-label="Update available">
            <Icon name="download" />
          </ActionIcon>
        </Tooltip>
      )}
      {!s.connected && <Tooltip label="Reconnecting"><Badge size="xs" variant="dot" color="gray">offline</Badge></Tooltip>}
      <NewResearchDialog opened={dlg === 'new'} onClose={() => setDlg(null)} />
      <AddPapersDialog opened={dlg === 'papers'} onClose={() => setDlg(null)} />
      <SettingsDialog opened={settingsOpen} onClose={() => { setDlg(null); s.set({ settingsSection: null }) }} initial={initialSection} />
    </div>
  )
}
