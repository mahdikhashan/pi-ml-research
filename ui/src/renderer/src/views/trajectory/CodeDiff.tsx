// What a code step changed, as GitHub shows it: removed lines in red, added ones in green, a few lines around each
// change, coloured by the file's syntax.
import { Anchor, Group, Loader, Text } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import { api, enc } from '../../lib/api'
import { highlightLines } from '../../lib/highlight'
import { useStore } from '../../lib/store'

type Op = [tag: 'equal' | 'replace' | 'delete' | 'insert', i1: number, i2: number, j1: number, j2: number]
interface Diff { path: string; new_file: boolean; removed: boolean; before: string; after: string; hunks: Op[][] }
interface Row { sign: ' ' | '+' | '-' | '@'; old?: number; new?: number; html: string }

const FIRST = 200 // lines drawn before "Show all"

export function CodeDiff({ stepId }: { stepId: string }) {
  const slug = useStore((s) => s.slug)
  const [diff, setDiff] = useState<Diff | null>(null)
  const [error, setError] = useState('')
  const [all, setAll] = useState(false)
  useEffect(() => {
    let live = true
    setDiff(null); setError(''); setAll(false)
    api.get<Diff>(`/api/r/${slug}/code/diff?step=${enc(stepId)}`).then((d) => live && setDiff(d), (e) => live && setError(String((e as Error).message ?? e)))
    return () => { live = false }
  }, [slug, stepId])

  const { rows, added, removed } = useMemo(() => {
    const rows: Row[] = []
    let added = 0, removed = 0
    if (diff) {
      const before = diff.before ? highlightLines(diff.path, diff.before) : []
      const after = diff.after ? highlightLines(diff.path, diff.after) : []
      for (const hunk of diff.hunks) {
        const [first, last] = [hunk[0], hunk[hunk.length - 1]]
        rows.push({ sign: '@', html: `@@ -${first[1] + 1},${last[2] - first[1]} +${first[3] + 1},${last[4] - first[3]} @@` })
        for (const [tag, i1, i2, j1, j2] of hunk) {
          if (tag === 'equal') { for (let i = i1; i < i2; i++) rows.push({ sign: ' ', old: i + 1, new: j1 + i - i1 + 1, html: after[j1 + i - i1] ?? '' }); continue }
          for (let i = i1; i < i2; i++) { rows.push({ sign: '-', old: i + 1, html: before[i] ?? '' }); removed++ }
          for (let j = j1; j < j2; j++) { rows.push({ sign: '+', new: j + 1, html: after[j] ?? '' }); added++ }
        }
      }
    }
    return { rows, added, removed }
  }, [diff])

  if (error) return <Text size="xs" c="red">{error}</Text>
  if (!diff) return <Loader size="xs" />
  return (
    <div className="diff">
      <Group gap={8} className="diff-head" wrap="nowrap">
        <Anchor size="xs" ff="monospace" truncate onClick={() => { useStore.setState({ file: { path: diff.path, n: Date.now() } }); useStore.getState().openPage('files') }}>{diff.path}</Anchor>
        <Text size="xs" c="dimmed">{diff.removed ? 'deleted' : diff.new_file ? 'new file' : ''}</Text>
        <Text size="xs" c="teal" ml="auto">+{added}</Text>
        <Text size="xs" c="red">−{removed}</Text>
      </Group>
      {!rows.length ? <Text size="xs" c="dimmed" p="xs">No line changed.</Text> : (
        <pre className="diff-code">
          <code>
            {(all ? rows : rows.slice(0, FIRST)).map((r, i) => (
              <span key={i} className={`diff-line${r.sign === '+' ? ' add' : r.sign === '-' ? ' del' : r.sign === '@' ? ' at' : ''}`}>
                <span className="diff-no">{r.old}</span><span className="diff-no">{r.new}</span><span className="diff-sign">{r.sign === '@' ? '' : r.sign}</span>
                {/* highlight.js escapes the file's text, so the only tags here are its own */}
                <span dangerouslySetInnerHTML={{ __html: r.html }} />{'\n'}
              </span>
            ))}
          </code>
        </pre>
      )}
      {!all && rows.length > FIRST && <Anchor component="button" size="xs" p={6} onClick={() => setAll(true)}>Show all {rows.length} lines</Anchor>}
    </div>
  )
}
