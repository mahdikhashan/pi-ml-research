// Settings → Agent: models per role, the model catalog, pipeline thresholds and the system prompts.
import { ActionIcon, Badge, Button, Group, Modal, NumberInput, ScrollArea, Select, Stack, Switch, Text, Textarea, Tooltip } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/api'
import { AUTO, CLAUDE_CODE, CLAUDE_MODELS, chatProviders, modelLabel, roleRef, useSettings, type PipelineRole, type Settings } from '../../lib/settings'
import { Row, Section, errorText } from './common'
import { Icon } from '../Icon'

const ROLES: { role: PipelineRole; label: string; description: string }[] = [
  { role: 'extractor', label: 'Extractor', description: 'Reads each paper in full and extracts its fields' },
  { role: 'auditor', label: 'Auditor', description: 'Decides whether a new method or dataset is one already known' },
  { role: 'namer', label: 'Namer', description: 'Names research questions and categories' },
  { role: 'synthesizer', label: 'Synthesizer', description: 'Drafts the answer to each research question' },
  { role: 'verifier', label: 'Verifier', description: 'Checks the synthesizer’s claims (best as a different model)' },
  { role: 'strategist', label: 'Strategist', description: 'Turns gaps and conflicts into ranked opportunities' },
  { role: 'enricher', label: 'Enricher', description: 'Extracts facts from corpus abstracts for literature search (corpus enrich)' }
]
const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export function AgentPanel() {
  const st = useSettings()
  const s = st.settings
  useEffect(() => {
    if (!st.providers && !st.providersError) void st.loadProviders()
  }, [])
  if (!s) return null
  return (
    <Stack gap="xl">
      <Text className="settings-section-title" fz={12}>Agent</Text>
      <ModelsSection s={s} />
      <PipelineSection s={s} />
      <PromptsSection />
    </Stack>
  )
}

/** Provider and model for one pipeline role. */
function RoleRow({ s, role, label, description }: { s: Settings; role: PipelineRole; label: string; description: string }) {
  const st = useSettings()
  const ref = roleRef(s, role)
  const options = chatProviders(s, st.providers).map((p) => ({ value: p.id, label: p.name }))
  options.unshift({ value: AUTO, label: 'Auto' })
  if (!options.some((o) => o.value === ref.provider)) options.unshift({ value: ref.provider, label: `${ref.provider}${st.providers ? ' (unavailable)' : ''}` })
  const provider = st.providers?.find((p) => p.id === ref.provider)
  const models = provider?.models ?? (ref.provider === CLAUDE_CODE ? CLAUDE_MODELS.map((id) => ({ id, name: id, reasoning: true, thinking_levels: [] as string[] })) : [])
  const modelOptions = models.map((m) => ({ value: m.id, label: modelLabel(m) }))
  if (!modelOptions.some((o) => o.value === ref.id)) modelOptions.unshift({ value: ref.id, label: ref.id })
  if (ref.provider === AUTO) modelOptions.splice(0, modelOptions.length, { value: AUTO, label: 'Chosen per call' })
  const save = (next: { provider: string; id: string }) =>
    st.saveSettings({ models: { ...s.models, [role]: next.provider === CLAUDE_CODE ? next.id : next } })
  return (
    <Row label={label} description={`${description} · ${ref.provider === AUTO ? 'Auto' : provider?.name ?? ref.provider}`}>
      <Group gap={6} wrap="nowrap">
        <Select size="xs" w={150} value={ref.provider} data={options} allowDeselect={false} aria-label={`${label} provider`}
          onChange={(v) => {
            if (!v) return
            if (v === AUTO) return save({ provider: AUTO, id: AUTO })
            const ms = st.providers?.find((p) => p.id === v)?.models ?? []
            save({ provider: v, id: ms.some((m) => m.id === ref.id) ? ref.id : ms[0]?.id ?? ref.id })
          }} />
        <Select size="xs" w={210} value={ref.id} data={modelOptions} searchable allowDeselect={false} aria-label={`${label} model`}
          onChange={(v) => v && save({ provider: ref.provider, id: v })} />
      </Group>
    </Row>
  )
}

