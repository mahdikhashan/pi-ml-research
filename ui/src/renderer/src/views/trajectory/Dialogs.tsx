// Toolbar dialogs of the Trajectory view: New branch, Ask question, Add method, Add dataset, Add eval, Fork, Merge, Checkout.
// Each one is a single request to the trajectory API under /api/r/{slug} (branches, questions, methods, fork, merge, checkout).
import { Button, Group, Modal, MultiSelect, SegmentedControl, Select, Stack, Switch, Text, TextInput, Textarea } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/api'
import { useStore, startChat, type DialogKind, type DialogState } from '../../lib/store'
import { shortId, truncate } from '../../lib/trajectory'
import type { Branch, Step } from '../../lib/types'

export type { DialogKind, DialogState }

const fail = (title: string) => (e: unknown) => notifications.show({ color: 'red', title, message: String((e as Error)?.message ?? e).slice(0, 300) })

function useRun() {
  const [busy, setBusy] = useState(false)
  const run = async (title: string, f: () => Promise<void>) => {
    setBusy(true)
    try { await f() } catch (e) { fail(title)(e) } finally { setBusy(false) }
  }
  return { busy, run }
}

function StepLabel({ id }: { id?: string }) {
  const step = useStore((s) => s.trajectory?.steps.find((x) => x.id === id))
  if (!step) return <Text size="xs" c="dimmed">From the tip</Text>
  return <Text size="xs" c="dimmed">From step <b>{shortId(step.id)}</b> “{truncate(step.title, 70)}” on {step.branch}</Text>
}

export function TrajectoryDialogs({ dlg, onClose }: { dlg: DialogState | null; onClose: () => void }) {
  return (
    <>
      <NewBranch opened={dlg?.kind === 'branch'} from={dlg?.from} onClose={onClose} />
      <AskQuestion opened={dlg?.kind === 'question'} from={dlg?.from} onClose={onClose} />
      <AddMethod opened={dlg?.kind === 'method'} from={dlg?.from} onClose={onClose} />
      <AddDataset opened={dlg?.kind === 'dataset'} from={dlg?.from} onClose={onClose} />
      <AddEval opened={dlg?.kind === 'eval'} from={dlg?.from} onClose={onClose} />
      <Fork opened={dlg?.kind === 'fork'} from={dlg?.from} onClose={onClose} />
      <Merge opened={dlg?.kind === 'merge'} source={dlg?.branch} onClose={onClose} />
      <Checkout opened={dlg?.kind === 'checkout'} branch={dlg?.branch} onClose={onClose} />
    </>
  )
}

async function after(step?: Step) {
  const s = useStore.getState()
  await s.refreshTrajectory()
  if (step) s.selectStep(step.id)
}

function NewBranch({ opened, from, onClose }: { opened: boolean; from?: string; onClose: () => void }) {
  const slug = useStore((s) => s.slug)
  const [name, setName] = useState('')
  const [title, setTitle] = useState('')
  const [checkout, setCheckout] = useState(true)
  const { busy, run } = useRun()
  useEffect(() => { if (opened) { setName(''); setTitle('') } }, [opened])
  const submit = () => run('Could not create the branch', async () => {
    const b = await api.post<Branch>(`/api/r/${slug}/branches`, { name: name.trim(), ...(from ? { from } : {}), kind: 'branch', ...(title.trim() ? { title: title.trim() } : {}), checkout })
    await after()
    if (b?.head) useStore.getState().selectStep(b.head)
    if (checkout) startChat()
    onClose()
  })
  return (
    <Modal opened={opened} onClose={onClose} title="New branch">
      <Stack>
        <StepLabel id={from} />
        <TextInput label="Name" placeholder="e.g. explore-ssm" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus
          onKeyDown={(e) => e.key === 'Enter' && name.trim() && submit()} />
        <TextInput label="Title" description="Optional: what this line of inquiry is about" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <Switch label="Check it out" checked={checkout} onChange={(e) => setCheckout(e.currentTarget.checked)} />
        <Group justify="flex-end"><Button onClick={submit} loading={busy} disabled={!name.trim()}>Create branch</Button></Group>
      </Stack>
    </Modal>
  )
}

