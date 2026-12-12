// The trajectory navigation shown in the left rail (opened from the TopBar): filter, then Branches
// (✓ checked out, ahead↑/behind↓ of main) and, only when there is something in them, Forks and the
// question (q/), method (m/), dataset (d/) and eval (e/) branches. Under Others: the chat's MCP servers
// and tools, each with a switch. Click selects the branch head; double-click checks out; right-click
// opens the branch menu.
import { api, enc } from '../../lib/api'
import { ActionIcon, Indicator, ScrollArea, Switch, Text, TextInput } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useState } from 'react'
import { AnnotationCounts } from '../../components/Annotations'
import { Icon } from '../../components/Icon'
import { useStore } from '../../lib/store'
import { useUpdates } from '../../lib/updates'
import { RESEARCH_TOOLS, useAgentTools } from '../../lib/tools'
import { BRANCH_ICON, branchColors, shortId } from '../../lib/trajectory'
import type { Branch } from '../../lib/types'

function Section({ title, count, children, initial = true }: { title: string; count?: number; children: React.ReactNode; initial?: boolean }) {
  const [open, setOpen] = useState(initial)
  return (
    <div className="side-section">
      <button className="side-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} className="chev" />{title}{count != null && <span className="side-count">{count}</span>}
      </button>
      {open && children}
    </div>
  )
}

