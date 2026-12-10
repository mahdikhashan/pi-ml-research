// Settings → Tools: placeholder. The chat agent's research tools, read-only, until tool settings exist.
import { Alert, Badge, Group, Stack, Text } from '@mantine/core'
import { PageTitle, Section } from './common'

// Same names as agent/src/tools/research.ts and backend/python/pi_ml_research/mcp_server.py.
const TOOLS: { group: string; names: string[] }[] = [
  { group: 'Read the research', names: ['list_papers', 'recent_changes', 'search_papers', 'search_entities', 'get_paper', 'get_node', 'lineage', 'lineage_path', 'similar', 'gap_matrix', 'list_questions', 'get_question', 'get_answer', 'list_opportunities'] },
  { group: 'Change the research', names: ['add_papers', 'remove_node', 'restore_node', 'run_analysis', 'save_opportunity'] },
  { group: 'Drive the workspace', names: ['ui_set_view', 'ui_focus', 'ui_select', 'ui_show_lineage', 'ui_filter', 'ui_highlight_gap'] }
]

export function ToolsPanel() {
  return (
    <Stack gap="lg">
      <PageTitle>Tools</PageTitle>
      <Alert variant="light" color="gray" title="Coming soon">
        <Text size="sm">Tool configuration (turning tools on or off, approvals) is not available yet. For now the chat agent always has the tools below, plus the tools of the enabled MCP servers.</Text>
      </Alert>
      {TOOLS.map((t) => (
        <Section key={t.group} title={t.group}>
          <Group gap={6}>{t.names.map((n) => <Badge key={n} variant="default" tt="none" ff="monospace" fw={400}>{n}</Badge>)}</Group>
        </Section>
      ))}
    </Stack>
  )
}
