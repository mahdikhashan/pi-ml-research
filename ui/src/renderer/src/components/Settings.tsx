// Settings modal: Providers, Agent (models, pipeline, system prompts), General (version, updates, data),
// MCP servers, Tools and Appearance. Pages live in components/settings/.
import { Anchor, Button, Code, Group, Modal, NavLink, Progress, ScrollArea, Stack, Switch, Text, TextInput, SegmentedControl } from '@mantine/core'
import { useEffect, useState } from 'react'
import { api, type TelemetryState } from '../lib/api'
import { reportProblem } from '../lib/telemetry'
import { useSettings } from '../lib/settings'
import { downloadUpdate, openExternal, restartToUpdate, updateStatusText, updatesBridge, useUpdates } from '../lib/updates'
import { AgentPanel } from './settings/Agent'
import { AppearancePanel } from './settings/Appearance'
import { EnvironmentPanel } from './settings/Environment'
import { McpPanel } from './settings/Mcp'
import { ProvidersPanel } from './settings/Providers'
import { ToolsPanel } from './settings/Tools'
import { PackagesPanel } from './settings/Packages'
import { PageTitle } from './settings/common'
import { Icon, type IconName } from './Icon'

export type SettingsSection = 'providers' | 'agent' | 'general' | 'mcp' | 'tools' | 'packages' | 'environment' | 'appearance'

const NAV: { id: SettingsSection; label: string; icon: IconName }[] = [
  { id: 'providers', label: 'Providers', icon: 'providers' },
  { id: 'agent', label: 'Agent', icon: 'agent' },
  { id: 'general', label: 'General', icon: 'general' },
  { id: 'mcp', label: 'MCP servers', icon: 'mcp' },
  { id: 'tools', label: 'Tools', icon: 'tools' },
  { id: 'packages', label: 'Packages', icon: 'packages' },
  { id: 'environment', label: 'Environment', icon: 'sliders' },
  { id: 'appearance', label: 'Appearance', icon: 'appearance' }
]

export function SettingsDialog({ opened, onClose, initial = 'providers' }: { opened: boolean; onClose: () => void; initial?: SettingsSection }) {
  const [section, setSection] = useState<SettingsSection>(initial)
  const loadSettings = useSettings((s) => s.loadSettings)
  useEffect(() => {
    if (!opened) return
    setSection(initial)
    void loadSettings()
  }, [opened])
  return (
    <Modal opened={opened} onClose={onClose} title={<Text fw={600} size="lg">Settings</Text>} size="min(1100px, 92vw)"
      styles={{ body: { paddingBottom: 0 } }}>
      <Group align="stretch" wrap="nowrap" gap="lg" h="min(720px, 74vh)">
        <Stack gap={2} className="settings-nav">
          {NAV.map((n) => (
            <NavLink key={n.id} label={n.label} active={section === n.id} onClick={() => setSection(n.id)} variant="light" color="gray"
              leftSection={<Icon name={n.icon} style={{ opacity: 0.75 }} />} style={{ borderRadius: 6 }} />
          ))}
        </Stack>
        <ScrollArea style={{ flex: 1, minWidth: 0 }} offsetScrollbars type="auto">
          <div style={{ paddingBottom: 24, paddingRight: 8 }}>
            {section === 'providers' && <ProvidersPanel />}
            {section === 'agent' && <AgentPanel />}
            {section === 'general' && <GeneralPanel />}
            {section === 'mcp' && <McpPanel />}
            {section === 'tools' && <ToolsPanel />}
            {section === 'packages' && <PackagesPanel />}
            {section === 'environment' && <EnvironmentPanel />}
            {section === 'appearance' && <AppearancePanel />}
          </div>
        </ScrollArea>
      </Group>
    </Modal>
  )
}

function GeneralPanel() {
  const u = useUpdates((s) => s.state)
  const bridge = updatesBridge()
  const busy = u?.status === 'checking' || u?.status === 'available' || u?.status === 'downloading'
  return (
    <Stack gap="lg" maw={640}>
      <PageTitle>General</PageTitle>
      <div>
        <Text fw={600}>pi-ml-research</Text>
        <Text size="sm" c="dimmed">Version {u?.current ?? 'dev'}</Text>
      </div>
      {bridge && u && (
        <Stack gap={8}>
          <Text size="sm" fw={600}>Updates</Text>
          <Text size="sm" c={u.status === 'error' ? 'red' : u.status === 'disabled' ? 'dimmed' : undefined}>{updateStatusText(u)}</Text>
          {u.status === 'downloading' && <Progress value={u.progress ?? 0} size="sm" maw={360} />}
          {u.status !== 'disabled' && (
            <>
              <Group gap="xs">
                {u.status === 'ready' && <Button size="xs" onClick={restartToUpdate}>Restart</Button>}
                {u.status === 'available' && <Button size="xs" onClick={() => void downloadUpdate()}>Download {u.latest}</Button>}
                <Button size="xs" variant="default" loading={busy} onClick={() => bridge.check()}>Check for updates</Button>
                <Anchor size="sm" ml={4} onClick={() => openExternal(u.releaseNotesUrl)}>Release notes</Anchor>
              </Group>
              <div style={{ marginTop: 'var(--mantine-spacing-sm)' }}>
                <Text size="sm">Channel</Text>
                <SegmentedControl size="xs" mt={4} value={u.channel} onChange={(v) => void bridge.setChannel(v as 'stable' | 'canary')} aria-label="Update channel"
                  data={[{ value: 'stable', label: 'Stable' }, { value: 'canary', label: 'Canary' }]} />
                <Text size="xs" c="dimmed" mt={4}>{u.channel === 'canary' ? 'Early builds of what is coming next; they can break.' : 'Released versions. Coming from Canary, you stay on your build until a newer stable release.'}</Text>
              </div>
              <Switch mt="sm" checked={u.auto} onChange={(e) => bridge.setAuto(e.currentTarget.checked)} label="Check for updates automatically"
                description="Check at startup and every 24 hours. A new version is downloaded only when you choose to." />
            </>
          )}
        </Stack>
      )}
      <YourName />
      <DataFolder />
      <Diagnostics />
    </Stack>
  )
}

