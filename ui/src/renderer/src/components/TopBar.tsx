import { ActionIcon, Button, Menu, Select, Tooltip } from '@mantine/core'
import { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../lib/store'
import { downloadUpdate, restartToUpdate, useUpdates } from '../lib/updates'
import { AddPapersDialog, NewResearchDialog } from './Dialogs'
import { SettingsDialog } from './Settings'
import { AnalyseInbox } from './AnalyseInbox'
import { Icon } from './Icon'

export function TopBar() {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ openDialog: st.openDialog, openResearch: st.openResearch, pagesPinned: st.pagesPinned, railPinned: st.railPinned, researches: st.researches, selectedStep: st.selectedStep, set: st.set, settingsOpen: st.settingsOpen, settingsSection: st.settingsSection, slug: st.slug, trajectory: st.trajectory })))
  const [dlg, setDlg] = useState<'new' | 'papers' | null>(null)
  const updateReady = useUpdates((u) => u.state?.status === 'ready')
  const update = useUpdates((u) => u.state)
  const lastReady = useUpdates((u) => u.lastReady)
  // An update is on its way (found, downloading) or ready to install; a periodic re-check of the
  // prepared version must not make the chip flicker.
  const updateAvailable = !!update?.latest && (['available', 'downloading', 'ready'].includes(update.status) || (update.status === 'checking' && lastReady === update.latest))
  const settingsOpen = !!s.settingsSection || s.settingsOpen
  // ⌘, opens Settings from anywhere (the button lives at the bottom of the side panel, which may be closed).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === ',') { e.preventDefault(); useStore.getState().set({ settingsOpen: true }) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const initialSection = (s.settingsSection as 'providers' | 'agent') ?? (updateReady ? 'general' : 'providers')
  // The trajectory actions start from the selected step, else from the tip (as in the chat's message actions).
  const from = s.selectedStep ?? s.trajectory?.tip
  const canBranch = !!s.slug && !!from
  return (
    <div className="topbar">
      <Tooltip label={s.railPinned ? 'Close trajectory nav' : 'Trajectory nav'}>
        <ActionIcon variant={s.railPinned ? 'light' : 'subtle'} onClick={() => s.set({ railPinned: !s.railPinned })} aria-label="Toggle trajectory nav"><Icon name="panelLeft" /></ActionIcon>
      </Tooltip>
      <Select size="xs" w={220} placeholder="Research" value={s.slug} searchable allowDeselect={false}
        data={s.researches.map((r) => ({ value: r.slug, label: `${r.name} (${r.n_papers ?? 0})` }))}
        onChange={(v) => v && s.openResearch(v)} />
      <Menu position="bottom-start" offset={6} shadow="md" radius="md" width={240} withinPortal>
        <Menu.Target>
          <Button variant="default" size="xs" px={9} aria-label="New…" title="New…" styles={{ label: { gap: 4 } }}><Icon name="add" /><Icon name="chevronDown" size={12} color="var(--pmr-muted)" /></Button>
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
      <AnalyseInbox />
      <Tooltip label={s.pagesPinned ? 'Close pages panel' : 'Pages panel'}>
        <ActionIcon variant={s.pagesPinned ? 'light' : 'subtle'} onClick={() => s.set({ pagesPinned: !s.pagesPinned })} aria-label="Toggle pages panel"><Icon name="panelRight" /></ActionIcon>
      </Tooltip>
      {updateAvailable && update?.latest && (
        <Tooltip label={`Update available: v${update.latest.replace(/^v/, '')}. ${updateReady ? 'Click to restart and install' : update.status === 'downloading' ? `Downloading… ${update.progress ?? 0}%` : 'Click to download'}`}>
          <ActionIcon radius="xl" size="lg" variant="light" color="teal" loading={update.status === 'downloading'} disabled={update.status === 'downloading'}
            onClick={() => void (updateReady ? restartToUpdate() : downloadUpdate())} aria-label="Update available">
            <Icon name="download" />
          </ActionIcon>
        </Tooltip>
      )}
      <NewResearchDialog opened={dlg === 'new'} onClose={() => setDlg(null)} />
      <AddPapersDialog opened={dlg === 'papers'} onClose={() => setDlg(null)} />
      <SettingsDialog opened={settingsOpen} onClose={() => s.set({ settingsSection: null, settingsOpen: false })} initial={initialSection} />
    </div>
  )
}
