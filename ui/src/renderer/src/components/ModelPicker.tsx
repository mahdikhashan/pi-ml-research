// Chat model picker: a button in the composer that opens a centered modal (search, "+"/sliders
// shortcuts to Settings → Providers / Agent, a Recent section, and provider-grouped models with
// Free badges and a check on the current model).
import { ActionIcon, Badge, Button, Group, Loader, Modal, ScrollArea, Text, TextInput, Tooltip } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../lib/store'
import { AUTO, AUTO_HINT, CLAUDE_CODE, CLAUDE_MODELS, chatProviders, modelLabel, useSettings, type ProviderInfo } from '../lib/settings'
import { Icon } from './Icon'

interface ModelEntry { provider: string; providerName: string; id: string; label: string; free?: boolean }

const RECENT_KEY = 'pmr.recentModels'

function loadRecent(): ModelEntry[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') } catch { return [] }
}

export function ModelPickerButton() {
  const st = useSettings()
  const cfg = st.settings
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!cfg) void st.loadSettings()
    if (!st.providers && !st.providersError) void st.loadProviders()
  }, [])
  const provider = st.providers?.find((p) => p.id === cfg?.chat_provider)
  const current = provider?.models.find((m) => m.id === cfg?.models.chat)
  const label = cfg?.chat_provider === AUTO ? 'Auto' : current ? modelLabel(current) : cfg?.models.chat ?? 'Select model'
  return (
    <>
      <Button variant="subtle" color="gray" size="xs" px={6} fw={500} style={{ minWidth: 0, flexShrink: 1 }}
        rightSection={<Icon name="chevronDown" size={12} />} onClick={() => setOpen(true)} aria-label="Select chat model">
        <span style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block', verticalAlign: 'bottom' }}>{label}</span>
      </Button>
      <ModelPickerModal opened={open} onClose={() => setOpen(false)} />
    </>
  )
}

