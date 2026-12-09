// Settings → Packages: pi packages shipped with the app, each a pi extension the pi service loads into the
// chat sessions and the pipeline subagents. Turning one on or off restarts the pi service on its next call.
import { Anchor, Divider, Group, Stack, Switch, Text } from '@mantine/core'
import { Fragment } from 'react'
import { openExternal } from '../../lib/updates'
import { useSettings } from '../../lib/settings'
import { PageTitle } from './common'

// Same ids and defaults as agent/src/packages.ts and pi_service.PACKAGE_DEFAULTS.
const PACKAGES: { id: string; name: string; version: string; on: boolean; description: string; note?: string; url: string }[] = [
  {
    id: 'billion-context',
    name: 'billion-context',
    version: '0.1.219',
    on: true,
    description: 'Context compression: the model folds old parts of a long conversation into summaries and restores them when it needs the details, so long runs use fewer tokens and fit small context windows.',
    note: 'Applies to the chat and the pipeline agents on API providers (Kimi, Anthropic, OpenAI…); Claude Code models run through the Claude CLI, which it cannot compress. Runs a local proxy on 127.0.0.1; self-update and downloads are off in the app.',
    url: 'https://pi.dev/packages/billion-context'
  },
  {
    id: 'opencode-pi',
    name: 'opencode-pi',
    version: '1.6.0',
    on: true,
    description: 'OpenCode models through the local OpenCode CLI, including its free ones (Big Pickle, DeepSeek, GLM, Nemotron, …), without an OpenCode login or API key. Pick "OpenCode (CLI)" as the provider for the chat or any pipeline role in Settings → Agent.',
    note: 'Needs the OpenCode CLI (https://opencode.ai) installed; models are discovered from `opencode models`. Runs `opencode serve` on 127.0.0.1.',
    url: 'https://pi.dev/packages/opencode-pi'
  }
]

export function PackagesPanel() {
  const settings = useSettings((s) => s.settings)
  const save = useSettings((s) => s.saveSettings)
  if (!settings) return null
  const chosen = settings.pi_packages ?? {}
  return (
    <Stack gap="md">
      <PageTitle intro="pi packages that ship with the app. Each one extends pi for the chat and every pipeline agent. Changes apply from the next message or model call.">Packages</PageTitle>
      <Divider />
      {PACKAGES.map((p, i) => {
        const on = chosen[p.id] ?? p.on
        return (
          <Fragment key={p.id}>
            {i > 0 && <Divider />}
            <Group justify="space-between" align="flex-start" wrap="nowrap" gap="md">
              <Stack gap={2} style={{ minWidth: 0 }}>
                <Text size="sm" fw={500}>{p.name}</Text>
                <Text size="xs" ff="monospace" c="dimmed">{on ? 'Enabled' : 'Disabled'} · v{p.version}</Text>
                <Text size="xs" c="dimmed" mt={4}>{p.description}</Text>
                {p.note && <Text size="xs" c="dimmed">{p.note} <Anchor size="xs" onClick={() => openExternal(p.url)}>Package page</Anchor></Text>}
              </Stack>
              <Switch checked={on} aria-label={`${on ? 'Disable' : 'Enable'} ${p.name}`}
                onChange={(e) => void save({ pi_packages: { ...chosen, [p.id]: e.currentTarget.checked } })} />
            </Group>
          </Fragment>
        )
      })}
    </Stack>
  )
}
