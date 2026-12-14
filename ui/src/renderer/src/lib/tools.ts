// Which tools the chat agent has: its own research tools, and the tools of the enabled MCP servers.
// Shared by the side panel and Settings → Tools. A tool the researcher turns off goes in the
// `disabled_tools` setting, which applies from the next chat message.
import { useEffect, useState } from 'react'
import { api } from './api'
import { useSettings, type McpServer } from './settings'

// Same names as agent/src/tools/research.ts and backend/python/pi_ml_research/mcp_server.py.
export const RESEARCH_TOOLS: { group: string; names: string[] }[] = [
  { group: 'Read the research', names: ['list_papers', 'recent_changes', 'search_papers', 'search_entities', 'get_paper', 'get_node', 'lineage', 'lineage_path', 'similar', 'gap_matrix', 'list_questions', 'get_question', 'get_answer', 'list_opportunities'] },
  { group: 'Change the research', names: ['add_papers', 'run_analysis', 'save_opportunity'] },
  { group: 'Second opinion', names: ['ask_judge'] },
  { group: 'Auto model', names: ['use_stronger_model'] },
  { group: 'Propose changes (you approve them)', names: ['list_branches', 'propose_branch', 'propose_question', 'propose_method', 'propose_dataset', 'propose_eval', 'propose_fork', 'propose_merge', 'propose_switch', 'propose_edit', 'propose_delete', 'propose_restore'] },
  { group: 'PDFs', names: ['read_pdf', 'highlight_text', 'list_highlights', 'remove_highlight', 'read_pdf_layout', 'paper_review_start', 'paper_review_answer', 'procedure_start', 'procedure_answer', 'create_branch', 'checkout_branch', 'write_code', 'list_code', 'read_code', 'edit_code', 'delete_code', 'read', 'github_sync_preview'] },
  { group: 'Citations', names: ['list_citations', 'add_citation', 'remove_citation', 'build_citations'] },
  { group: 'Search the literature corpus', names: ['corpus_search_papers', 'corpus_search_by_method', 'corpus_search_by_problem', 'corpus_search_by_dataset', 'corpus_search_by_architecture', 'corpus_search_by_contribution', 'corpus_find_similar_papers', 'corpus_find_foundational_work', 'corpus_find_recent_work', 'corpus_compare_methods'] },
  { group: 'Use switched-off MCP servers', names: ['mcp_turn_on', 'mcp_call', 'mcp_turn_off'] },
  { group: 'Drive the workspace', names: ['ui_set_view', 'ui_focus', 'ui_select', 'ui_show_lineage', 'ui_filter', 'ui_highlight_gap', 'ui_show_map', 'ui_open_pdf', 'ui_open_file'] }
]

export interface McpStatus { status: Record<string, string>; tools?: Record<string, number>; tool_names?: Record<string, string[]>; checked_at: string | null }

/** Tool and server switches, with what the agent last reported about each server. */
export function useAgentTools() {
  const settings = useSettings((s) => s.settings)
  const loadSettings = useSettings((s) => s.loadSettings)
  const saveSettings = useSettings((s) => s.saveSettings)
  const [mcp, setMcp] = useState<McpStatus | null>(null)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    if (!settings) void loadSettings()
    api.get<McpStatus>('/api/agent/mcp-status').then(setMcp, () => undefined)
  }, [])
  const servers: McpServer[] = settings?.mcp_servers ?? []
  const disabled = new Set(settings?.disabled_tools ?? [])
  const setTool = (names: string[], on: boolean) => {
    const next = new Set(disabled)
    for (const n of names) on ? next.delete(n) : next.add(n)
    return saveSettings({ disabled_tools: [...next].sort() })
  }
  const setServer = (name: string, on: boolean) => saveSettings({ mcp_servers: servers.map((m) => (m.name === name ? { ...m, enabled: on } : m)) })
  /** Starts the enabled servers to learn their tool names. */
  const check = async () => {
    setChecking(true)
    try { setMcp(await api.post<McpStatus>('/api/agent/mcp-check')) } finally { setChecking(false) }
  }
  return { loaded: !!settings, servers, disabled, setTool, setServer, mcp, check, checking }
}
