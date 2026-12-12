// Settings → Tools: the chat agent's research tools and the tools of the enabled MCP servers, each with a switch.
// A tool that is off is not offered to the agent from the next chat message.
import { Badge, Button, Group, Stack, Switch, Text } from '@mantine/core'
import { RESEARCH_TOOLS, useAgentTools } from '../../lib/tools'
import { Icon } from '../Icon'
import { PageTitle, Section } from './common'

export function ToolsPanel() {
  const t = useAgentTools()
  const mcpGroups = t.servers.filter((m) => m.enabled)
  return (
    <Stack gap="lg">
      <PageTitle intro="Turn tools off to keep the chat agent from using them. Changes apply to the next chat message. MCP servers are turned on or off under MCP servers.">Tools</PageTitle>
      {RESEARCH_TOOLS.map((g) => (
        <Section key={g.group} title={g.group}>
          <ToolList names={g.names} disabled={t.disabled} onChange={t.setTool} />
        </Section>
      ))}
      {mcpGroups.map((m) => {
        const names = t.mcp?.tool_names?.[m.name]
        return (
          <Section key={m.name} title={`MCP: ${m.name}`}>
            {names?.length ? <ToolList names={names} disabled={t.disabled} onChange={t.setTool} /> : (
              <Group gap="xs">
                <Text size="sm" c="dimmed">{t.mcp?.checked_at ? 'No tools reported.' : 'Tools show after the server has been started.'}</Text>
                <Button size="xs" variant="default" leftSection={<Icon name="refresh" size={14} />} loading={t.checking} onClick={t.check}>Check servers</Button>
              </Group>
            )}
          </Section>
        )
      })}
      {!mcpGroups.length && <Badge variant="light" color="gray" w="fit-content">No MCP server is on</Badge>}
    </Stack>
  )
}

export function ToolList({ names, disabled, onChange }: { names: string[]; disabled: Set<string>; onChange: (names: string[], on: boolean) => Promise<void> }) {
  const allOn = names.every((n) => !disabled.has(n))
  return (
    <Stack gap={4}>
      <Switch size="xs" label={<Text size="xs" c="dimmed">All</Text>} checked={allOn} onChange={(e) => void onChange(names, e.currentTarget.checked)} aria-label="Turn all of these on or off" />
      {names.map((n) => (
        <Switch key={n} size="xs" checked={!disabled.has(n)} onChange={(e) => void onChange([n], e.currentTarget.checked)}
          label={<Text size="sm" ff="monospace">{n}</Text>} />
      ))}
    </Stack>
  )
}
