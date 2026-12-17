// A table from the chat, as a page of its own: search the rows, sort by a column, copy or download it as CSV, and
// keep it with the research (saved tables are listed in the Files tree).
import { ActionIcon, Button, Group, Text, TextInput, Tooltip } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useMemo, useState } from 'react'
import { Icon } from '../components/Icon'
import { copyText } from '../lib/popout'
import { useStore } from '../lib/store'
import { download, fileName, sortRows, toCsv, type TableDoc } from '../lib/tables'

export function TableView({ doc }: { doc: TableDoc }) {
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<{ col: number; dir: 'asc' | 'desc' } | null>(null)
  const [copied, setCopied] = useState(false)
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const found = needle ? doc.rows.filter((r) => r.some((c) => c.toLowerCase().includes(needle))) : doc.rows
    return sort ? sortRows(found, sort.col, sort.dir) : found
  }, [doc.rows, q, sort])
  const fail = (title: string) => (e: unknown) => notifications.show({ color: 'red', title, message: String((e as Error).message ?? e) })
  const toggle = (col: number) => setSort((s) => (s?.col !== col ? { col, dir: 'asc' } : s.dir === 'asc' ? { col, dir: 'desc' } : null))
  return (
    <div className="table-view">
      <Group gap={6} px="sm" py={6} wrap="nowrap">
        <TextInput size="xs" placeholder="Search" leftSection={<Icon name="search" size={13} />} value={q} onChange={(e) => setQ(e.currentTarget.value)} aria-label="Search the table" style={{ flex: 1, minWidth: 0 }} />
        <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>{rows.length === doc.rows.length ? `${rows.length} rows` : `${rows.length} of ${doc.rows.length}`}</Text>
        <Tooltip label={copied ? 'Copied' : 'Copy as CSV'}>
          <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Copy as CSV"
            onClick={() => void copyText(toCsv({ columns: doc.columns, rows })).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })}><Icon name={copied ? 'check' : 'copy'} size={14} /></ActionIcon>
        </Tooltip>
        <Tooltip label="Download as CSV">
          <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Download as CSV" onClick={() => download(fileName(doc.title), toCsv({ columns: doc.columns, rows }))}><Icon name="download" size={14} /></ActionIcon>
        </Tooltip>
        {doc.saved ? (
          <Tooltip label="Remove it from this research">
            <Button size="compact-xs" variant="default" onClick={() => void useStore.getState().deleteTable(doc.id).catch(fail('Could not delete the table'))}>Delete</Button>
          </Tooltip>
        ) : (
          <Tooltip label="Keep it with this research">
            <Button size="compact-xs" variant="default" onClick={() => void useStore.getState().saveTable(doc.id).catch(fail('Could not save the table'))}>Save</Button>
          </Tooltip>
        )}
      </Group>
      <div className="table-scroll">
        <table className="table-grid">
          <thead>
            <tr>
              {doc.columns.map((c, i) => (
                <th key={i} aria-sort={sort?.col === i ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" onClick={() => toggle(i)} title="Sort">
                    {c}{sort?.col === i && <Icon name="chevronDown" size={11} style={sort.dir === 'asc' ? { transform: 'rotate(180deg)' } : undefined} />}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}
          </tbody>
        </table>
        {!rows.length && <Text size="sm" c="dimmed" p="md">{doc.rows.length ? 'No row matches.' : 'This table has no rows.'}</Text>}
      </div>
    </div>
  )
}