function AskQuestion({ opened, from, onClose }: { opened: boolean; from?: string; onClose: () => void }) {
  const slug = useStore((s) => s.slug)
  const [question, setQuestion] = useState('')
  const [label, setLabel] = useState('')
  const { busy, run } = useRun()
  useEffect(() => { if (opened) { setQuestion(''); setLabel('') } }, [opened])
  const submit = () => run('Could not add the question', async () => {
    const r = await api.post<{ branch: Branch; step: Step }>(`/api/r/${slug}/questions`, { question: question.trim(), ...(label.trim() ? { label: label.trim() } : {}), ...(from ? { from } : {}) })
    await after(r.step)
    notifications.show({ title: `Branch ${r.branch?.name ?? ''} checked out`, message: 'Your question opens a new line of inquiry.' })
    startChat()
    onClose()
  })
  return (
    <Modal opened={opened} onClose={onClose} title="Ask a question" size="lg">
      <Stack>
        <StepLabel id={from} />
        <Textarea label="Question" placeholder="e.g. Is pre-LN better than post-LN for long sequences?" autosize minRows={2} value={question} data-autofocus
          onChange={(e) => setQuestion(e.currentTarget.value)} />
        <TextInput label="Short label" description="Optional; names the branch q/<label>" value={label} onChange={(e) => setLabel(e.currentTarget.value)} />
        <Text size="xs" c="dimmed">Creates and checks out a q/ branch with a question step. The question joins the research as your own.</Text>
        <Group justify="flex-end"><Button onClick={submit} loading={busy} disabled={!question.trim()}>Ask</Button></Group>
      </Stack>
    </Modal>
  )
}

function AddMethod({ opened, from, onClose }: { opened: boolean; from?: string; onClose: () => void }) {
  const slug = useStore((s) => s.slug)
  const nodes = useStore((s) => s.nodes)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [formalization, setFormalization] = useState('')
  const [buildsOn, setBuildsOn] = useState<string[]>([])
  const [basis, setBasis] = useState<'method' | 'citation'>('method')
  const { busy, run } = useRun()
  useEffect(() => { if (opened) { setName(''); setDescription(''); setFormalization(''); setBuildsOn([]); setBasis('method') } }, [opened])
  const options = useMemo(() => {
    const groups: Record<string, { value: string; label: string }[]> = { Methods: [], Papers: [] }
    for (const n of Object.values(nodes)) {
      if (n.kind === 'method') groups.Methods.push({ value: n.id, label: truncate(n.label, 90) })
      else if (n.kind === 'paper') groups.Papers.push({ value: n.id, label: truncate(n.label, 90) })
    }
    return Object.entries(groups).filter(([, items]) => items.length).map(([group, items]) => ({ group, items: items.sort((a, b) => a.label.localeCompare(b.label)) }))
  }, [nodes])
  const submit = () => run('Could not add the method', async () => {
    const r = await api.post<{ branch: Branch; step: Step; node_id: string }>(`/api/r/${slug}/methods`, {
      name: name.trim(), description: description.trim(), ...(formalization.trim() ? { formalization: formalization.trim() } : {}),
      builds_on: buildsOn, basis, ...(from ? { from } : {})
    })
    await after(r.step)
    notifications.show({ title: `Branch ${r.branch?.name ?? ''} checked out`, message: `Method ${r.node_id ?? name} added.` })
    startChat()
    onClose()
  })
  return (
    <Modal opened={opened} onClose={onClose} title="Add a method" size="lg">
      <Stack>
        <StepLabel id={from} />
        <TextInput label="Name" placeholder="e.g. RMS-Gate" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
        <Textarea label="Description" autosize minRows={2} value={description} onChange={(e) => setDescription(e.currentTarget.value)} />
        <Textarea label="Formalization" description="Optional: equations or pseudo-code" autosize minRows={2} value={formalization}
          styles={{ input: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 } }} onChange={(e) => setFormalization(e.currentTarget.value)} />
        <MultiSelect label="Builds on" description="Papers or methods in this research" placeholder={buildsOn.length ? '' : 'Search papers and methods'} data={options}
          value={buildsOn} onChange={setBuildsOn} searchable clearable limit={60} nothingFoundMessage="Nothing matches" comboboxProps={{ withinPortal: true }} />
        <div>
          <Text size="sm" fw={500} mb={4}>Basis of these links</Text>
          <SegmentedControl size="xs" value={basis} onChange={(v) => setBasis(v as any)}
            data={[{ value: 'method', label: 'Method (extends)' }, { value: 'citation', label: 'Citation (cites)' }]} />
        </div>
        <Text size="xs" c="dimmed">Creates and checks out an m/ branch with a method step; the method joins the graph with links to what it builds on.</Text>
        <Group justify="flex-end"><Button onClick={submit} loading={busy} disabled={!name.trim() || !description.trim()}>Add method</Button></Group>
      </Stack>
    </Modal>
  )
}

