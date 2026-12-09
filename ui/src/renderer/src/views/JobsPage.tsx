// Jobs page of the right-side panel: an expandable list of ingest, analysis and import jobs with
// live ticking timers, Cancel while running and Retry when failed/cancelled (see JobCard).
import { ScrollArea, Text } from '@mantine/core'
import { useMemo } from 'react'
import { JobCard } from '../components/JobCard'
import { useStore } from '../lib/store'

export function JobsPage() {
  const jobs = useStore((s) => s.jobs)
  const slug = useStore((s) => s.slug)
  const list = useMemo(() => Object.values(jobs)
    .filter((j) => !j.research || j.research === slug)
    .sort((a, b) => b.started - a.started), [jobs, slug])
  return (
    <ScrollArea style={{ flex: 1, minHeight: 0 }} p="xs">
      {!list.length && <Text size="sm" c="dimmed" p="sm">No jobs yet. Add papers or run Analyse to start them.</Text>}
      {list.map((j) => <JobCard key={j.id} job={j} />)}
    </ScrollArea>
  )
}
