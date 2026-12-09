// Settings → Packages: pi packages shipped with the app, each a pi extension the pi service loads into the
// chat sessions and the pipeline subagents. Turning one on or off restarts the pi service on its next call.
import { Anchor, Divider, Group, Stack, Switch, Text } from '@mantine/core'
import { Fragment } from 'react'
import { openExternal } from '../../lib/updates'
import { useSettings } from '../../lib/settings'
import { PageTitle } from './common'

// Same ids and defaults as agent/src/packages.ts and pi_service.PACKAGE_DEFAULTS.
const PACKAGES: { id: string; name: string; version: string; on: boolean; description: string; note?: string; url: string; conflicts?: string[] }[] = [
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
  },
  {
    id: 'pi-web-access', name: 'pi-web-access', version: '0.48.0', on: true, conflicts: ['pi-web-search'],
    description: 'Web search, fetching pages and PDFs, GitHub repos and videos (web_search, fetch_content, source_check), so the chat and agents can read sources that are not on arXiv.',
    note: 'Some search backends need their own API key; the free ones work without.', url: 'https://pi.dev/packages/pi-web-access'
  },
  {
    id: '@getpipher/vision', name: '@getpipher/vision', version: '0.5.3', on: true,
    description: 'Images for text-only models: when the chosen model cannot see, pasted figures are described by a vision model; multimodal models get them directly.',
    url: 'https://pi.dev/packages/@getpipher/vision'
  },
  {
    id: 'pi-memory', name: 'pi-memory', version: '0.4.2', on: false,
    description: 'Long-term memory for the agent (memory_write, memory_search, …) with semantic search across notes, kept in the app\'s data folder.',
    url: 'https://pi.dev/packages/pi-memory'
  },
  {
    id: 'pi-sleep-agent', name: 'pi-sleep-agent', version: '0.8.23', on: false,
    description: 'A reviewable "sleep and dream" cycle that consolidates the agent\'s memory.',
    url: 'https://pi.dev/packages/pi-sleep-agent'
  },
  {
    id: '@quintinshaw/pi-dynamic-workflows', name: 'pi-dynamic-workflows', version: '3.15.3', on: false,
    description: 'Fan a task out across many subagents (workflow tool), with cost accounting and a deep-research workflow. Overlaps with the pipelines\' own subagents.',
    url: 'https://pi.dev/packages/@quintinshaw/pi-dynamic-workflows'
  },
  {
    id: 'pi-web-search', name: 'pi-web-search', version: '1.7.0', on: false, conflicts: ['pi-web-access'],
    description: 'Web search through the model provider\'s own search (Gemini, OpenAI, Anthropic, OpenCode Zen…), no separate search key.',
    note: 'Turning it on turns pi-web-access off: both add a web_search tool.', url: 'https://pi.dev/packages/pi-web-search'
  },
  {
    id: 'pi-mcp-adapter', name: 'pi-mcp-adapter', version: '7.0.1', on: false,
    description: 'pi\'s MCP adapter (mcp tool): MCP servers from pi\'s own MCP config, including HTTP/SSE servers.',
    note: 'The app already attaches the servers in Settings → MCP servers; turn this on only for servers configured for pi itself.', url: 'https://pi.dev/packages/pi-mcp-adapter'
  },
  {
    id: '@langchain/langsmith-pi-extension', name: 'LangSmith tracing', version: '0.2.1', on: false,
    description: 'Traces chats and agent runs to LangSmith.',
    note: 'Sends prompts, answers and tool calls to LangSmith; needs LANGSMITH_API_KEY in the environment.', url: 'https://pi.dev/packages/@langchain/langsmith-pi-extension'
  },
  {
    id: '@braintrust/pi-extension', name: 'Braintrust tracing', version: '2.4.1', on: false,
    description: 'Traces sessions, turns, model calls and tool calls to Braintrust.',
    note: 'Sends prompts, answers and tool calls to Braintrust; needs BRAINTRUST_API_KEY in the environment.', url: 'https://pi.dev/packages/@braintrust/pi-extension'
  },
  {
    id: 'pi-claude-bridge', name: 'pi-claude-bridge', version: '0.13.2', on: false,
    description: 'An alternative Claude Code provider through the Claude Agent SDK, next to the app\'s own claude-code provider.',
    note: 'Under evaluation: the app\'s own Claude Code provider stays the default.', url: 'https://pi.dev/packages/pi-claude-bridge'
  }
]

export function PackagesPanel() {
  const settings = useSettings((s) => s.settings)
  const save = useSettings((s) => s.saveSettings)
  if (!settings) return null
  const chosen = settings.pi_packages ?? {}
  return (
    <Stack gap="md">
      <PageTitle intro="pi packages that ship with the app, pinned and reviewed. Each one extends pi for the chat and every pipeline agent; turn any of them on or off. Changes apply from the next message or model call.">Packages</PageTitle>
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
                onChange={(e) => {
                  const on = e.currentTarget.checked
                  // Packages that add the same tools cannot both be on: turning one on turns the others off.
                  const off = on ? Object.fromEntries((p.conflicts ?? []).map((c) => [c, false])) : {}
                  void save({ pi_packages: { ...chosen, ...off, [p.id]: on } })
                }} />
            </Group>
          </Fragment>
        )
      })}
    </Stack>
  )
}