/** Picker options from the graph: nodes of the given kinds, grouped by kind. */
function useNodeOptions(kinds: Record<string, string>) {
  const nodes = useStore((s) => s.nodes)
  return useMemo(() => {
    const groups: Record<string, { value: string; label: string }[]> = Object.fromEntries(Object.values(kinds).map((g) => [g, []]))
    for (const n of Object.values(nodes)) if (kinds[n.kind]) groups[kinds[n.kind]].push({ value: n.id, label: truncate(n.label, 90) })
    return Object.entries(groups).filter(([, items]) => items.length).map(([group, items]) => ({ group, items: items.sort((a, b) => a.label.localeCompare(b.label)) }))
  }, [nodes])
}

function AddDataset({ opened, from, onClose }: { opened: boolean; from?: string; onClose: () => void }) {
  const slug = useStore((s) => s.slug)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [usedBy, setUsedBy] = useState<string[]>([])
  const { busy, run } = useRun()
  useEffect(() => { if (opened) { setName(''); setDescription(''); setUsedBy([]) } }, [opened])
  const options = useNodeOptions({ method: 'Methods', paper: 'Papers' })
  const submit = () => run('Could not add the dataset', async () => {
    const r = await api.post<{ branch: Branch; step: Step; node_id: string }>(`/api/r/${slug}/datasets`, {
      name: name.trim(), description: description.trim(), used_by: usedBy, ...(from ? { from } : {})
    })
    await after(r.step)
    notifications.show({ title: `Branch ${r.branch?.name ?? ''} checked out`, message: `Dataset ${name.trim()} added.` })
    startChat()
    onClose()
  })
  return (
    <Modal opened={opened} onClose={onClose} title="Add a dataset" size="lg">
      <Stack>
        <StepLabel id={from} />
        <TextInput label="Name" placeholder="e.g. Household tool-use tasks" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
        <Textarea label="Description" description="What it contains, size, where it comes from" autosize minRows={2} value={description} onChange={(e) => setDescription(e.currentTarget.value)} />
        <MultiSelect label="Used by" description="Methods or papers that are evaluated on it" placeholder={usedBy.length ? '' : 'Search methods and papers'} data={options}
          value={usedBy} onChange={setUsedBy} searchable clearable limit={60} nothingFoundMessage="Nothing matches" comboboxProps={{ withinPortal: true }} />
        <Text size="xs" c="dimmed">Creates and checks out a d/ branch with a dataset step; the dataset joins the graph and the gap matrix.</Text>
        <Group justify="flex-end"><Button onClick={submit} loading={busy} disabled={!name.trim() || !description.trim()}>Add dataset</Button></Group>
      </Stack>
    </Modal>
  )
}

