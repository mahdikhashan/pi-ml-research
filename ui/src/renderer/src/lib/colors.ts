// One accent (indigo) on a neutral palette; muted categorical colours for categories and node kinds.
export const ACCENT = '#4c6ef5'
export const KIND_COLOR: Record<string, string> = {
  paper: '#4c6ef5', method: '#12b886', dataset: '#f08c00', task: '#ae3ec9', question: '#e8590c', ref: '#adb5bd'
}
export const EDGE_COLOR: Record<string, string> = {
  introduces: '#12b886', uses: '#868e96', extends: '#4c6ef5', compares: '#ced4da', originates_in: '#495057',
  evaluates_on: '#f08c00', cites: '#91a7ff', addresses: '#d0bfff', asks: '#ffa94d', similar_to: '#dee2e6'
}
const CAT = ['#5c7cfa', '#20c997', '#fab005', '#e64980', '#15aabf', '#82c91e', '#fd7e14', '#7950f2', '#40c057', '#228be6',
  '#f06595', '#94d82d', '#ff922b', '#be4bdb', '#38d9a9', '#ffd43b', '#4dabf7', '#a9e34b', '#ff8787', '#9775fa']
const cache = new Map<string, string>()
/** Assign palette colours by category rank (largest first) so neighbours never collide. */
export function setCategoryOrder(names: string[]): void {
  cache.clear()
  names.filter((n) => n && n !== 'Unsorted').forEach((n, i) => cache.set(n, CAT[i % CAT.length]))
}
export function categoryColor(name: string | undefined): string {
  if (!name || name === 'Unsorted') return '#adb5bd'
  if (!cache.has(name)) cache.set(name, CAT[cache.size % CAT.length])
  return cache.get(name)!
}
export function hexToRgb(hex: string, a = 255): [number, number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a]
}
