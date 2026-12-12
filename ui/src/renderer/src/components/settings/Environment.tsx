// Settings → Environment: variables given to the app's backend and chat agent, and the LangSmith switch that
// uses them. Values are stored encrypted by the desktop app; secret-looking ones are never shown again.
import { ActionIcon, Button, Group, PasswordInput, Stack, Switch, Text, TextInput, Tooltip } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useEffect, useState } from 'react'
import { useSettings } from '../../lib/settings'
import { Icon } from '../Icon'
import { PageTitle, Section, errorText } from './common'

const TRACING_PACKAGE = '@langchain/langsmith-pi-extension'
export interface EnvVar { name: string; value: string | null } // value null: secret, set but not shown

export function EnvironmentPanel() {
  const bridge = window.pmr?.env
  const st = useSettings()
  const [vars, setVars] = useState<EnvVar[]>([])
  const [key, setKey] = useState('')
  const [project, setProject] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const get = (n: string) => vars.find((v) => v.name === n)
  const load = (rows: EnvVar[]) => {
    setVars(rows)
    setProject(rows.find((v) => v.name === 'LANGSMITH_PROJECT')?.value ?? '')
    setEndpoint(rows.find((v) => v.name === 'LANGSMITH_ENDPOINT')?.value ?? '')
  }
  useEffect(() => { void bridge?.list().then(load, () => undefined) }, [])
  const fail = (e: unknown) => notifications.show({ color: 'red', title: 'Could not save', message: errorText(e) })
  const set = async (n: string, v: string) => load(v ? await bridge!.set(n, v) : await bridge!.delete(n))
  const tracing = get('LANGSMITH_TRACING')?.value === 'true'
  const toggleTracing = async (on: boolean) => {
    try {
      await set('LANGSMITH_TRACING', on ? 'true' : '')
      await st.saveSettings({ pi_packages: { ...(st.settings?.pi_packages ?? {}), [TRACING_PACKAGE]: on } })
    } catch (e) { fail(e) }
  }
  const saveLangsmith = async () => {
    try {
      if (key.trim()) await set('LANGSMITH_API_KEY', key.trim())
      await set('LANGSMITH_PROJECT', project.trim())
      await set('LANGSMITH_ENDPOINT', endpoint.trim())
      setKey('')
      notifications.show({ title: 'Saved', message: 'Used from the next message and the next run.' })
    } catch (e) { fail(e) }
  }
  const add = async () => {
    try { await set(name.trim(), value); setName(''); setValue('') } catch (e) { fail(e) }
  }
  const others = vars.filter((v) => !v.name.startsWith('LANGSMITH_'))
  if (!bridge) {
    return (
      <Stack gap="lg">
        <PageTitle intro="Environment variables are kept by the desktop app. They are not available in the browser.">Environment</PageTitle>
      </Stack>
    )
  }
  return (
    <Stack gap="lg">
      <PageTitle intro="Variables given to the app's backend and chat agent. Stored encrypted on this computer.">Environment</PageTitle>
      <Section title="LangSmith tracing">
        <Stack gap="xs">
          <Switch size="sm" checked={tracing} disabled={!tracing && !get('LANGSMITH_API_KEY')} onChange={(e) => void toggleTracing(e.currentTarget.checked)}
            label="Trace chat and analysis runs with LangSmith"
            description={get('LANGSMITH_API_KEY') ? 'While on, prompts, answers and tool calls are sent to LangSmith.' : 'Save an API key first. While on, prompts, answers and tool calls are sent to LangSmith.'} />
          <PasswordInput size="xs" label="API key" placeholder={get('LANGSMITH_API_KEY') ? 'A key is saved. Type to replace it.' : 'lsv2_…'} value={key} onChange={(e) => setKey(e.currentTarget.value)} />
          <TextInput size="xs" label="Project" placeholder="default" value={project} onChange={(e) => setProject(e.currentTarget.value)} />
          <TextInput size="xs" label="Endpoint" placeholder="https://api.smith.langchain.com" description="Only for the EU region or a self-hosted LangSmith." value={endpoint} onChange={(e) => setEndpoint(e.currentTarget.value)} />
          <Group gap="xs">
            <Button size="xs" onClick={() => void saveLangsmith()}>Save</Button>
            {get('LANGSMITH_API_KEY') && <Button size="xs" variant="subtle" color="red" onClick={() => void toggleTracing(false).then(() => set('LANGSMITH_API_KEY', '')).catch(fail)}>Remove key</Button>}
          </Group>
        </Stack>
      </Section>
      <Section title="Other variables">
        <Stack gap={6}>
          {others.map((v) => (
            <Group key={v.name} gap="xs" wrap="nowrap">
              <Text size="sm" ff="monospace" style={{ flex: 1 }} truncate>{v.name}={v.value ?? '••••••••'}</Text>
              <Tooltip label="Remove"><ActionIcon size="sm" variant="subtle" color="gray" onClick={() => void set(v.name, '').catch(fail)} aria-label={`Remove ${v.name}`}><Icon name="close" size={14} /></ActionIcon></Tooltip>
            </Group>
          ))}
          <Group gap="xs" wrap="nowrap">
            <TextInput size="xs" placeholder="NAME" value={name} onChange={(e) => setName(e.currentTarget.value.toUpperCase())} />
            <TextInput size="xs" placeholder="value" style={{ flex: 1 }} value={value} onChange={(e) => setValue(e.currentTarget.value)} />
            <Button size="xs" variant="default" disabled={!name.trim() || !value} onClick={() => void add()}>Add</Button>
          </Group>
        </Stack>
      </Section>
    </Stack>
  )
}
