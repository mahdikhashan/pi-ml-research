// Tables from the chat: read out of a reply's Markdown, shown in the Files page, saved with the research.

/** A table as text: the header, then the rows. `saved` tables live with the research (`id` from the backend). */
export interface TableDoc { id: string; title: string; columns: string[]; rows: string[][]; saved: boolean }

/** The text of a hast node, a line break as a space. */
function text(n: any): string {
  if (n.type === 'text') return n.value
  if (n.tagName === 'br') return ' '
  return (n.children ?? []).map(text).join('')
}

function elements(n: any, tag: string, out: any[] = []): any[] {
  for (const c of n.children ?? []) {
    if (c.type !== 'element') continue
    if (c.tagName === tag) out.push(c)
    else elements(c, tag, out)
  }
  return out
}

/** The columns and rows of a `<table>` hast node (react-markdown's `node`), or null when it has no header. */
export function readTable(node: any): { columns: string[]; rows: string[][] } | null {
  const trs = elements(node, 'tr')
  const head = trs.find((tr) => elements(tr, 'th').length)
  if (!head) return null
  const columns = elements(head, 'th').map((c) => text(c).trim())
  const rows = trs.filter((tr) => tr !== head).map((tr) => elements(tr, 'td').map((c) => text(c).trim()))
  return { columns, rows: rows.map((r) => columns.map((_, i) => r[i] ?? '')) }
}

/** A name for a table that has none: its first columns. */
export function tableTitle(columns: string[]): string {
  const t = columns.filter(Boolean).slice(0, 3).join(', ')
  return t.length > 48 ? `${t.slice(0, 47)}…` : t || 'Table'
}

const quote = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
export const toCsv = (t: { columns: string[]; rows: string[][] }): string => [t.columns, ...t.rows].map((r) => r.map(quote).join(',')).join('\n') + '\n'

/** Saves text as a file through the browser. */
export function download(name: string, content: string, type = 'text/csv'): void {
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const fileName = (title: string) => `${title.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'table'}.csv`

/** Rows sorted by a column: numbers as numbers, the rest by text, empty cells last. */
export function sortRows(rows: string[][], col: number, dir: 'asc' | 'desc'): string[][] {
  const num = (v: string) => (v.trim() !== '' && Number.isFinite(Number(v.replace(/[,%$]/g, ''))) ? Number(v.replace(/[,%$]/g, '')) : null)
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const x = a[col] ?? '', y = b[col] ?? ''
    if (!x || !y) return (x ? -1 : 0) - (y ? -1 : 0) // empty last, whatever the direction
    const nx = num(x), ny = num(y)
    return sign * (nx !== null && ny !== null ? nx - ny : x.localeCompare(y, undefined, { numeric: true }))
  })
}
