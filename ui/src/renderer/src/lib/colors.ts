// One accent (clay) on the slate-and-silver palette of lib/palette.ts; muted categorical colours for categories and
// node kinds.
export const ACCENT = '#ad7061'
export const KIND_COLOR: Record<string, string> = {
  paper: '#647f9c', method: '#5f9180', dataset: '#c29a55', task: '#8f7396', question: '#c07c52', ref: '#bdbcbf'
}
export const EDGE_COLOR: Record<string, string> = {
  introduces: '#5f9180', uses: '#8a8d94', extends: '#647f9c', compares: '#d4d2d3', originates_in: '#5c636d',
  evaluates_on: '#c29a55', cites: '#93a7bd', addresses: '#bcabc0', asks: '#dcaa9c', similar_to: '#e3e1e1'
}
const CAT = ['#6f8fb3', '#6fa597', '#d2a868', '#c2748a', '#5f9aa8', '#96a66b', '#cf8a5f', '#8b7fb0', '#7fa87c', '#5b7f9e',
  '#d693a0', '#adb87a', '#e0a37a', '#a57ba3', '#84bfae', '#e0c083', '#8db3d1', '#c3cc95', '#dd918c', '#a99bc9']
const cache = new Map<string, string>()
/** Assign palette colours by category rank (largest first) so neighbours never collide. */
export function setCategoryOrder(names: string[]): void {
  cache.clear()
  names.filter((n) => n && n !== 'Unsorted').forEach((n, i) => cache.set(n, CAT[i % CAT.length]))
}
export function categoryColor(name: string | undefined): string {
  if (!name || name === 'Unsorted') return '#bdbcbf'
  if (!cache.has(name)) cache.set(name, CAT[cache.size % CAT.length])
  return cache.get(name)!
}
export function hexToRgb(hex: string, a = 255): [number, number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a]
}