function ModelsSection({ s }: { s: Settings }) {
  const st = useSettings()
  const enabled = chatProviders(s, st.providers)
  // The saved provider stays selectable even if it is now off or unconfigured, so the select shows it.
  const providerOptions = [...enabled.map((p) => ({ value: p.id, label: p.name }))]
  providerOptions.unshift({ value: AUTO, label: 'Auto' })
  if (!providerOptions.some((o) => o.value === s.chat_provider)) providerOptions.unshift({ value: s.chat_provider, label: `${s.chat_provider} (unavailable)` })
  const provider = st.providers?.find((p) => p.id === s.chat_provider)
  const models = provider?.models ?? (s.chat_provider === CLAUDE_CODE ? CLAUDE_MODELS.map((id) => ({ id, name: id, reasoning: true, thinking_levels: [] as string[] })) : [])
  const model = models.find((m) => m.id === s.models.chat)
  const modelOptions = models.map((m) => ({ value: m.id, label: modelLabel(m) }))
  if (s.chat_provider === AUTO) modelOptions.splice(0, modelOptions.length, { value: AUTO, label: 'Chosen per message' })
  else if (s.models.chat && !model) modelOptions.unshift({ value: s.models.chat, label: s.models.chat })
  const levels = model?.thinking_levels?.length ? THINKING.filter((l) => l === 'off' || model.thinking_levels.includes(l)) : ['off', 'low', 'medium', 'high']

  const setChatProvider = (id: string | null) => {
    if (!id) return
    if (id === AUTO) return void st.saveSettings({ chat_provider: AUTO, models: { ...s.models, chat: AUTO } })
    const first = st.providers?.find((p) => p.id === id)?.models[0]?.id
    const keep = st.providers?.find((p) => p.id === id)?.models.some((m) => m.id === s.models.chat)
    void st.saveSettings({ chat_provider: id, models: { ...s.models, chat: keep ? s.models.chat : first ?? (s.models.chat === AUTO ? CLAUDE_MODELS[0] : s.models.chat) } })
  }
  return (
    <Section title="Models">
      <Row label="Chat" description={provider ? `The research chat (pi agent) · ${provider.name}` : 'The research chat (pi agent)'}>
        <Group gap={6} wrap="nowrap">
          <Select size="xs" w={150} value={s.chat_provider} data={providerOptions} onChange={setChatProvider} allowDeselect={false} aria-label="Chat provider" />
          <Select size="xs" w={210} value={s.models.chat} data={modelOptions} searchable allowDeselect={false} aria-label="Chat model"
            onChange={(v) => v && st.saveSettings({ models: { ...s.models, chat: v } })} />
          <Tooltip label="Thinking level" openDelay={400}>
            <Select size="xs" w={100} value={levels.includes(s.chat_reasoning) ? s.chat_reasoning : 'off'} data={levels} allowDeselect={false} aria-label="Thinking level"
              disabled={model ? !model.reasoning : false} onChange={(v) => v && st.saveSettings({ chat_reasoning: v })} />
          </Tooltip>
        </Group>
      </Row>
      {ROLES.map((r) => <RoleRow key={r.role} s={s} role={r.role} label={r.label} description={r.description} />)}
      <Text size="xs" c="dimmed" pt={6}>Every model call goes through pi; each pipeline role runs as a pi subagent. Any enabled provider works for any role (Settings → Providers), including a Kimi Code sign-in.</Text>
      <CatalogRow />
    </Section>
  )
}