function AddEval({ opened, from, onClose }: { opened: boolean; from?: string; onClose: () => void }) {
  const slug = useStore((s) => s.slug)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [metric, setMetric] = useState('')
  const [datasets, setDatasets] = useState<string[]>([])
  const [evaluates, setEvaluates] = useState<string[]>([])
  const { busy, run } = useRun()
  useEffect(() => { if (opened) { setName(''); setDescription(''); setMetric(''); setDatasets([]); setEvaluates([]) } }, [opened])
  const datasetOptions = useNodeOptions({ dataset: 'Datasets' })
  const targetOptions = useNodeOptions({ method: 'Methods', paper: 'Papers' })
  const submit = () => run('Could not add the eval', async () => {
    const r = await api.post<{ branch: Branch; step: Step; node_id: string }>(`/api/r/${slug}/evals`, {
      name: name.trim(), description: description.trim(), ...(metric.trim() ? { metric: metric.trim() } : {}), datasets, evaluates, ...(from ? { from } : {})
    })
    await after(r.step)
    notifications.show({ title: `Branch ${r.branch?.name ?? ''} checked out`, message: `Eval ${name.trim()} added.` })
    startChat()
    onClose()
  })
  return (
    <Modal opened={opened} onClose={onClose} title="Add an eval" size="lg">
      <Stack>
        <StepLabel id={from} />
        <TextInput label="Name" placeholder="e.g. Tool-call accuracy" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
        <Textarea label="Description" description="How the evaluation is run" autosize minRows={2} value={description} onChange={(e) => setDescription(e.currentTarget.value)} />
        <TextInput label="Metric" description="Optional" placeholder="e.g. exact match, pass@1" value={metric} onChange={(e) => setMetric(e.currentTarget.value)} />
        <MultiSelect label="Runs on" description="Datasets in this research" placeholder={datasets.length ? '' : 'Search datasets'} data={datasetOptions}
          value={datasets} onChange={setDatasets} searchable clearable limit={60} nothingFoundMessage="No dataset yet. Add one first." comboboxProps={{ withinPortal: true }} />
        <MultiSelect label="Evaluates" description="Methods or papers it scores" placeholder={evaluates.length ? '' : 'Search methods and papers'} data={targetOptions}
          value={evaluates} onChange={setEvaluates} searchable clearable limit={60} nothingFoundMessage="Nothing matches" comboboxProps={{ withinPortal: true }} />
        <Text size="xs" c="dimmed">Creates and checks out an e/ branch with an eval step; the eval joins the graph as a task linked to its datasets and the methods it scores.</Text>
        <Group justify="flex-end"><Button onClick={submit} loading={busy} disabled={!name.trim() || !description.trim()}>Add eval</Button></Group>
      </Stack>
    </Modal>
  )
}

function Fork({ opened, from, onClose }: { opened: boolean; from?: string; onClose: () => void }) {
  const slug = useStore((s) => s.slug)
  const research = useStore((s) => s.researches.find((r) => r.slug === s.slug))
  const [name, setName] = useState('')
  const [made, setMade] = useState<string | null>(null)
  const { busy, run } = useRun()
  useEffect(() => { if (opened) { setName(research ? `${research.name} (fork)` : ''); setMade(null) } }, [opened])
  const submit = () => run('Could not fork the research', async () => {
    const r = await api.post<{ research: string }>(`/api/r/${slug}/fork`, { name: name.trim(), ...(from ? { step: from } : {}) })
    setMade(r.research)
    await useStore.getState().loadResearches()
    await useStore.getState().refreshTrajectory()
  })
  return (
    <Modal opened={opened} onClose={onClose} title="Fork research">
      {made ? (
        <Stack>
          <Text size="sm">Created research <b>{name}</b> ({made}), seeded with the state at this step.</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>Stay here</Button>
            <Button onClick={() => { onClose(); void useStore.getState().openResearch(made) }}>Open it</Button>
          </Group>
        </Stack>
      ) : (
        <Stack>
          <StepLabel id={from} />
          <TextInput label="Name of the new research" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus
            onKeyDown={(e) => e.key === 'Enter' && name.trim() && submit()} />
          <Text size="xs" c="dimmed">A new research starts from the papers, questions and opportunities at this step. Both list each other under Forks.</Text>
          <Group justify="flex-end"><Button onClick={submit} loading={busy} disabled={!name.trim()}>Fork</Button></Group>
        </Stack>
      )}
    </Modal>
  )
}