/** settings.user_name: the author of trajectory steps, comments and likes. Saved on blur / Enter. */
function YourName() {
  const settings = useSettings((s) => s.settings)
  const save = useSettings((s) => s.saveSettings)
  const [name, setName] = useState('')
  useEffect(() => {
    if (settings) setName(settings.user_name ?? 'you')
  }, [settings?.user_name])
  const commit = () => {
    const v = name.trim() || 'you'
    if (settings && v !== (settings.user_name ?? 'you')) void save({ user_name: v })
  }
  return (
    <Stack gap={6}>
      <Text size="sm" fw={600}>Your name</Text>
      <Text size="xs" c="dimmed">Shown as the author of steps, comments and likes in the research trajectory (Lineage).</Text>
      <TextInput size="xs" maw={320} value={name} disabled={!settings} placeholder="you" aria-label="Your name"
        onChange={(e) => setName(e.currentTarget.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
    </Stack>
  )
}

/** Sentry (issue #50): crash reports and usage events, plus a troubleshooting mode. Saved in the main
 *  process (telemetry.json); applies at the next start. */
function Diagnostics() {
  const bridge = window.pmr?.telemetry
  const [t, setT] = useState<TelemetryState | null>(null)
  const [note, setNote] = useState('')
  useEffect(() => {
    bridge?.get().then(setT, () => undefined)
  }, [])
  if (!bridge || !t) return null
  const change = async (patch: { enabled?: boolean; troubleshoot?: boolean }) => {
    const r = await bridge.set(patch)
    setT({ ...t, ...r })
  }
  const pending = t.available && (t.enabled !== t.running.active || (t.enabled && t.troubleshoot !== t.running.troubleshoot))
  return (
    <Stack gap={8}>
      <Text size="sm" fw={600}>Diagnostics</Text>
      {!t.available && <Text size="xs" c="dimmed">This build has no Sentry project configured, so nothing is sent.</Text>}
      <Switch checked={t.enabled} disabled={!t.available} onChange={(e) => void change({ enabled: e.currentTarget.checked })}
        label="Send crash reports and usage events"
        description="Crashes, errors, installs, updates, and which tasks and model calls succeed or fail (kind, model and duration, no research content). Sent to Sentry with an anonymous install id." />
      <Switch checked={t.enabled && t.troubleshoot} disabled={!t.available || !t.enabled} onChange={(e) => void change({ troubleshoot: e.currentTarget.checked })}
        label="Troubleshooting mode"
        description="Also sends full logs (app, backend and pi service), performance traces, profiles and a session replay of this window (typed text masked). Logs and replays can include research content and prompts. Turn on while you need help, then off." />
      {pending && (
        <Group gap="xs">
          <Text size="xs" c="orange">Applies after a restart.</Text>
          <Button size="compact-xs" variant="default" onClick={() => void bridge.relaunch()}>Restart now</Button>
        </Group>
      )}
      <Group gap="xs" wrap="nowrap">
        <Text size="xs" c="dimmed">Install id</Text>
        <Code fz={11}>{t.installId}</Code>
      </Group>
      <Group gap="xs">
        <Button size="xs" variant="default" disabled={!t.running.active}
          onClick={async () => setNote((await reportProblem()) ? '' : 'Diagnostics are off, so the report cannot be sent.')}>Report a problem</Button>
        {note && <Text size="xs" c="red">{note}</Text>}
      </Group>
    </Stack>
  )
}

function DataFolder() {
  const [dir, setDir] = useState<string | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    api.get<{ data_dir: string }>('/api/health').then((h) => setDir(h.data_dir), () => undefined)
  }, [])
  const open = window.pmr?.openDataFolder
  return (
    <Stack gap={6}>
      <Text size="sm" fw={600}>Data</Text>
      <Text size="xs" c="dimmed">Researches, the paper library, prompt overrides and settings.json live here.</Text>
      <Group gap="xs" wrap="nowrap">
        <Code fz={12} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dir ?? '…'}</Code>
        {open && <Button size="xs" variant="default" onClick={async () => setErr((await open()) || '')}>Open data folder</Button>}
      </Group>
      {err && <Text size="xs" c="red">{err}</Text>}
    </Stack>
  )
}
