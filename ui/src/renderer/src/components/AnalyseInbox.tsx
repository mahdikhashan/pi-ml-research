// The inbox in the top bar: things waiting for the researcher to start. Today that is the analysis of the open
// research (it never starts by itself): a row with a trigger button, or its progress while it runs.
import { ActionIcon, Group, Indicator, Loader, Menu, Text, Tooltip } from '@mantine/core'
import { api } from '../lib/api'
import { useShallow } from 'zustand/react/shallow'
import { needsAnalyse, useStore } from '../lib/store'
import { Icon } from './Icon'

export function AnalyseInbox() {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ jobs: st.jobs, openPage: st.openPage, researches: st.researches, slug: st.slug, trajectory: st.trajectory, papers: st.papers })))
  const research = s.researches.find((r) => r.slug === s.slug)
  const running = Object.values(s.jobs).find((j) => j.research === s.slug && j.kind === 'analyze' && (j.status === 'running' || j.status === 'queued'))
  const pending = !!s.slug && needsAnalyse(s) && !running
  // Tasks waiting for the researcher: today the analysis of the open research.
  const count = pending ? 1 : 0
  const start = () => s.slug && api.post(`/api/r/${s.slug}/analyze`)
  return (
    <Menu position="bottom-end" offset={6} shadow="md" radius="md" width={320} withinPortal>
      <Menu.Target>
        <Tooltip label="Inbox">
          <Indicator disabled={count === 0} label={count} size={16} offset={4} color="indigo" styles={{ root: { display: 'flex' }, indicator: { fontSize: 10, fontWeight: 600, padding: '0 4px' } }}>
            <ActionIcon variant="subtle" aria-label={count ? `Inbox, ${count} waiting` : 'Inbox'}><Icon name="inbox" /></ActionIcon>
          </Indicator>
        </Tooltip>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Inbox</Menu.Label>
        {running ? (
          <Menu.Item closeMenuOnClick={false} leftSection={<Loader size={14} />} onClick={() => s.openPage('jobs')}>
            <Text size="sm">Analysing {research?.name ?? 'the research'}…</Text>
            <Text size="xs" c="dimmed">{running.step || running.status} · open the Jobs page</Text>
          </Menu.Item>
        ) : pending ? (
          // the row goes to where the chat offered it; the play button beside it starts it
          <Group gap={4} wrap="nowrap" pr={6}>
            <Menu.Item style={{ flex: 1 }} leftSection={<Icon name="analysis" size={16} />} onClick={() => useStore.setState({ centerView: 'chat', suggestAsk: Date.now() })}>
              <Text size="sm">Analyse {research?.name ?? 'the research'}</Text>
              <Text size="xs" c="dimmed">New papers or changes since the last analysis</Text>
            </Menu.Item>
            <Tooltip label="Start the analysis">
              <ActionIcon size="sm" variant="light" aria-label="Start the analysis" onClick={() => void start()}><Icon name="play" size={12} /></ActionIcon>
            </Tooltip>
          </Group>
        ) : (
          <Menu.Item disabled><Text size="sm" c="dimmed">Nothing waiting. Analysis is up to date.</Text></Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  )
}
