// Settings → MCP servers: stdio MCP servers attached to the chat agent (pi-mcp). Their tools appear in
// the chat as <server>_<tool>. Status is what the agent last reported (a chat start or "Check servers").
import { Badge, Button, Code, Group, Modal, Stack, Switch, Text, TextInput, Textarea } from '@mantine/core'
import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { useSettings, type McpServer } from '../../lib/settings'
import { PageTitle, errorText } from './common'
import { Icon } from '../Icon'

interface Status { status: Record<string, string>; tools?: Record<string, number>; checked_at: string | null }

/** Splits a command line into words; single or double quotes keep spaces. */
export function splitArgs(line: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}
/** Keys whose values are masked in the Environment dialog. */
const SECRET_KEY = /pass(word)?|token|secret|key/i
export const MASK = '••••••••'

/** KEY=value lines, secrets masked. */
export function envToText(env: Record<string, string>): string {
  return Object.entries(env).map(([k, v]) => `${k}=${SECRET_KEY.test(k) && v ? MASK : v}`).join('\n')
}

/** Parses KEY=value lines; a masked value keeps the stored one. Returns an error text or the variables. */
export function textToEnv(text: string, stored: Record<string, string>): { env: Record<string, string> } | { error: string } {
  const env: Record<string, string> = {}
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const i = line.indexOf('=')
    if (i < 1) return { error: `Not KEY=VALUE: ${line}` }
    const key = line.slice(0, i).trim()
    const value = line.slice(i + 1)
    env[key] = value === MASK && key in stored ? stored[key] : value
  }
  return { env }
}

