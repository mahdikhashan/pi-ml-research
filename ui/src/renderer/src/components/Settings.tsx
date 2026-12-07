// Settings modal: General (version, updates) and Prompts (the prompt fragments editor).
import { Anchor, Button, Group, Modal, NavLink, Progress, Stack, Switch, Text } from '@mantine/core'
import { useState } from 'react'
import { openExternal, restartToUpdate, updateStatusText, updatesBridge, useUpdates } from '../lib/updates'
import { PromptsPanel } from './Dialogs'

type Section = 'general' | 'prompts'

export function SettingsDialog({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const [section, setSection] = useState<Section>('general')
  return (
    <Modal opened={opened} onClose={onClose} title="Settings" size="90%">
      <Group align="flex-start" wrap="nowrap" gap="lg" mih={540}>
        <Stack gap={2} w={170} style={{ flexShrink: 0 }}>
          <NavLink label="General" active={section === 'general'} onClick={() => setSection('general')} />
          <NavLink label="Prompts" active={section === 'prompts'} onClick={() => setSection('prompts')} />
        </Stack>
        <div style={{ flex: 1, minWidth: 0 }}>{section === 'general' ? <GeneralPanel /> : <PromptsPanel />}</div>
      </Group>
    </Modal>
  )
}

function GeneralPanel() {
  const u = useUpdates((s) => s.state)
  const bridge = updatesBridge()
  const busy = u?.status === 'checking' || u?.status === 'available' || u?.status === 'downloading'
  return (
    <Stack gap="lg" maw={600}>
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
                <Button size="xs" variant="default" loading={busy} onClick={() => bridge.check()}>Check for updates</Button>
                <Anchor size="sm" ml={4} onClick={() => openExternal(u.releaseNotesUrl)}>Release notes</Anchor>
              </Group>
              <Switch mt="sm" checked={u.auto} onChange={(e) => bridge.setAuto(e.currentTarget.checked)} label="Automatic updates"
                description="Check at startup and every 24 hours. Turning this off does not stop updates already in progress or ready to install." />
            </>
          )}
        </Stack>
      )}
    </Stack>
  )
}