export function ModelPickerModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const st = useSettings()
  const cfg = st.settings
  const set = useStore((s) => s.set)
  const [q, setQ] = useState('')
  const [recent, setRecent] = useState<ModelEntry[]>(loadRecent)
  useEffect(() => {
    if (!opened) return
    setQ('')
    if (!cfg) void st.loadSettings()
    if (!st.providers && !st.providersError) void st.loadProviders()
  }, [opened])

  // Keep the active model at the top of Recent, and cap the history at five entries.
  useEffect(() => {
    if (!opened || !cfg?.chat_provider || !cfg.models.chat) return
    setRecent((prev) => {
      if (prev.some((m) => m.provider === cfg.chat_provider && m.id === cfg.models.chat)) return prev
      const p = st.providers?.find((x) => x.id === cfg.chat_provider)
      const m = p?.models.find((x) => x.id === cfg.models.chat)
      const entry: ModelEntry = {
        provider: cfg.chat_provider,
        providerName: p?.name ?? cfg.chat_provider,
        id: cfg.models.chat,
        label: cfg.chat_provider === AUTO ? 'Auto' : m ? modelLabel(m) : cfg.models.chat,
        free: m?.free,
      }
      const next = [entry, ...prev].slice(0, 5)
      localStorage.setItem(RECENT_KEY, JSON.stringify(next))
      return next
    })
  }, [opened, cfg?.chat_provider, cfg?.models.chat, st.providers])

  const groups = useMemo<{ title: string; items: ModelEntry[] }[]>(() => {
    if (!cfg) return []
    const enabled = chatProviders(cfg, st.providers)
    const toEntries = (p: ProviderInfo) => p.models.map((m) => ({ provider: p.id, providerName: p.name, id: m.id, label: modelLabel(m), free: m.free }))
    const out: { title: string; items: ModelEntry[] }[] = [{ title: 'Router', items: [{ provider: AUTO, providerName: AUTO_HINT, id: AUTO, label: 'Auto' }] }]
    if (enabled.some((p) => p.id === CLAUDE_CODE)) {
      const p = enabled.find((p) => p.id === CLAUDE_CODE)!
      out.push({ title: p.name, items: p.models.length ? toEntries(p) : CLAUDE_MODELS.map((id) => ({ provider: CLAUDE_CODE, providerName: p.name, id, label: id })) })
    }
    for (const p of enabled.filter((p) => p.id !== CLAUDE_CODE)) {
      if (p.models.length) out.push({ title: p.name, items: toEntries(p) })
    }
    if (cfg.chat_provider && cfg.chat_provider !== AUTO && !out.some((g) => g.items.some((m) => m.provider === cfg.chat_provider && m.id === cfg.models.chat))) {
      out.unshift({ title: providerName(cfg.chat_provider, st.providers), items: [{ provider: cfg.chat_provider, providerName: cfg.chat_provider, id: cfg.models.chat, label: cfg.models.chat }] })
    }
    return out
  }, [cfg, st.providers])

  const needle = q.trim().toLowerCase()
  const filter = (m: ModelEntry) => !needle || `${m.label} ${m.id} ${m.providerName}`.toLowerCase().includes(needle)
  const recentFiltered = recent.filter(filter)
  const groupsFiltered = groups.map((g) => ({ ...g, items: g.items.filter(filter) })).filter((g) => g.items.length)

  const pick = (m: ModelEntry) => {
    if (!cfg) return
    const nextRecent = [m, ...recent.filter((r) => !(r.provider === m.provider && r.id === m.id))].slice(0, 5)
    localStorage.setItem(RECENT_KEY, JSON.stringify(nextRecent))
    setRecent(nextRecent)
    void st.saveSettings({ chat_provider: m.provider, models: { ...cfg.models, chat: m.id } })
    onClose()
  }

  const isCurrent = (m: ModelEntry) => cfg?.chat_provider === m.provider && cfg?.models.chat === m.id
  const firstMatch = recentFiltered[0] ?? groupsFiltered[0]?.items[0]
  const openSettings = (section: 'providers' | 'agent') => { onClose(); set({ settingsSection: section }) }

  return (
    <Modal opened={opened} onClose={onClose} withCloseButton={false} centered size={540} radius="lg" padding={0}
      overlayProps={{ backgroundOpacity: 0.45 }}
      styles={{
        content: { height: 'min(600px, 84vh)', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
        body: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 },
      }}>
      <Group gap={6} px="sm" h={48} wrap="nowrap" style={{ borderBottom: '1px solid var(--pmr-border)', flexShrink: 0 }}>
        <Icon name="search" size={16} color="var(--pmr-muted)" />
        <TextInput variant="unstyled" style={{ flex: 1 }} size="sm" placeholder="Search models" value={q}
          onChange={(e) => setQ(e.currentTarget.value)} data-autofocus
          onKeyDown={(e) => { if (e.key === 'Enter' && firstMatch) pick(firstMatch) }} />
        <Tooltip label="Add a provider"><ActionIcon size="md" variant="subtle" color="gray" onClick={() => openSettings('providers')} aria-label="Add a provider"><Icon name="add" /></ActionIcon></Tooltip>
        <Tooltip label="Agent settings"><ActionIcon size="md" variant="subtle" color="gray" onClick={() => openSettings('agent')} aria-label="Agent settings"><Icon name="sliders" /></ActionIcon></Tooltip>
      </Group>
      <ScrollArea style={{ flex: 1, minHeight: 0 }} p="xs" offsetScrollbars>
        {!cfg && <Group justify="center" py="xl"><Loader size="sm" /></Group>}
        {cfg && recentFiltered.length > 0 && (
          <>
            <Text className="model-group-title">Recent</Text>
            {recentFiltered.map((m) => <ModelRow key={`r-${m.provider}-${m.id}`} m={m} showProvider current={isCurrent(m)} onPick={() => pick(m)} />)}
          </>
        )}
        {groupsFiltered.map((g) => (
          <div key={g.title}>
            <Text className="model-group-title">{g.title}</Text>
            {g.items.map((m) => <ModelRow key={`${m.provider}-${m.id}`} m={m} showProvider={m.provider === AUTO} current={isCurrent(m)} onPick={() => pick(m)} />)}
          </div>
        ))}
        {cfg && !recentFiltered.length && !groupsFiltered.length && (
          <Text size="sm" c="dimmed" ta="center" py="xl">No models match “{q}”.</Text>
        )}
      </ScrollArea>
    </Modal>
  )
}

function providerName(id: string, providers: ProviderInfo[] | null): string {
  return providers?.find((p) => p.id === id)?.name ?? id
}

function ModelRow({ m, showProvider = false, current, onPick }: { m: ModelEntry; showProvider?: boolean; current: boolean; onPick: () => void }) {
  return (
    <button className={`model-row${current ? ' current' : ''}`} onClick={onPick}>
      <span className="model-check">{current && <Icon name="check" size={14} strokeWidth={2.25} />}</span>
      <span className="model-name">{m.label}</span>
      {showProvider && <span className="model-provider">{m.providerName}</span>}
      {m.free && <Badge size="xs" variant="default" color="gray">Free</Badge>}
      <span style={{ flex: 1 }} />
      {current && <span className="model-default">Default ›</span>}
    </button>
  )
}