function CatalogRow() {
  const st = useSettings()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const refresh = async () => {
    setBusy(true); setMsg('')
    try {
      const r = await api.post<{ errors: Record<string, string> }>('/api/agent/refresh-models')
      await st.loadProviders()
      const errs = Object.entries(r.errors)
      setMsg(errs.length ? `Done; ${errs.length} provider(s) failed: ${errs.map(([k]) => k).join(', ')}` : 'Model catalog is up to date.')
    } catch (e) {
      setMsg(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const n = st.providers?.reduce((sum, p) => sum + p.models.length, 0)
  return (
    <Row label="Model catalog" description={msg || `Check pi for new models${n ? ` · ${n} models known` : ''}`}>
      <Tooltip label="Refresh the model catalog"><ActionIcon variant="default" size="lg" loading={busy} onClick={refresh} aria-label="Refresh the model catalog"><Icon name="refresh" /></ActionIcon></Tooltip>
    </Row>
  )
}

function Num({ label, description, value, onSave, min, max, step, decimals }: {
  label: string; description: string; value: number; onSave: (v: number) => void; min: number; max: number; step: number; decimals?: number
}) {
  const [v, setV] = useState<string | number>(value)
  useEffect(() => setV(value), [value])
  const commit = () => {
    const n = typeof v === 'number' ? v : parseFloat(v)
    if (Number.isFinite(n) && n !== value) onSave(Math.min(max, Math.max(min, n)))
    else setV(value)
  }
  return (
    <Row label={label} description={description}>
      <NumberInput size="xs" w={110} value={v} onChange={setV} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()}
        min={min} max={max} step={step} decimalScale={decimals} allowDecimal={!!decimals} aria-label={label} />
    </Row>
  )
}

function PipelineSection({ s }: { s: Settings }) {
  const save = useSettings((x) => x.saveSettings)
  return (
    <Section title="Pipeline">
      <Num label="Concurrent extractions" description="Papers read in parallel by Claude Code. Applies after a restart." value={s.ingest_concurrency}
        min={1} max={16} step={1} onSave={(v) => save({ ingest_concurrency: Math.round(v) })} />
      <Num label="Minimum papers per question" description="A research question is kept only if at least this many papers ask it." value={s.min_papers_per_question}
        min={1} max={20} step={1} onSave={(v) => save({ min_papers_per_question: Math.round(v) })} />
      <Num label="Question distance threshold" description="Cosine distance under which two problem statements merge into one question. Lower keeps more questions apart."
        value={s.question_distance_threshold} min={0.05} max={1} step={0.01} decimals={2} onSave={(v) => save({ question_distance_threshold: v })} />
      <Num label="Entity link: automatic" description="Similarity above which a new method or dataset links to a known one without the auditor."
        value={s.entity_link_auto} min={0.5} max={1} step={0.01} decimals={2} onSave={(v) => save({ entity_link_auto: v })} />
      <Num label="Entity link: floor" description="Similarity below which a new entity is created without the auditor. Between the two, the auditor decides."
        value={s.entity_link_floor} min={0.3} max={1} step={0.01} decimals={2} onSave={(v) => save({ entity_link_floor: v })} />
    </Section>
  )
}

// ---- system prompts ---------------------------------------------------------------------------------

interface Seg { path: string; agent: string; source: string; override: string | null; enabled: boolean }
const GROUPS = ['extractor', 'auditor', 'namer', 'synthesizer', 'verifier', 'strategist', 'enricher', 'chat', 'shared', 'base']
const title = (path: string) => {
  if (path === 'system.md') return 'System prompt'
  const name = path.split('/').pop()!.replace(/^\d+-/, '').replace(/\.md$/, '').replace(/[-_]+/g, ' ')
  return name.charAt(0).toUpperCase() + name.slice(1)
}

function PromptsSection() {
  const [segs, setSegs] = useState<Seg[] | null>(null)
  const [view, setView] = useState<Seg | null>(null)
  const [edit, setEdit] = useState<Seg | null>(null)
  const load = () => api.get<Seg[]>('/api/prompts').then(setSegs)
  useEffect(() => {
    void load()
  }, [])
  const groups = useMemo(() => GROUPS.map((g) => [g, (segs ?? []).filter((s) => s.agent === g)] as const).filter(([, xs]) => xs.length), [segs])
  const toggle = async (seg: Seg, on: boolean) => {
    await api.put(`/api/prompts/${seg.path}`, { enabled: on })
    await load()
    void useSettings.getState().loadSettings()
  }
  return (
    <Section title="System prompts" intro="Each agent's prompt is the base, its own fragments, then the shared fragments. Use the switch to choose between the default and your saved override.">
      {!segs && <Text size="sm" c="dimmed">Loading…</Text>}
      {groups.map(([g, xs]) => (
        <div key={g}>
          <Text className="settings-section-title" fz={10} mt="md" mb={2}>{g}</Text>
          {xs.map((seg) => {
            const has = seg.override != null
            const inUse = seg.enabled && has
            return (
              <Row key={seg.path} label={title(seg.path)}
                description={g === 'shared' ? 'Used by every agent' : g === 'base' ? 'The shared base: used by every agent' : seg.path}>
                <Group gap={8} wrap="nowrap">
                  <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setView(seg)}>View default</Button>
                  <Button size="compact-xs" variant="default" onClick={() => setEdit(seg)}>{has ? 'Edit override' : '+ Add override'}</Button>
                  <Text size="xs" c="dimmed" w={110}>In use: <Text span size="xs" c={inUse ? undefined : 'dimmed'} fw={inUse ? 600 : 400}>{inUse ? 'Override' : 'Default'}</Text></Text>
                  <Switch size="sm" checked={inUse} disabled={!has} onChange={(e) => toggle(seg, e.currentTarget.checked)} aria-label={`Use the override for ${seg.path}`} />
                </Group>
              </Row>
            )
          })}
        </div>
      ))}
      <Modal opened={!!view} onClose={() => setView(null)} size="xl" title={<Group gap="xs"><Text fw={600}>{view && title(view.path)}</Text><Badge size="sm" variant="light" color="gray" tt="none">{view?.path}</Badge><Text size="xs" c="dimmed">default · read-only</Text></Group>}>
        <ScrollArea.Autosize mah="65vh"><pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, margin: 0, fontFamily: 'ui-monospace, monospace' }}>{view?.source}</pre></ScrollArea.Autosize>
      </Modal>
      {edit && <OverrideEditor seg={edit} onClose={() => setEdit(null)} onSaved={async () => { await load(); void useSettings.getState().loadSettings() }} />}
    </Section>
  )
}