function Merge({ opened, source, onClose }: { opened: boolean; source?: string; onClose: () => void }) {
  const slug = useStore((s) => s.slug)
  const t = useStore((s) => s.trajectory)
  const [src, setSrc] = useState<string | null>(null)
  const [target, setTarget] = useState<string | null>('main')
  const { busy, run } = useRun()
  const names = t?.branches.map((b) => b.name) ?? []
  useEffect(() => {
    if (!opened) return
    const candidates = t?.branches.filter((b) => b.name !== 'main' && !b.merged_into && b.ahead > 0) ?? []
    setSrc(source && source !== 'main' ? source : candidates.find((b) => b.name === t?.checked_out)?.name ?? candidates[0]?.name ?? null)
    setTarget('main')
  }, [opened])
  const b = t?.branches.find((x) => x.name === src)
  const submit = () => run('Could not merge', async () => {
    const r = await api.post<{ step: Step }>(`/api/r/${slug}/merge`, { source: src, target: target || 'main' })
    await after(r.step)
    startChat()
    onClose()
  })
  return (
    <Modal opened={opened} onClose={onClose} title="Merge">
      <Stack>
        <Select label="Merge" data={names.filter((n) => n !== target)} value={src} onChange={setSrc} allowDeselect={false} searchable />
        <Select label="Into" data={names.filter((n) => n !== src)} value={target} onChange={setTarget} allowDeselect={false} />
        {b && <Text size="xs" c="dimmed">{b.ahead} step{b.ahead === 1 ? '' : 's'} ahead of main{b.merged_into ? ` · already merged into ${b.merged_into}` : ''}. Merging adds a merge step with two parents; papers and methods are united and the branch's removals applied.</Text>}
        <Group justify="flex-end"><Button onClick={submit} loading={busy} disabled={!src || !target || src === target}>Merge</Button></Group>
      </Stack>
    </Modal>
  )
}

function Checkout({ opened, branch, onClose }: { opened: boolean; branch?: string; onClose: () => void }) {
  const t = useStore((s) => s.trajectory)
  const [name, setName] = useState<string | null>(null)
  const { busy, run } = useRun()
  useEffect(() => { if (opened) setName(branch ?? t?.checked_out ?? null) }, [opened])
  const b = t?.branches.find((x) => x.name === name)
  const submit = () => run('Could not check out', async () => {
    await useStore.getState().checkout(name!)
    if (b) useStore.getState().selectStep(b.head)
    startChat()
    onClose()
  })
  return (
    <Modal opened={opened} onClose={onClose} title="Check out">
      <Stack>
        {!branch && <Select label="Branch" data={t?.branches.map((x) => x.name) ?? []} value={name} onChange={setName} allowDeselect={false} searchable data-autofocus />}
        {branch && <Text size="sm">Check out <b>{branch}</b>?</Text>}
        <Text size="xs" c="dimmed">The research's papers, questions and opportunities become the state at the head of {name ?? 'the branch'}{b ? ` (step ${shortId(b.head)})` : ''}; the index is rebuilt. New steps land on this branch.</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={busy} disabled={!name || name === t?.checked_out}>Check out</Button>
        </Group>
      </Stack>
    </Modal>
  )
}
