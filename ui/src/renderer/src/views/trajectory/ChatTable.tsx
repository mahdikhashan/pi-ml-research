// A table in a chat reply. It looks as before; on hover a bar offers to open it in the Files page (a tab with search
// and sorting), to save it with the research, or to download it as CSV.
import { ActionIcon, Group, Tooltip } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import { useMemo, useState, type ReactNode } from 'react'
import { Icon } from '../../components/Icon'
import { api } from '../../lib/api'
import { useStore } from '../../lib/store'
import { download, fileName, readTable, tableTitle, toCsv, type TableDoc } from '../../lib/tables'

export function ChatTable({ node, children }: { node: any; children?: ReactNode }) {
  const read = useMemo(() => readTable(node), [node])
  const [saved, setSaved] = useState<string | null>(null) // the id it was saved as
  if (!read) return <table>{children}</table>
  const doc = (): TableDoc => ({ id: saved ?? `tmp-${Date.now()}`, title: tableTitle(read.columns), ...read, saved: !!saved })
  const save = async () => {
    const t = doc()
    try {
      const slug = useStore.getState().slug
      const r = await api.post<{ id: string }>(`/api/r/${slug}/tables`, { title: t.title, columns: t.columns, rows: t.rows })
      setSaved(r.id)
      await useStore.getState().refreshTables()
      notifications.show({ title: 'Table saved', message: 'It is in the Files list, under Tables.' })
    } catch (e) {
      notifications.show({ color: 'red', title: 'Could not save the table', message: String((e as Error).message ?? e) })
    }
  }
  return (
    <div className="chat-table">
      <Group className="chat-table-bar" gap={2} wrap="nowrap">
        <Tooltip label="Open in Files"><ActionIcon size="sm" variant="default" aria-label="Open the table in Files" onClick={() => {
          const t = doc()
          useStore.getState().openTable(saved ? useStore.getState().savedTables.find((x) => x.id === saved) ?? t : t)
        }}><Icon name="external" size={13} /></ActionIcon></Tooltip>
        <Tooltip label={saved ? 'Saved with this research' : 'Save with this research'}><ActionIcon size="sm" variant="default" aria-label="Save the table" disabled={!!saved} onClick={() => void save()}><Icon name={saved ? 'check' : 'add'} size={13} /></ActionIcon></Tooltip>
        <Tooltip label="Download as CSV"><ActionIcon size="sm" variant="default" aria-label="Download the table as CSV" onClick={() => download(fileName(tableTitle(read.columns)), toCsv(read))}><Icon name="download" size={13} /></ActionIcon></Tooltip>
      </Group>
      <table>{children}</table>
    </div>
  )
}
