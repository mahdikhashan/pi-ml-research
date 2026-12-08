import { Badge, Button, Group, Modal, Radio, Stack, Text, TextInput, Textarea } from '@mantine/core'
import { useState } from 'react'
import { api } from '../lib/api'
import { consumeResearchName, suggestedResearchName } from '../lib/researchName'
import { useStore } from '../lib/store'

export function NewResearchDialog({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const [name, setName] = useState('')
  const [origin, setOrigin] = useState<'empty' | 'whole_graph' | 'data'>('empty')
  const [data, setData] = useState<'neurips-2026' | 'list'>('list')
  const [inputs, setInputs] = useState('')
  const [busy, setBusy] = useState(false)
  const researches = useStore((s) => s.researches)
  // Same suggestion for the whole session; renewed only once a research is created with it.
  const suggested = suggestedResearchName(researches.map((r) => r.name))
  const create = async () => {
    setBusy(true)
    try {
      const usesSuggestion = !name.trim()
      const body: any = { name: name.trim() || suggested, origin }
      if (origin === 'data') body.data = data === 'neurips-2026' ? { kind: 'neurips-2026' } : { kind: 'list', inputs: inputs.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean) }
      const r = await api.post<{ slug: string }>('/api/researches', body)
      await useStore.getState().loadResearches()
      await useStore.getState().openResearch(r.slug)
      if (usesSuggestion) consumeResearchName()
      onClose()
      setName(''); setInputs('')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal opened={opened} onClose={onClose} title="New research" size="lg">
      <Stack>
        <TextInput label="Name" placeholder={suggested} value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
        <Radio.Group label="Start from" value={origin} onChange={(v) => setOrigin(v as any)}>
          <Stack gap={6} mt={6}>
            <Radio value="empty" label="Empty — add papers one by one or in groups" />
            <Radio value="whole_graph" label="The whole graph — every paper already in your library (no new extraction)" />
            <Radio value="data" label="Data — a corpus or a list of papers" />
          </Stack>
        </Radio.Group>
        {origin === 'data' && (
          <Radio.Group value={data} onChange={(v) => setData(v as any)}>
            <Stack gap={6}>
              <Radio value="list" label="A list of arXiv ids, URLs, titles or BibTeX" />
              {data === 'list' && <Textarea autosize minRows={4} placeholder={'1706.03762\nhttps://arxiv.org/abs/1810.04805\nRoBERTa: A Robustly Optimized BERT Pretraining Approach'} value={inputs} onChange={(e) => setInputs(e.currentTarget.value)} />}
              <Radio value="neurips-2026" label="NeurIPS 2026 — 9,094 papers, 882 research questions, 300 checked answers (downloads ~60 MB)" />
              {data === 'neurips-2026' && <Text size="xs" c="dimmed">From mahdikhashan/neurips-2026-mcp-server (data: jalammar.github.io/neurips_2026). All its text was written by language models from titles and abstracts. The dataset has no licence yet; it stays on this machine.</Text>}
            </Stack>
          </Radio.Group>
        )}
        <Group justify="flex-end"><Button onClick={create} loading={busy}>Create</Button></Group>
      </Stack>
    </Modal>
  )
}

export function AddPapersDialog({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const slug = useStore((s) => s.slug)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [paths, setPaths] = useState<string[]>([])
  const [drag, setDrag] = useState(false)
  const submit = async () => {
    if (!slug) return
    const inputs = [...text.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean), ...paths]
    if (inputs.length) await api.post(`/api/r/${slug}/papers`, { inputs })
    if (files.length) await api.upload(`/api/r/${slug}/upload`, files)
    setText(''); setFiles([]); setPaths([])
    onClose()
  }
  const pick = async () => {
    if (window.pmr) setPaths([...paths, ...(await window.pmr.pickPdfs())])
  }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDrag(false)
    const pdfs = [...e.dataTransfer.files].filter((f) => f.name.toLowerCase().endsWith('.pdf'))
    if (window.pmr) setPaths([...paths, ...pdfs.map((f) => window.pmr!.pathForFile(f))])
    else setFiles([...files, ...pdfs])
  }
  return (
    <Modal opened={opened} onClose={onClose} title="Add papers" size="lg">
      <Stack onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
        style={{ outline: drag ? '2px dashed var(--pmr-accent)' : undefined, borderRadius: 6 }}>
        <Textarea label="arXiv ids, URLs or titles — one per line" autosize minRows={5} value={text} data-autofocus
          placeholder={'1706.03762\n1810.04805\nhttps://arxiv.org/abs/2010.11929'} onChange={(e) => setText(e.currentTarget.value)} />
        <Group>
          <Button variant="default" size="xs" onClick={pick} disabled={!window.pmr}>Choose PDFs…</Button>
          <Text size="xs" c="dimmed">or drop PDF files here</Text>
        </Group>
        {[...paths, ...files.map((f) => f.name)].map((p) => <Badge key={p} variant="light" tt="none">{p.split('/').pop()}</Badge>)}
        <Text size="xs" c="dimmed">Each paper is read in full by Claude Code (about a minute each, a few run in parallel). It appears on the map and in the graph as soon as it is done. Papers already in your library are reused without a new extraction.</Text>
        <Group justify="flex-end"><Button onClick={submit}>Add</Button></Group>
      </Stack>
    </Modal>
  )
}
