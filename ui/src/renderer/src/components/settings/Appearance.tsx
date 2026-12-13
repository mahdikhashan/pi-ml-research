// Settings → Appearance: theme cards (with import and export), colour overrides and reading options.
import { Button, ColorInput, ColorSwatch, Group, NumberInput, Select, SimpleGrid, Slider, Stack, Switch, Text } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { READING, useAppearance, useTheme, type Reading } from '../../lib/theme'
import { COLOR_KEYS, COLOR_LABEL, HEX, PRESETS, parseTheme, type ColorKey, type Theme } from '../../lib/themes'
import { PageTitle } from './common'
import { Icon } from '../Icon'

function Preview({ theme, compact }: { theme: Theme; compact?: boolean }) {
  const c = theme.colors
  return (
    <div className="theme-preview" style={{ background: c.background, color: c.text, border: `1px solid ${c.border}` }}>
      <span className="aa">Aa<i style={{ color: c.accent }}>ai</i></span>
      {!compact && <span className="dots">{[c.border, c.accent, c.error, c.success].map((v, i) => <span key={i} style={{ background: v }} />)}</span>}
    </div>
  )
}

function Card({ active, label, mode, onClick, children }: { active: boolean; label: string; mode: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="theme-card" data-active={active} onClick={onClick} aria-pressed={active}>
      {children}
      <Text size="sm" mt={8} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>{active && <Icon name="check" size={14} />}{label}</Text>
      <Text size="xs" c="dimmed" tt="capitalize">{mode}</Text>
    </button>
  )
}

/** A colour override: empty means the theme's colour. */
function ColorField({ k, themeValue }: { k: ColorKey; themeValue: string }) {
  const value = useAppearance((s) => s.overrides[k] ?? '')
  const [draft, setDraft] = useState(value)
  useEffect(() => { setDraft(value) }, [value])
  const change = (v: string) => {
    setDraft(v)
    if (v && !HEX.test(v)) return // still typing
    const { overrides, update } = useAppearance.getState()
    const next = { ...overrides, [k]: v.toLowerCase() }
    if (!v) delete next[k]
    update({ overrides: next })
  }
  return <ColorInput size="xs" leftSection={<ColorSwatch size={14} color={HEX.test(draft) ? draft : themeValue} />} label={COLOR_LABEL[k]} value={draft} placeholder={themeValue} onChange={change} onBlur={() => setDraft(value)} />
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <Group justify="space-between" wrap="nowrap" gap="md"><Text size="sm">{label}</Text>{children}</Group>
}

export function AppearancePanel() {
  const { choice, custom, overrides, reading, update } = useAppearance()
  const theme = useTheme()
  const file = useRef<HTMLInputElement>(null)
  const all = [...PRESETS, ...custom]
  const base = all.find((t) => t.id === theme.id) ?? PRESETS[0]
  const read = (patch: Partial<Reading>) => update({ reading: { ...reading, ...patch } })

  const exportTheme = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ name: theme.name, mode: theme.mode, colors: theme.colors }, null, 2)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${theme.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}.json`
    a.click()
    URL.revokeObjectURL(url)
  }
  const importTheme = async (f: File | undefined) => {
    if (!f) return
    try {
      const t = parseTheme(await f.text())
      update({ custom: [...custom.filter((c) => c.id !== t.id), t], choice: t.id, overrides: {} })
    } catch (e) {
      notifications.show({ color: 'red', title: 'Could not import the theme', message: String((e as Error).message ?? e).slice(0, 300) })
    }
  }

  return (
    <Stack gap="md" maw={720}>
      <PageTitle>Appearance</PageTitle>
      <Group justify="space-between">
        <div>
          <Text size="sm">Theme</Text>
          <Text size="xs" c="dimmed">{choice === 'system' ? 'System · follows macOS' : `${theme.name} · ${theme.mode}`}</Text>
        </div>
        <Group gap="xs">
          {choice.startsWith('custom:') && <Button size="xs" variant="subtle" color="red" onClick={() => update({ choice: 'system', custom: custom.filter((c) => c.id !== choice) })}>Delete theme</Button>}
          <Button size="xs" variant="default" onClick={() => file.current?.click()}>Import JSON</Button>
          <Button size="xs" variant="default" onClick={exportTheme}>Export JSON</Button>
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { void importTheme(e.target.files?.[0]); e.target.value = '' }} />
        </Group>
      </Group>
      <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="sm">
        <Card active={choice === 'system'} label="System" mode="auto" onClick={() => update({ choice: 'system' })}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
            <Preview theme={PRESETS[1]} compact />
            <Preview theme={PRESETS[0]} compact />
          </div>
        </Card>
        {all.map((t) => (
          <Card key={t.id} active={choice === t.id} label={t.name} mode={t.mode} onClick={() => update({ choice: t.id })}>
            <Preview theme={t} />
          </Card>
        ))}
      </SimpleGrid>

      <Group justify="space-between" mt="md">
        <div>
          <Text size="sm">Colors</Text>
          <Text size="xs" c="dimmed">Overrides on top of the theme, kept when you switch.</Text>
        </div>
        <Button size="xs" variant="subtle" color="gray" disabled={!Object.keys(overrides).length} onClick={() => update({ overrides: {} })}>Reset all</Button>
      </Group>
      <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
        {COLOR_KEYS.map((k) => <ColorField key={k} k={k} themeValue={base.colors[k]} />)}
      </SimpleGrid>

      <Group justify="space-between" mt="md">
        <Text size="sm">Reading</Text>
        <Button size="xs" variant="subtle" color="gray" onClick={() => update({ reading: READING })}>Reset</Button>
      </Group>
      <Row label="Reading font">
        <Select size="xs" w={160} allowDeselect={false} value={reading.font} onChange={(v) => v && read({ font: v as Reading['font'] })}
          data={[{ value: 'inter', label: 'Inter' }, { value: 'system', label: 'System' }, { value: 'serif', label: 'Serif' }, { value: 'mono', label: 'Monospace' }]} />
      </Row>
      <Row label="Reading font size">
        <NumberInput size="xs" w={160} min={11} max={24} suffix=" px" value={reading.size} onChange={(v) => typeof v === 'number' && v >= 11 && v <= 24 && read({ size: v })} />
      </Row>
      <Row label="Heading weight">
        <Select size="xs" w={160} allowDeselect={false} value={String(reading.headingWeight)} onChange={(v) => v && read({ headingWeight: Number(v) })}
          data={['500', '600', '700', '800', '900']} />
      </Row>
      <Row label="Code ligatures">
        <Switch checked={reading.ligatures} onChange={(e) => read({ ligatures: e.currentTarget.checked })} aria-label="Code ligatures" />
      </Row>
      <Row label="Transcript width">
        <Group gap="sm" wrap="nowrap">
          <Slider w={200} min={600} max={1400} step={20} label={null} value={reading.width || 1400} onChange={(v) => read({ width: v >= 1400 ? 0 : v })} aria-label="Transcript width" />
          <Text size="xs" c="dimmed" w={52} ta="right">{reading.width ? `${reading.width} px` : 'Full'}</Text>
        </Group>
      </Row>

      <Text size="sm" mt="md">Start expanded</Text>
      <Row label="Agent thinking">
        <Switch checked={reading.expandThinking} onChange={(e) => read({ expandThinking: e.currentTarget.checked })} aria-label="Agent thinking" />
      </Row>
      <Row label="Tool calls">
        <Switch checked={reading.expandTools} onChange={(e) => read({ expandTools: e.currentTarget.checked })} aria-label="Tool calls" />
      </Row>
    </Stack>
  )
}
