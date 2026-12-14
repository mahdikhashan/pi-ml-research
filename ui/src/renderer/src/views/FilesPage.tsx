// The code written into the research's branches (the chat's write_code): the files of one branch, and the one
// being read. The agent opens a file here, highlights lines in it and edits it; the view follows each new version.
import { ActionIcon, Group, Loader, ScrollArea, Select, Text, Tooltip, UnstyledButton } from '@mantine/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { api, enc } from '../lib/api'
import { highlightLines } from '../lib/highlight'
import { useStore } from '../lib/store'

interface CodeFile { path: string; content: string; note?: string; paper_id?: string }

export function FilesPage() {
  const slug = useStore((s) => s.slug)
  const file = useStore((s) => s.file)
  const branches = useStore((s) => s.trajectory?.branches)
  const current = useStore((s) => s.trajectory?.checked_out)
  const tip = useStore((s) => s.trajectory?.tip) // a new step can be a new version of a file
  const branch = file?.branch ?? current
  const [files, setFiles] = useState<CodeFile[] | null>(null)
  const [copied, setCopied] = useState(false)
  const marked = useRef<HTMLSpanElement>(null)
  useEffect(() => { setFiles(null) }, [slug, branch])
  useEffect(() => {
    if (!slug || !branch) return
    let live = true
    api.get<{ files: CodeFile[] }>(`/api/r/${slug}/code?branch=${enc(branch)}`).then((r) => { if (live) setFiles(r.files) }, () => { if (live) setFiles([]) })
    return () => { live = false }
  }, [slug, branch, tip])
  const open = files?.find((f) => f.path === file?.path) ?? (file?.path ? undefined : files?.[0])
  const lines = useMemo(() => (open ? highlightLines(open.path, open.content) : []), [open?.path, open?.content])
  useEffect(() => { marked.current?.scrollIntoView({ block: 'center' }) }, [file?.n, open?.path, !!open])

  const pick = (path: string) => useStore.setState({ file: { path, branch: file?.branch, n: Date.now() } })
  const copy = async () => {
    await navigator.clipboard.writeText(open!.content)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="files-page">
      <Group gap={6} px="sm" py={6} wrap="nowrap">
        <Select size="xs" aria-label="Branch" leftSection={<Icon name="branch" size={13} />} value={branch ?? null} allowDeselect={false}
          data={(branches ?? []).map((b) => b.name)} onChange={(b) => useStore.setState({ file: { path: '', branch: b === current ? undefined : b ?? undefined, n: Date.now() } })} />
        <Text size="xs" c="dimmed" truncate style={{ flex: 1 }}>{open?.note}</Text>
        {open && (
          <Tooltip label={copied ? 'Copied' : 'Copy the file'}>
            <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => void copy()} aria-label="Copy the file"><Icon name={copied ? 'check' : 'copy'} size={14} /></ActionIcon>
          </Tooltip>
        )}
      </Group>
      {!files ? <Loader size="sm" m="md" /> : !files.length ? (
        <Text size="sm" c="dimmed" p="md">No code on this branch yet. Ask the chat to implement a method (/implement) or reproduce a paper (/reproduce).</Text>
      ) : (
        <>
          <ScrollArea.Autosize mah="30%" className="files-list">
            {files.map((f) => (
              <UnstyledButton key={f.path} className={`files-row${f.path === open?.path ? ' on' : ''}`} aria-current={f.path === open?.path} onClick={() => pick(f.path)}>
                <Icon name="files" size={13} /><span>{f.path}</span>
              </UnstyledButton>
            ))}
          </ScrollArea.Autosize>
          {!open ? <Text size="sm" c="dimmed" p="md">{file?.path} is not on this branch.</Text> : (
            <pre className="files-code">
              <code>
                {lines.map((line, i) => {
                  const on = file?.path === open.path && file.start !== undefined && i + 1 >= file.start && i + 1 <= (file.end ?? file.start)
                  // highlight.js escapes the file's text, so the only tags here are its own
                  return <span key={i} ref={on && i + 1 === file!.start ? marked : undefined} className={on ? 'files-line on' : 'files-line'} dangerouslySetInnerHTML={{ __html: `${line}\n` }} />
                })}
              </code>
            </pre>
          )}
        </>
      )}
    </div>
  )
}
