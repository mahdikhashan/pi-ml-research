// Settings → Appearance: Black, White or System (follows macOS). Applied at once to the whole app.
import { SimpleGrid, Stack, Text } from '@mantine/core'
import { useAppearance, type Appearance } from '../../lib/theme'
import { PageTitle } from './common'
import { Icon } from '../Icon'

const DOTS = ['#ad7061', '#5f9180', '#c29a55', '#647f9c']
const OPTIONS: { value: Appearance; label: string; mode: string }[] = [
  { value: 'dark', label: 'Black', mode: 'Dark' },
  { value: 'light', label: 'White', mode: 'Light' },
  { value: 'system', label: 'System', mode: 'Follows macOS' }
]

function Preview({ dark, compact }: { dark: boolean; compact?: boolean }) {
  return (
    <div className="theme-preview" style={{ background: dark ? '#171e24' : '#fdfcfb', color: dark ? '#dcdbdc' : '#171e24', border: `1px solid ${dark ? '#2d353f' : '#e3e1e1'}` }}>
      <span className="aa">Aa<i style={{ color: dark ? '#cf9282' : '#ad7061' }}>ai</i></span>
      {!compact && <span className="dots"><span style={{ background: dark ? '#353e48' : '#e3e1e1' }} />{DOTS.map((c) => <span key={c} style={{ background: c }} />)}</span>}
    </div>
  )
}

export function AppearancePanel() {
  const [appearance, setAppearance] = useAppearance()
  const current = OPTIONS.find((o) => o.value === appearance)!
  return (
    <Stack gap="md">
      <PageTitle>Appearance</PageTitle>
      <div>
        <Text size="sm">Theme</Text>
        <Text size="xs" c="dimmed">{current.label} · {current.mode}</Text>
      </div>
      <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="sm" maw={720}>
        {OPTIONS.map((o) => (
          <button key={o.value} type="button" className="theme-card" data-active={appearance === o.value} onClick={() => setAppearance(o.value)} aria-pressed={appearance === o.value}>
            {o.value === 'system' ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                <Preview dark={false} compact />
                <Preview dark compact />
              </div>
            ) : <Preview dark={o.value === 'dark'} />}
            <Text size="sm" mt={8} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>{appearance === o.value && <Icon name="check" size={14} />}{o.label}</Text>
            <Text size="xs" c="dimmed">{o.mode}</Text>
          </button>
        ))}
      </SimpleGrid>
    </Stack>
  )
}
