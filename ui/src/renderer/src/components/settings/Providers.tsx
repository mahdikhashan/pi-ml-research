// Settings → Providers: the model providers the chat agent (pi) can use. Claude Code runs the CLI with
// your own login; the others are pi-ai providers that take an API key. Keys are kept encrypted by the
// app's main process (macOS Keychain) and never come back to this page.
import { ActionIcon, Alert, Anchor, Button, Code, Collapse, Group, Modal, PasswordInput, Select, Stack, Switch, Text, TextInput } from '@mantine/core'
import { api } from '../../lib/api'
import { useEffect, useMemo, useState } from 'react'
import { openExternal } from '../../lib/updates'
import { CLAUDE_CODE, providerEnabled, useSettings, type ProviderInfo } from '../../lib/settings'
import { PageTitle, errorText } from './common'
import { Icon } from '../Icon'

export function ProvidersPanel() {
  const st = useSettings()
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const bridge = window.pmr?.secrets

  const refresh = async (deep: boolean) => {
    setBusy(true)
    setStatus('Checking providers…')
    await Promise.allSettled([st.loadClaude(deep), st.loadProviders(), st.loadStoredKeys()])
    setBusy(false)
    setStatus('Provider check finished.')
  }
  useEffect(() => {
    void refresh(false)
  }, [])

  const toggle = (id: string, on: boolean) => st.saveSettings({ providers: { ...(st.settings?.providers ?? {}), [id]: on } })

  // Cards: providers with a key from the app or configured some other way (environment), plus stored
  // keys the agent did not report (e.g. the agent is not running).
  const shown = useMemo(() => {
    const ps = (st.providers ?? []).filter((p) => !p.sign_in && p.api_key && (p.key_set || p.configured || st.storedKeys.includes(p.id)))
    const known = new Set((st.providers ?? []).map((p) => p.id))
    const orphans: ProviderInfo[] = st.storedKeys.filter((id) => !known.has(id))
      .map((id) => ({ id, name: id, api_key: true, configured: false, key_set: true, models: [] }))
    return [...ps, ...orphans].sort((a, b) => a.name.localeCompare(b.name))
  }, [st.providers, st.storedKeys])
  const addable = (st.providers ?? []).filter((p) => p.api_key && !p.sign_in && !shown.some((s) => s.id === p.id))
  // Providers with free models (pi's catalog) that are not set up yet: offered with their free models.
  const freeToAdd = addable.filter((p) => (p.free_models ?? 0) > 0 && !p.configured).sort((a, b) => (b.free_models ?? 0) - (a.free_models ?? 0))
  const signIns = (st.providers ?? []).filter((p) => p.sign_in)

  return (
    <Stack gap="md">
      <PageTitle intro="Choose the model providers pi can use, for the chat and for each pipeline role (Settings → Agent). Sign in with a subscription, or add an API key.">Providers</PageTitle>
      <Group gap="xs">
        <Button size="xs" variant="default" leftSection="+" onClick={() => setAdding(true)} disabled={!bridge || !st.providers}>Add a provider</Button>
        <Button size="xs" variant="default" leftSection={<Icon name="refresh" size={14} />} loading={busy} onClick={() => refresh(true)}>Refresh</Button>
        <Text size="sm" c="dimmed">{status}</Text>
      </Group>
      {!bridge && <Text size="xs" c="dimmed">API keys can be added in the desktop app only: it keeps them encrypted in the macOS Keychain.</Text>}
      <ClaudeCodeCard enabled={providerEnabled(st.settings, CLAUDE_CODE)} onToggle={(on) => toggle(CLAUDE_CODE, on)} />
      <OpenCodeCard p={(st.providers ?? []).find((x) => x.id === OPENCODE_CLI)} enabled={providerEnabled(st.settings, OPENCODE_CLI)} onToggle={(on) => toggle(OPENCODE_CLI, on)} />
      {st.providersError && (
        <Alert color="orange" variant="light" title="The chat agent did not answer">
          <Text size="sm">{st.providersError}</Text>
          <Text size="xs" c="dimmed" mt={4}>The list of providers comes from the pi agent (Node.js, built in agent/). Claude Code still works for the pipelines.</Text>
        </Alert>
      )}
      {signIns.map((p) => <SignInProviderCard key={p.id} p={p} enabled={providerEnabled(st.settings, p.id)} onToggle={(on) => toggle(p.id, on)} onChanged={() => refresh(false)} />)}
      {shown.map((p) => <KeyProviderCard key={p.id} p={p} enabled={providerEnabled(st.settings, p.id)} onToggle={(on) => toggle(p.id, on)} onChanged={() => refresh(false)} />)}
      {freeToAdd.length > 0 && (
        <Stack gap={8} mt="sm">
          <Text className="settings-section-title" fz={12}>Free models</Text>
          <Text size="xs" c="dimmed">These providers have free models (zero price in pi's catalog). Add a key from their site (free sign-up) to use them for the chat or any pipeline role.</Text>
          {freeToAdd.map((p) => <KeyProviderCard key={p.id} p={p} enabled={providerEnabled(st.settings, p.id)} onToggle={(on) => toggle(p.id, on)} onChanged={() => refresh(false)} />)}
        </Stack>
      )}
      {st.providers && shown.length === 0 && <Text size="sm" c="dimmed">No API-key providers yet. {st.providers.filter((p) => p.api_key).length} are available from pi.</Text>}
      <AddProviderModal opened={adding} onClose={() => setAdding(false)} providers={addable} onSaved={() => refresh(false)} />
    </Stack>
  )
}

function Card({ icon, iconColor, title, subtitle, subtitleColor, actions, children }: {
  icon: React.ReactNode; iconColor?: string; title: string; subtitle: React.ReactNode; subtitleColor?: string; actions?: React.ReactNode; children?: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="provider-card">
      <Group gap="md" wrap="nowrap" px="md" py="sm">
        <div className="provider-icon" style={{ color: iconColor }}>{icon}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Text fw={500}>{title}</Text>
          <Text size="sm" c={subtitleColor ?? 'dimmed'} truncate>{subtitle}</Text>
        </div>
        {actions}
        {children && (
          <ActionIcon variant="subtle" color="gray" onClick={() => setOpen(!open)} aria-label={open ? 'Collapse' : 'Expand'}>
            <Icon name="chevronDown" style={{ transform: open ? 'rotate(180deg)' : undefined, transition: 'transform 120ms' }} />
          </ActionIcon>
        )}
      </Group>
      {children && <Collapse in={open}><div style={{ padding: '0 16px 14px 66px' }}>{children}</div></Collapse>}
    </div>
  )
}

const OPENCODE_CLI = 'opencode-cli'

interface OpenCodeStatus { installed: boolean; path?: string; version?: string; error?: string; install_url: string }

/** The OpenCode CLI (opencode-pi package): installed, version, its models from `opencode models`. */
function OpenCodeCard({ p, enabled, onToggle }: { p?: ProviderInfo; enabled: boolean; onToggle: (on: boolean) => void }) {
  const [s, setS] = useState<OpenCodeStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const check = async () => {
    setChecking(true)
    try {
      setS(await api.get<OpenCodeStatus>('/api/agent/opencode'))
    } catch (e) {
      setS({ installed: false, error: errorText(e), install_url: 'https://opencode.ai' })
    } finally {
      setChecking(false)
    }
  }
  useEffect(() => {
    void check()
  }, [])
  const n = p?.models.length ?? 0
  const free = p?.free_models ?? 0
  let subtitle: string, color: string | undefined
  if (!s) [subtitle, color] = ['Checking…', undefined]
  else if (!s.installed) [subtitle, color] = ['Not installed', 'orange']
  else if (!p) [subtitle, color] = [`Version ${s.version ?? '?'} · no models found yet`, 'orange']
  else [subtitle, color] = [`Version ${s.version ?? '?'} · ${n} models${free ? ` · ${free} free` : ''}`, undefined]
  return (
    <Card icon="◇" title="OpenCode (CLI)" subtitle={subtitle} subtitleColor={color}
      actions={<Switch checked={enabled} onChange={(e) => onToggle(e.currentTarget.checked)} aria-label="Offer OpenCode for the chat and roles" />}>
      <Stack gap={8}>
        <Group gap="xs">
          <Text size="xs" c="dimmed">{s?.installed ? `Version ${s.version ?? 'unknown'}` : s?.error ?? 'Not found.'}</Text>
          <Button size="compact-xs" variant="default" onClick={check} loading={checking}>Check again</Button>
        </Group>
        {s?.path && <Text size="xs" c="dimmed">Path: <Code fz={11}>{s.path}</Code></Text>}
        {p && p.models.some((m) => m.free) && (
          <Text size="xs" c="dimmed">Free: {p.models.filter((m) => m.free).slice(0, 5).map((m) => m.name || m.id).join(', ')}{free > 5 ? `, +${free - 5} more` : ''}</Text>
        )}
        <Text size="xs" c="dimmed">
          The opencode-pi package (Settings → Packages) runs your OpenCode CLI, so OpenCode's models — the free ones without a login — can be used for the chat and any pipeline role (Settings → Agent).
          The app gives OpenCode its own data folder, so the OpenCode desktop app's database does not get in the way.{' '}
          <Anchor size="xs" onClick={() => openExternal(s?.install_url ?? 'https://opencode.ai')}>Install OpenCode <Icon name="external" size={11} style={{ verticalAlign: -1 }} /></Anchor>
        </Text>
      </Stack>
    </Card>
  )
}

function ClaudeCodeCard({ enabled, onToggle }: { enabled: boolean; onToggle: (on: boolean) => void }) {
  const st = useSettings()
  const c = st.claude
  const [checking, setChecking] = useState(false)
  const again = async () => {
    setChecking(true)
    try {
      await st.loadClaude(true)
    } finally {
      setChecking(false)
    }
  }
  let subtitle: string, color: string | undefined
  if (!c) [subtitle, color] = ['Checking…', undefined]
  else if (!c.installed) [subtitle, color] = ['Not installed', 'orange']
  else if (c.meets_minimum === false) [subtitle, color] = [`Version ${c.version} is too old (needs ${c.min_version}+)`, 'orange']
  else if (c.auth === null || c.auth === undefined) [subtitle, color] = [`Version ${c.version ?? '?'} · checks installation and version only`, undefined]
  else if (!c.auth.logged_in) [subtitle, color] = ['Not signed in', 'orange']
  else [subtitle, color] = [[c.auth.email, c.auth.plan ? c.auth.plan[0].toUpperCase() + c.auth.plan.slice(1) : c.auth.method].filter(Boolean).join(' · ') || 'Signed in', undefined]
  const needsLogin = !!c?.installed && c.auth?.logged_in === false
  return (
    <Card icon="✳" iconColor="#d97757" title="Claude Code" subtitle={subtitle} subtitleColor={color}
      actions={
        <>
          {needsLogin && <Button size="xs" variant="default" onClick={again} loading={checking}>Check sign-in</Button>}
          <Switch checked={enabled} onChange={(e) => onToggle(e.currentTarget.checked)} aria-label="Offer Claude Code for the chat" />
        </>
      }>
      <Stack gap={8}>
        <Group gap="xs">
          <Text size="xs" c="dimmed">
            {c?.installed ? `Version ${c.version ?? 'unknown'}${c.meets_minimum ? ' · meets minimum' : c.meets_minimum === false ? ` · needs ${c.min_version}+` : ''}` : c?.error ?? 'Not found.'}
          </Text>
          <Button size="compact-xs" variant="default" onClick={again} loading={checking}>Check again</Button>
        </Group>
        {c?.path && <Text size="xs" c="dimmed">Path: <Code fz={11}>{c.path}</Code></Text>}
        {needsLogin && <Text size="xs">Sign in from a terminal: <Code fz={11}>claude auth login</Code>, then check again.</Text>}
        <Text size="xs" c="dimmed">
          Install and sign in to Claude Code in your terminal. pi-ml-research starts it when needed, with your own login and billing.
          The pipelines (extraction, analysis) always use it; this switch decides whether the chat can use it too.
          {c?.auth === null ? ' This version cannot report its sign-in, so only installation and version are checked.' : ''}
          {' '}Requires v{c?.min_version ?? '2.0.0'}+. <Anchor size="xs" onClick={() => openExternal('https://claude.com/claude-code')}>Setup <Icon name="external" size={11} style={{ verticalAlign: -1 }} /></Anchor>
        </Text>
      </Stack>
    </Card>
  )
}

function KeyProviderCard({ p, enabled, onToggle, onChanged }: { p: ProviderInfo; enabled: boolean; onToggle: (on: boolean) => void; onChanged: () => void }) {
  const bridge = window.pmr?.secrets
  const [key, setKey] = useState('')
  const [err, setErr] = useState('')
  const [confirm, setConfirm] = useState(false)
  const stored = useSettings((s) => s.storedKeys.includes(p.id))
  const n = p.models.length
  let subtitle: string, color: string | undefined
  const free = p.free_models ?? 0
  const freeNote = free ? ` · ${free} free` : ''
  if (stored || p.key_set) [subtitle, color] = [`${n ? `${n} models${freeNote} · ` : ''}Key set`, undefined]
  else if (p.configured) [subtitle, color] = [`${n} models${freeNote} · from ${p.auth_source ?? 'the environment'}`, undefined]
  else if (free) [subtitle, color] = [`${free} free model${free === 1 ? '' : 's'} · add a key to use them`, 'teal']
  else [subtitle, color] = ['Not configured', 'orange']
  const replace = async () => {
    setErr('')
    try {
      await bridge!.set(p.id, key)
      setKey('')
      onChanged()
    } catch (e) {
      setErr(errorText(e))
    }
  }
  const remove = async () => {
    setErr('')
    try {
      await bridge!.delete(p.id)
      setConfirm(false)
      onChanged()
    } catch (e) {
      setErr(errorText(e))
    }
  }
  return (
    <Card icon={p.name.slice(0, 1).toUpperCase()} title={p.name} subtitle={subtitle} subtitleColor={color}
      actions={<Switch checked={enabled} onChange={(e) => onToggle(e.currentTarget.checked)} aria-label={`Offer ${p.name} for the chat`} />}>
      <Stack gap={8}>
        {free > 0 && !(stored || p.key_set || p.configured) && (
          <Text size="xs" c="dimmed">Free: {p.models.filter((m) => m.free).slice(0, 4).map((m) => m.name || m.id).join(', ')}{free > 4 ? `, +${free - 4} more` : ''}</Text>
        )}
        <Text size="xs" c="dimmed">pi provider id <Code fz={11}>{p.id}</Code>{n ? ` · ${n} models` : ''}{p.configured && !stored ? ` · configured from ${p.auth_source ?? 'the environment'}` : ''}</Text>
        {bridge ? (
          <>
            <Group gap="xs" align="flex-end">
              <PasswordInput size="xs" w={300} label={stored ? 'Replace the key' : 'API key'} placeholder="Paste a key" value={key} onChange={(e) => setKey(e.currentTarget.value)} autoComplete="off" />
              <Button size="xs" onClick={replace} disabled={!key.trim()}>Save</Button>
              {stored && (confirm
                ? <><Button size="xs" color="red" onClick={remove}>Remove the key</Button><Button size="xs" variant="subtle" onClick={() => setConfirm(false)}>Cancel</Button></>
                : <Button size="xs" variant="default" onClick={() => setConfirm(true)}>Remove key</Button>)}
            </Group>
            {err && <Text size="xs" c="red">{err}</Text>}
          </>
        ) : <Text size="xs" c="dimmed">Keys can be changed in the desktop app only.</Text>}
      </Stack>
    </Card>
  )
}

interface LoginEvent { kind: string; message?: string; url?: string; user_code?: string; prompt_id?: string; secret?: boolean }

/** A provider with a subscription sign-in (pi's own flow, e.g. Kimi Code's device code). The tokens stay in
 * the pi service's memory and the macOS Keychain (via the main process), never in the renderer. */
function SignInProviderCard({ p, enabled, onToggle, onChanged }: { p: ProviderInfo; enabled: boolean; onToggle: (on: boolean) => void; onChanged: () => void }) {
  const bridge = window.pmr?.secrets
  const [login, setLogin] = useState<string | null>(null)
  const [events, setEvents] = useState<LoginEvent[]>([])
  const [answer, setAnswer] = useState('')
  const [err, setErr] = useState('')
  useEffect(() => {
    if (!login) return
    let stop = false
    const tick = async () => {
      try {
        const r = await api.get<{ events: LoginEvent[]; done: boolean }>(`/api/agent/login/${login}`)
        if (stop) return
        setEvents(r.events)
        if (r.done) {
          setLogin(null)
          const last = r.events[r.events.length - 1]
          if (last?.kind === 'error') setErr(last.message ?? 'Sign-in failed.')
          await bridge?.syncSignIns?.()
          onChanged()
          return
        }
      } catch (e) {
        setErr(errorText(e))
        setLogin(null)
        return
      }
      setTimeout(tick, 1500)
    }
    void tick()
    return () => {
      stop = true
    }
  }, [login])
  const start = async () => {
    setErr('')
    setEvents([])
    try {
      setLogin((await api.post<{ login_id: string }>(`/api/agent/login/${p.id}`)).login_id)
    } catch (e) {
      setErr(errorText(e))
    }
  }
  const cancel = async () => {
    if (login) await api.del(`/api/agent/login/${login}`).catch(() => undefined)
    setLogin(null)
  }
  const signOut = async () => {
    setErr('')
    try {
      await api.post(`/api/agent/logout/${p.id}`)
      await bridge?.syncSignIns?.()
      onChanged()
    } catch (e) {
      setErr(errorText(e))
    }
  }
  const code = [...events].reverse().find((e) => e.kind === 'device_code' || e.kind === 'auth_url')
  const promptEv = [...events].reverse().find((e) => e.kind === 'prompt')
  const info = [...events].reverse().find((e) => e.kind === 'progress' || e.kind === 'info')
  const n = p.models.length
  const label = p.sign_in_label || `Sign in to ${p.name}`
  return (
    <Card icon={p.name.slice(0, 1).toUpperCase()} title={p.name}
      subtitle={p.signed_in ? `${n ? `${n} models · ` : ''}Signed in` : p.configured ? `${n} models · from ${p.auth_source ?? 'the environment'}` : 'Not signed in'}
      subtitleColor={p.signed_in || p.configured ? undefined : 'orange'}
      actions={<Switch checked={enabled} onChange={(e) => onToggle(e.currentTarget.checked)} aria-label={`Offer ${p.name}`} />}>
      <Stack gap={8}>
        <Text size="xs" c="dimmed">pi provider id <Code fz={11}>{p.id}</Code> · uses your subscription through the provider's own sign-in; no API key.</Text>
        {!bridge ? <Text size="xs" c="dimmed">Sign-in is available in the desktop app only: it keeps the tokens in the macOS Keychain.</Text>
          : login ? (
            <Stack gap={6}>
              {code?.user_code && <Text size="sm">Enter the code <Code fz={14}>{code.user_code}</Code> at <Anchor size="sm" onClick={() => openExternal(code.url!)}>{code.url}</Anchor></Text>}
              {code && !code.user_code && code.url && <Text size="sm"><Anchor onClick={() => openExternal(code.url!)}>Open the sign-in page</Anchor>{code.message ? ` · ${code.message}` : ''}</Text>}
              {promptEv?.prompt_id && (
                <Group gap="xs" align="flex-end">
                  <TextInput size="xs" w={300} label={promptEv.message} type={promptEv.secret ? 'password' : 'text'} value={answer} onChange={(e) => setAnswer(e.currentTarget.value)} />
                  <Button size="xs" disabled={!answer} onClick={async () => {
                    await api.post(`/api/agent/login/${login}/answer`, { prompt_id: promptEv.prompt_id, value: answer }).catch((e) => setErr(errorText(e)))
                    setAnswer('')
                  }}>Send</Button>
                </Group>
              )}
              <Group gap="xs"><Text size="xs" c="dimmed">{info?.message ?? 'Waiting for the sign-in to finish…'}</Text><Button size="compact-xs" variant="subtle" onClick={cancel}>Cancel</Button></Group>
            </Stack>
          ) : (
            <Group gap="xs">
              {p.signed_in ? <Button size="xs" variant="default" onClick={signOut}>Sign out</Button> : <Button size="xs" onClick={start}>{label}</Button>}
            </Group>
          )}
        {err && <Text size="xs" c="red">{err}</Text>}
      </Stack>
    </Card>
  )
}

function AddProviderModal({ opened, onClose, providers, onSaved }: { opened: boolean; onClose: () => void; providers: ProviderInfo[]; onSaved: () => void }) {
  const [id, setId] = useState<string | null>(null)
  const [key, setKey] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const close = () => {
    setId(null); setKey(''); setErr('')
    onClose()
  }
  const save = async () => {
    if (!id || !window.pmr?.secrets) return
    setBusy(true); setErr('')
    try {
      await window.pmr.secrets.set(id, key)
      onSaved()
      close()
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal opened={opened} onClose={close} title="Add a provider" size="md">
      <Stack>
        <Select label="Provider" placeholder={`${providers.length} providers from pi`} searchable value={id} onChange={setId} data-autofocus
          data={providers.map((p) => ({ value: p.id, label: `${p.name} (${p.models.length} models)` }))} comboboxProps={{ withinPortal: true }} />
        <PasswordInput label="API key" placeholder="Paste the key" value={key} onChange={(e) => setKey(e.currentTarget.value)} autoComplete="off"
          description="Stored encrypted with the macOS Keychain. It is never written to settings.json and never shown again." />
        {err && <Text size="sm" c="red">{err}</Text>}
        <Group justify="flex-end"><Button onClick={save} loading={busy} disabled={!id || !key.trim()}>Save</Button></Group>
      </Stack>
    </Modal>
  )
}
