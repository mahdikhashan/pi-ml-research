// Interactive background-job card, used in the Jobs page and inline in the chat feed. Shows live
// status/step, a ticking elapsed timer (total duration once finished), progress bar, Cancel while
// queued/running and Retry when failed/cancelled, and expands inline to its output and model calls.
import { ActionIcon, Badge, Group, Loader, Progress, Text, Tooltip } from '@mantine/core'
import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Job } from '../lib/types'
import { Icon } from './Icon'

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return `${m}m ${String(s % 60).padStart(2, '0')}s`
}

export function JobCard({ job, compact = false, defaultOpen = false }: { job: Job; compact?: boolean; defaultOpen?: boolean }) {
  const slug = useStore((s) => s.slug)
  const [open, setOpen] = useState(defaultOpen)
  const [acting, setActing] = useState(false)
  const active = job.status === 'running' || job.status === 'queued'
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])

  const color = job.status === 'error' ? 'red' : job.status === 'done' ? 'teal' : job.status === 'cancelled' ? 'gray' : 'indigo'
  const detail = job.detail?.message || job.detail?.title || (job.detail?.total ? `${job.detail.done ?? 0}/${job.detail.total}` : '')
  const pct = job.detail?.total ? Math.min(100, Math.round(((job.detail.done ?? 0) / job.detail.total) * 100)) : null
  const endMs = job.finished ? job.finished * 1000 : active ? now : null
  const elapsed = endMs != null ? endMs - job.started * 1000 : 0
  const extra = job.detail ? Object.fromEntries(Object.entries(job.detail).filter(([k]) => !['message', 'title', 'done', 'total', 'cancelling'].includes(k))) : {}
  const hasExtra = Object.keys(extra).length > 0
  const canRetry = job.status === 'error' || (job.status === 'cancelled' && !!job.research && (job.kind === 'analyze' || job.kind === 'import' || (job.kind === 'ingest' && !!job.input)))

  const run = async (action: 'cancel' | 'retry') => {
    setActing(true)
    try { await api.post(`/api/jobs/${job.id}/${action}`) } finally { setActing(false) }
  }

  return (
    <div className={`job-item${open ? ' open' : ''}${compact ? ' compact' : ''}`}>
      <div className="job-head" onClick={() => setOpen(!open)}>
        {active && <Loader size="xs" color="indigo" />}
        <Badge size="xs" color={color} variant="light" style={{ flexShrink: 0 }}>
          {job.status === 'running' ? (job.step || 'running') : job.status}
        </Badge>
        <div className="job-text">
          <Text size="xs" fw={500} truncate>{job.label}</Text>
          {!compact && <Text size="xs" c={job.error ? 'red' : 'dimmed'} truncate>{job.error || detail || job.kind}</Text>}
        </div>
        {job.detail?.cancelling && active && <Text size="xs" c="dimmed">cancelling… click ✕ again to force</Text>}
        <Text size="xs" ff="monospace" c={active ? 'var(--mantine-color-indigo-6)' : 'dimmed'} style={{ flexShrink: 0 }} title={active ? 'Elapsed' : 'Duration'}>
          {fmtDuration(elapsed)}
        </Text>
        {active && (
          <Tooltip label={job.detail?.cancelling ? 'Force cancel now' : 'Cancel job'}>
            <ActionIcon size="xs" variant="subtle" color="red" disabled={acting} onClick={(e) => { e.stopPropagation(); void run('cancel') }} aria-label={job.detail?.cancelling ? 'Force cancel job' : 'Cancel job'}>
              <Icon name="close" size={13} />
            </ActionIcon>
          </Tooltip>
        )}
        {canRetry && (
          <Tooltip label="Retry job">
            <ActionIcon size="xs" variant="subtle" color="indigo" disabled={acting} onClick={(e) => { e.stopPropagation(); void run('retry') }} aria-label="Retry job">
              <Icon name="refresh" size={13} />
            </ActionIcon>
          </Tooltip>
        )}
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} color="var(--pmr-muted)" />
      </div>
      {active && pct != null && <Progress value={pct} size={2} color="indigo" animated />}
      {open && (
        <div className="job-body">
          {job.error && <Text size="xs" c="red" style={{ wordBreak: 'break-word' }}>{job.error}</Text>}
          {job.detail?.cancelling && active && <Text size="xs" c="dimmed">Cancelling — stops at the next pipeline step. Cancel again to force it now.</Text>}
          {detail && <Text size="xs">{detail}</Text>}
          {job.step && <Text size="xs" c="dimmed">Pipeline step: {job.step}</Text>}
          {hasExtra && <pre className="job-json">{JSON.stringify(extra, null, 2)}</pre>}
          {!!job.calls?.length && (
            <>
              <Text size="xs" fw={600} c="dimmed" tt="uppercase" mt={4}>Model calls</Text>
              {job.calls.map((c, i) => (
                <Group key={i} gap={6} wrap="nowrap" align="flex-start">
                  <Badge size="xs" variant="default" tt="none" style={{ flexShrink: 0 }}>{c.role}</Badge>
                  <Text size="xs" style={{ minWidth: 0, flex: 1 }}>
                    {c.model} · {fmtDuration(c.duration_ms ?? 0)}{c.cost_usd ? ` · $${c.cost_usd.toFixed(4)}` : ''}{(c.attempts ?? 1) > 1 ? ' · retried' : ''}{c.tool_calls ? ` · ${c.tool_calls} tool calls` : ''}
                    {c.error && <span style={{ color: 'var(--mantine-color-red-text)' }}> · {c.error}</span>}
                  </Text>
                </Group>
              ))}
            </>
          )}
          {!job.error && !detail && !hasExtra && !job.calls?.length && <Text size="xs" c="dimmed">No output recorded for this job yet.</Text>}
        </div>
      )}
    </div>
  )
}