function ToolGroup({ title, names, disabled, onChange }: { title: string; names: string[]; disabled: Set<string>; onChange: (names: string[], on: boolean) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const on = names.filter((n) => !disabled.has(n)).length
  return (
    <>
      <div className="side-row" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="side-check"><Icon name={open ? 'chevronDown' : 'chevronRight'} size={11} /></span>
        <span className="side-name">{title}</span>
        <span className="side-ab">{on}/{names.length}</span>
        <Switch size="xs" checked={on > 0} onClick={(e) => e.stopPropagation()} onChange={(e) => void onChange(names, e.currentTarget.checked)} aria-label={`${title}: all tools`} />
      </div>
      {open && names.map((n) => (
        <div key={n} className="side-row side-tool" title={n}>
          <span className="side-name" style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>{n}</span>
          <Switch size="xs" checked={!disabled.has(n)} onChange={(e) => void onChange([n], e.currentTarget.checked)} aria-label={n} />
        </div>
      ))}
    </>
  )
}

/** MCP servers and the chat's tools, each with a switch (same settings as Settings → MCP servers and Tools). */
function Others() {
  const t = useAgentTools()
  if (!t.loaded) return null
  const enabled = t.servers.filter((m) => m.enabled)
  return (
    <div className="side-others">
      <Text size="xs" c="dimmed" px={10} pt={6} pb={2} tt="uppercase" fw={600} style={{ letterSpacing: 0.4 }}>Others</Text>
      <Section title="MCP servers" count={t.servers.length} initial={false}>
        {t.servers.map((m) => {
          const s = t.mcp?.status?.[m.name]
          return (
            <div key={m.name} className="side-row side-tool" title={m.enabled ? `${m.name}: ${s ?? 'not started yet'}` : `${m.name}: off`}>
              <span className="side-icon" style={{ color: !m.enabled ? undefined : s === 'connected' ? 'var(--mantine-color-teal-6)' : s === 'failed' ? 'var(--mantine-color-red-6)' : undefined }}><Icon name="mcp" size={13} /></span>
              <span className="side-name" style={{ color: m.enabled ? undefined : 'var(--pmr-muted)' }}>{m.name}</span>
              <Switch size="xs" checked={m.enabled} onChange={(e) => void t.setServer(m.name, e.currentTarget.checked)} aria-label={`Enable ${m.name}`} />
            </div>
          )
        })}
        {!t.servers.length && <Text size="xs" c="dimmed" px={28} py={4}>No MCP servers. Add one in Settings.</Text>}
      </Section>
      <Section title="Tools" initial={false}>
        {RESEARCH_TOOLS.map((g) => <ToolGroup key={g.group} title={g.group} names={g.names} disabled={t.disabled} onChange={t.setTool} />)}
        {enabled.map((m) => {
          const names = t.mcp?.tool_names?.[m.name]
          return names?.length ? <ToolGroup key={m.name} title={`MCP: ${m.name}`} names={names} disabled={t.disabled} onChange={t.setTool} /> : null
        })}
        {enabled.length > 0 && !enabled.some((m) => t.mcp?.tool_names?.[m.name]?.length) && (
          <Text size="xs" c="dimmed" px={28} py={4}>MCP tools show once the servers have started (chat, or Settings → MCP servers → Check servers).</Text>
        )}
      </Section>
    </div>
  )
}

/** Settings, at the bottom of the panel. A dot shows when an update is ready to install. */
function SettingsFooter() {
  const updateReady = useUpdates((u) => u.state?.status === 'ready')
  return (
    <div className="side-footer">
      <button className="side-foot-btn" onClick={() => useStore.getState().set({ settingsOpen: true })} aria-label="Settings" title={updateReady ? 'Settings — an update is ready' : 'Settings'}>
        <Indicator disabled={!updateReady} size={7} offset={2} color="indigo" style={{ display: 'flex' }}><Icon name="settings" size={16} /></Indicator>
        <span style={{ flex: 1 }}>Settings</span>
        <span className="side-ab">⌘,</span>
      </button>
    </div>
  )
}

export function Sidebar() {
  const t = useStore((s) => s.trajectory)
  const selected = useStore((s) => s.selectedStep)
  const researches = useStore((s) => s.researches)
  const [filter, setFilter] = useState('')
  if (!t) return <div className="traj-side"><ScrollArea style={{ flex: 1, minHeight: 0 }}><Others /></ScrollArea><SettingsFooter /></div> // the trajectory is loading (a research was just opened)
  const colors = branchColors(t)
  const f = filter.trim().toLowerCase()
  const match = (b: Branch) => !f || b.name.toLowerCase().includes(f) || (b.title || '').toLowerCase().includes(f)
  const branches = t.branches.filter((b) => !b.archived && match(b))
  const archived = t.branches.filter((b) => b.archived && match(b))
  const questions = branches.filter((b) => b.kind === 'question')
  const methods = branches.filter((b) => b.kind === 'method')
  const datasets = branches.filter((b) => b.kind === 'dataset')
  const evals = branches.filter((b) => b.kind === 'eval')
  const hasForks = !!t.forked_from || t.forks.length > 0
  const nameOf = (slug: string, fallback: string) => researches.find((r) => r.slug === slug)?.name || fallback || slug
  const openResearch = (slug: string) => {
    if (!researches.some((r) => r.slug === slug)) return notifications.show({ color: 'red', title: 'Research not found', message: slug })
    void useStore.getState().openResearch(slug)
  }
  const Row = ({ b, label }: { b: Branch; label?: string }) => {
    const current = b.name === t.checked_out
    return (
      <div className={`side-row${selected === b.head ? ' selected' : ''}${b.merged_into ? ' merged' : ''}`} title={b.title || b.name}
        onClick={() => useStore.getState().selectStep(b.head)}
        onDoubleClick={() => !current && useStore.getState().openDialog({ kind: 'checkout', branch: b.name })}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); useStore.getState().openCtxMenu({ x: e.clientX, y: e.clientY, branchName: b.name }) }}>
        <span className="side-check">{current && <Icon name="check" size={12} strokeWidth={2.5} />}</span>
        <span className="side-icon" style={{ color: colors[b.name] }}><Icon name={BRANCH_ICON[b.kind] ?? 'branch'} size={13} /></span>
        <span className="side-name" style={{ fontWeight: current ? 600 : 400 }}>{label ?? b.name}</span>
        <AnnotationCounts likes={b.stats?.likes ?? 0} comments={b.stats?.comments ?? 0} />
        {b.merged_into ? <span className="side-ab" title={`Merged into ${b.merged_into}`}>merged</span>
          : (b.ahead > 0 || b.behind > 0) && b.name !== 'main' && <span className="side-ab" title={`${b.behind} behind, ${b.ahead} ahead of main`}>{b.behind > 0 && `${b.behind}↓`}{b.ahead > 0 && `${b.ahead}↑`}</span>}
      </div>
    )
  }
  return (
    <div className="traj-side">
      <div style={{ padding: '8px 8px 4px' }}>
        <TextInput size="xs" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.currentTarget.value)} leftSection={<Icon name="search" size={12} />} />
      </div>
      <ScrollArea style={{ flex: 1, minHeight: 0 }}>
        <Section title="Branches" count={branches.length}>
          {branches.map((b) => <Row key={b.name} b={b} />)}
          {!branches.length && <Text size="xs" c="dimmed" px={28} py={4}>No branch matches.</Text>}
        </Section>
        {hasForks && <Section title="Forks" count={(t.forked_from ? 1 : 0) + t.forks.length}>
          {t.forked_from && (
            <div className="side-row" onClick={() => openResearch(t.forked_from!.research)} title={`Forked from ${t.forked_from.research} at ${shortId(t.forked_from.step)}`}>
              <span className="side-check" /><span className="side-icon"><Icon name="forkedFrom" size={13} /></span>
              <span className="side-name">from {nameOf(t.forked_from.research, t.forked_from.name)}</span><span className="side-ab">{shortId(t.forked_from.step)}</span>
            </div>
          )}
          {t.forks.map((f) => (
            <div key={f.research} className="side-row" onClick={() => openResearch(f.research)} title={`Open ${f.research} (forked at ${shortId(f.step)})`}>
              <span className="side-check" /><span className="side-icon"><Icon name="fork" size={13} /></span>
              <span className="side-name">{nameOf(f.research, f.name)}</span><span className="side-ab">{shortId(f.step)}</span>
            </div>
          ))}
        </Section>}
        {questions.length > 0 && <Section title="Questions" count={questions.length}>
          {questions.map((b) => <Row key={b.name} b={b} label={b.title || b.name} />)}
        </Section>}
        {methods.length > 0 && <Section title="Methods" count={methods.length}>
          {methods.map((b) => <Row key={b.name} b={b} label={b.title || b.name} />)}
        </Section>}
        {datasets.length > 0 && <Section title="Datasets" count={datasets.length}>
          {datasets.map((b) => <Row key={b.name} b={b} label={b.title || b.name} />)}
        </Section>}
        {evals.length > 0 && <Section title="Evals" count={evals.length}>
          {evals.map((b) => <Row key={b.name} b={b} label={b.title || b.name} />)}
        </Section>}
        {archived.length > 0 && <Section title="Archived" count={archived.length}>
          {archived.map((b) => (
            <div key={b.name} className="side-row merged" title={`${b.name} is archived`}>
              <span className="side-check" /><span className="side-icon"><Icon name={BRANCH_ICON[b.kind] ?? 'branch'} size={13} /></span>
              <span className="side-name">{b.name}</span>
              <ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Restore ${b.name}`} title="Restore" onClick={() => void api.patch(`/api/r/${t.research}/branches/${enc(b.name)}`, { archived: false }).then(() => useStore.getState().refreshTrajectory())}><Icon name="restore" size={12} /></ActionIcon>
            </div>
          ))}
        </Section>}
        <Others />
      </ScrollArea>
      <SettingsFooter />
    </div>
  )
}
