// Method x dataset (or x task) coverage over the papers in view. Empty cells inside well-used
// rows and columns are candidate gaps; click one to ask the chat about it.
import { Badge, Group, ScrollArea, SegmentedControl, Text, Tooltip } from '@mantine/core'
import { useEffect, useState } from 'react'
import { api, enc } from '../lib/api'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../lib/store'
import { askChat } from './PaperDrawer'

interface Cov { rows: { id: string; label: string; total: number }[]; cols: { id: string; label: string; total: number }[]; cells: { row: string; col: string; count: number; papers: string[] }[] }

export function GapMatrix({ paperIds }: { paperIds: string[] | null }) {
  // only what this reads: a whole-store subscription re-rendered it on every update anywhere
  const s = useStore(useShallow((st) => ({ highlightGap: st.highlightGap, rev: st.rev, select: st.select, slug: st.slug })))
  const [rowKind, setRowKind] = useState<'method' | 'task'>('method')
  const [colKind, setColKind] = useState<'dataset' | 'task'>('dataset')
  const [cov, setCov] = useState<Cov | null>(null)
  const papersKey = paperIds ? paperIds.join(',') : ''
  useEffect(() => {
    if (!s.slug) return
    const q = `row=${rowKind}&col=${colKind}${paperIds && paperIds.length ? `&papers=${enc(papersKey)}` : ''}`
    api.get<Cov>(`/api/r/${s.slug}/coverage?${q}`).then(setCov)
  }, [s.slug, s.rev, rowKind, colKind, papersKey])
  if (!cov) return null
  const rows = cov.rows.slice(0, 30)
  const cols = cov.cols.slice(0, 24)
  const cell = new Map(cov.cells.map((c) => [`${c.row}|${c.col}`, c]))
  const max = Math.max(1, ...cov.cells.map((c) => c.count))
  const gaps = rows.flatMap((r) => cols.filter((c) => !cell.has(`${r.id}|${c.id}`) && r.total >= 2 && c.total >= 2).map((c) => [r, c]))
  return (
    <>
      <Group p="xs" gap={6} justify="space-between" style={{ borderBottom: '1px solid var(--pmr-border)' }}>
        <Text size="sm" fw={600}>Gap matrix</Text>
        <Group gap={4}>
          <SegmentedControl size="xs" value={rowKind} onChange={(v) => setRowKind(v as any)} data={['method', 'task']} />
          <Text size="xs">×</Text>
          <SegmentedControl size="xs" value={colKind} onChange={(v) => setColKind(v as any)} data={['dataset', 'task']} />
        </Group>
      </Group>
      <Text size="xs" c="dimmed" px="xs" pt={4}>{rows.length} × {cols.length}. Dashed cells: both used by ≥2 papers, never together ({gaps.length}). Click a filled cell to select its papers; an empty one to ask the chat.</Text>
      <ScrollArea style={{ flex: 1 }} p="xs">
        {rows.length === 0 || cols.length === 0 ? <Text size="xs" c="dimmed">Not enough {rowKind}s and {colKind}s in view.</Text> : (
          <table className="matrix">
            <thead><tr><th />{cols.map((c) => <th key={c.id} className="col" title={c.label}>{c.label.slice(0, 22)} <Badge size="xs" variant="transparent">{c.total}</Badge></th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <th style={{ textAlign: 'right', paddingRight: 6, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }} title={r.label}>{r.label.slice(0, 26)} <span style={{ color: 'var(--pmr-muted)' }}>{r.total}</span></th>
                  {cols.map((c) => {
                    const x = cell.get(`${r.id}|${c.id}`)
                    const gap = !x && r.total >= 2 && c.total >= 2
                    const hl = s.highlightGap && s.highlightGap.row === r.id && s.highlightGap.col === c.id
                    return (
                      <Tooltip key={c.id} label={x ? `${r.label} × ${c.label}: ${x.count} paper(s)` : `${r.label} × ${c.label}: none`} openDelay={300}>
                        <td className={`${gap ? 'gap' : ''}${hl ? ' hl' : ''}`}
                          style={{ background: x ? `rgba(76,110,245,${0.15 + 0.75 * (x.count / max)})` : undefined, color: x && x.count / max > 0.5 ? '#fff' : 'var(--pmr-text-2)' }}
                          onClick={() => x ? s.select(x.papers) : askChat(`Gap check: “${r.label}” (${r.id}) has never been used with “${c.label}” (${c.id}) among the papers in view. Is this a real, worthwhile gap? Check related work.`)}>
                          {x ? x.count : ''}
                        </td>
                      </Tooltip>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </ScrollArea>
    </>
  )
}