function OverrideEditor({ seg, onClose, onSaved }: { seg: Seg; onClose: () => void; onSaved: () => Promise<void> }) {
  const [draft, setDraft] = useState(seg.override ?? seg.source)
  const [err, setErr] = useState('')
  const run = async (fn: () => Promise<unknown>) => {
    setErr('')
    try {
      await fn()
      await onSaved()
      onClose()
    } catch (e) {
      setErr(errorText(e))
    }
  }
  return (
    <Modal opened onClose={onClose} size="xl" title={<Group gap="xs"><Text fw={600}>{seg.override != null ? 'Edit override' : 'Add override'} · {title(seg.path)}</Text><Badge size="sm" variant="light" color="gray" tt="none">{seg.path}</Badge></Group>}>
      <Stack>
        <Textarea value={draft} onChange={(e) => setDraft(e.currentTarget.value)} autosize minRows={16} maxRows={26} data-autofocus
          styles={{ input: { fontFamily: 'ui-monospace, monospace', fontSize: 12 } }} />
        {err && <Text size="sm" c="red">{err}</Text>}
        <Group justify="space-between">
          <Group gap="xs">
            <Button size="xs" variant="default" onClick={() => setDraft(seg.source)}>Reset text to default</Button>
            {seg.override != null && <Button size="xs" variant="subtle" color="red" onClick={() => run(() => api.del(`/api/prompts/${seg.path}`))}>Delete override</Button>}
          </Group>
          <Group gap="xs">
            <Button size="xs" variant="default" onClick={() => run(() => api.put(`/api/prompts/${seg.path}`, { text: draft, enabled: seg.enabled && seg.override != null }))}>Save</Button>
            <Button size="xs" onClick={() => run(() => api.put(`/api/prompts/${seg.path}`, { text: draft, enabled: true }))}>Save and use</Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  )
}