const quote = (a: string) => (/[\s"']/.test(a) ? (a.includes('"') ? `'${a}'` : `"${a}"`) : a)

export function McpPanel() {
  const st = useSettings()
  const servers = st.settings?.mcp_servers ?? []
  const [status, setStatus] = useState<Status | null>(null)
  const [checking, setChecking] = useState(false)
  const [msg, setMsg] = useState('')
  const [adding, setAdding] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  useEffect(() => {
    api.get<Status>('/api/agent/mcp-status').then(setStatus, () => undefined)
  }, [])
  const save = (next: McpServer[]) => st.saveSettings({ mcp_servers: next })
  const check = async () => {
    setChecking(true); setMsg('Starting the enabled servers…')
    try {
      setStatus(await api.post<Status>('/api/agent/mcp-check'))
      setMsg('Server check finished.')
    } catch (e) {
      setMsg(errorText(e))
    } finally {
      setChecking(false)
    }
  }
  const badge = (m: McpServer) => {
    if (!m.enabled) return <Badge size="sm" variant="light" color="gray">off</Badge>
    const s = status?.status?.[m.name]
    if (s === 'connected') return <Badge size="sm" variant="light" color="teal">connected{status?.tools?.[m.name] != null ? ` · ${status.tools[m.name]} tools` : ''}</Badge>
    if (s === 'failed') return <Badge size="sm" variant="light" color="red">failed</Badge>
    return <Badge size="sm" variant="light" color="gray">configured</Badge>
  }
  return (
    <Stack gap="md">
      <PageTitle intro="MCP servers give the chat agent more tools (stdio servers, started on the first chat message). Their tools are named after the server, e.g. neurips_search_papers.">MCP servers</PageTitle>
      <Group gap="xs">
        <Button size="xs" variant="default" leftSection="+" onClick={() => setAdding(true)}>Add server</Button>
        <Button size="xs" variant="default" leftSection={<Icon name="refresh" size={14} />} loading={checking} onClick={check} disabled={!servers.some((m) => m.enabled)}>Check servers</Button>
        <Text size="sm" c="dimmed">{msg || (status?.checked_at ? `Last reported ${new Date(status.checked_at).toLocaleString()}.` : '')}</Text>
      </Group>
      <Switch size="sm" checked={st.settings?.mcp_on_demand ?? true} onChange={(e) => st.saveSettings({ mcp_on_demand: e.currentTarget.checked })}
        label="Let the agent turn on a switched-off server when a request needs it (for that reply only)"
        description="A server you switched off is not loaded; the agent sees its name and description. With this off, it can only suggest turning one on." />
      {servers.length === 0 && <Text size="sm" c="dimmed">No MCP servers.</Text>}
      {servers.map((m, i) => (
        <div key={m.name} className="provider-card">
          <Group gap="md" wrap="nowrap" px="md" py="sm">
            <div className="provider-icon"><Icon name="mcp" /></div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Group gap="xs"><Text fw={500}>{m.name}</Text>{badge(m)}</Group>
              <Text size="xs" c="dimmed" ff="monospace" truncate title={[m.command, ...m.args].join(' ')}>{[m.command, ...m.args.map(quote)].join(' ')}</Text>
              {Object.keys(m.env).length > 0 && <Text size="xs" c="dimmed">env: {Object.keys(m.env).join(', ')}</Text>}
            </div>
            <Button size="xs" variant="subtle" color="gray" onClick={() => setEditing(m.name)}>Environment</Button>
            {confirm === m.name ? (
              <>
                <Button size="xs" color="red" onClick={() => { void save(servers.filter((_, j) => j !== i)); setConfirm(null) }}>Remove</Button>
                <Button size="xs" variant="subtle" onClick={() => setConfirm(null)}>Cancel</Button>
              </>
            ) : <Button size="xs" variant="subtle" color="gray" onClick={() => setConfirm(m.name)}>Remove</Button>}
            <Switch checked={m.enabled} onChange={(e) => save(servers.map((x, j) => (j === i ? { ...x, enabled: e.currentTarget.checked } : x)))} aria-label={`Enable ${m.name}`} />
          </Group>
        </div>
      ))}
      <Text size="xs" c="dimmed">Changes apply to the next chat message. A server that fails to start is reported and skipped; the chat still works.</Text>
      <EnvModal server={servers.find((m) => m.name === editing) ?? null} onClose={() => setEditing(null)}
        onSave={(env) => save(servers.map((m) => (m.name === editing ? { ...m, env } : m)))} />
      <AddServerModal opened={adding} onClose={() => setAdding(false)} existing={servers.map((m) => m.name)} onAdd={(m) => save([...servers, m])} />
    </Stack>
  )
}

/** Edit one server's environment (KEY=value lines); applies to the next chat message. */
function EnvModal({ server, onClose, onSave }: { server: McpServer | null; onClose: () => void; onSave: (env: Record<string, string>) => Promise<void> }) {
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  useEffect(() => {
    setText(server ? envToText(server.env) : '')
    setErr('')
  }, [server?.name])
  const save = async () => {
    if (!server) return
    const r = textToEnv(text, server.env)
    if ('error' in r) return setErr(r.error)
    try {
      await onSave(r.env)
      onClose()
    } catch (e) {
      setErr(errorText(e))
    }
  }
  return (
    <Modal opened={!!server} onClose={onClose} title={`Environment of ${server?.name ?? ''}`} size="lg">
      <Stack>
        <Textarea label="Environment" placeholder={'KEY=value\nOTHER=value'} autosize minRows={4} value={text} onChange={(e) => setText(e.currentTarget.value)} data-autofocus
          description={<>One KEY=VALUE per line; empty clears it. Stored in <Code fz={11}>settings.json</Code> as plain text. Values of keys that look secret are masked here; leave a masked value as it is to keep it.</>}
          styles={{ input: { fontFamily: 'ui-monospace, monospace' } }} />
        {err && <Text size="sm" c="red">{err}</Text>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button onClick={save}>Save</Button></Group>
      </Stack>
    </Modal>
  )
}

function AddServerModal({ opened, onClose, existing, onAdd }: { opened: boolean; onClose: () => void; existing: string[]; onAdd: (m: McpServer) => Promise<void> }) {
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [env, setEnv] = useState('')
  const [err, setErr] = useState('')
  const close = () => {
    setName(''); setCommand(''); setEnv(''); setErr('')
    onClose()
  }
  const add = async () => {
    const words = splitArgs(command.trim())
    const n = name.trim()
    if (!/^[A-Za-z0-9][\w.-]*$/.test(n)) return setErr('Use letters, digits, dots, dashes or underscores for the name.')
    if (existing.includes(n)) return setErr(`A server named ${n} exists already.`)
    if (!words.length) return setErr('Enter the command that starts the server.')
    const vars: Record<string, string> = {}
    for (const line of env.split('\n').map((l) => l.trim()).filter(Boolean)) {
      const i = line.indexOf('=')
      if (i < 1) return setErr(`Not KEY=VALUE: ${line}`)
      vars[line.slice(0, i).trim()] = line.slice(i + 1)
    }
    try {
      await onAdd({ name: n, command: words[0], args: words.slice(1), env: vars, enabled: true })
      close()
    } catch (e) {
      setErr(errorText(e))
    }
  }
  return (
    <Modal opened={opened} onClose={close} title="Add an MCP server" size="lg">
      <Stack>
        <TextInput label="Name" placeholder="e.g. arxiv" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus
          description="Tools are prefixed with it (trailing digits dropped): arxiv → arxiv_search." />
        <TextInput label="Command" placeholder="npx -y @scope/some-mcp-server --flag value" value={command} onChange={(e) => setCommand(e.currentTarget.value)}
          description={<>The program and its arguments; quote arguments with spaces. Runs with your PATH plus <Code fz={11}>~/.local/bin</Code>, Homebrew and <Code fz={11}>/usr/local/bin</Code>.</>} styles={{ input: { fontFamily: 'ui-monospace, monospace' } }} />
        <Textarea label="Environment (optional)" placeholder={'KEY=value\nOTHER=value'} autosize minRows={2} value={env} onChange={(e) => setEnv(e.currentTarget.value)}
          description="One KEY=VALUE per line. Stored in settings.json as plain text: do not put secrets here." styles={{ input: { fontFamily: 'ui-monospace, monospace' } }} />
        {err && <Text size="sm" c="red">{err}</Text>}
        <Group justify="flex-end"><Button onClick={add}>Add</Button></Group>
      </Stack>
    </Modal>
  )
}
