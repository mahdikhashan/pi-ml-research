// The paper map's layout: papers stand in separate clusters, one per group (category). Inside a cluster they keep
// their relative positions from the embedding, so near papers stay near; the clusters keep their relative
// arrangement too, pushed apart until none overlap. Pure arithmetic, so it can run outside the app.

export interface Placed { id: string; x: number; y: number; group: string }
export interface Cluster { group: string; x: number; y: number; r: number; n: number }

const GAP = 1.4 // space between clusters, as a share of the unit radius
const PASSES = 300

export function groupLayout<P extends Placed>(points: P[]): { points: P[]; clusters: Cluster[] } {
  if (!points.length) return { points, clusters: [] }
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const p of points) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y) }
  // the radius of a one-paper cluster: clusters grow with the square root of their size, like an area
  const unit = (Math.max(x1 - x0, y1 - y0) || 1) / (3 * Math.sqrt(points.length))

  const members = new Map<string, P[]>()
  for (const p of points) members.set(p.group, [...(members.get(p.group) ?? []), p])
  const clusters: (Cluster & { from: { x: number; y: number }; spread: number })[] = [...members].sort(([a], [b]) => a.localeCompare(b)).map(([group, ps]) => {
    const x = ps.reduce((s, p) => s + p.x, 0) / ps.length, y = ps.reduce((s, p) => s + p.y, 0) / ps.length
    const spread = Math.max(...ps.map((p) => Math.hypot(p.x - x, p.y - y)))
    return { group, x, y, r: unit * Math.sqrt(ps.length), n: ps.length, from: { x, y }, spread }
  })

  for (let pass = 0; pass < PASSES; pass++) {
    let moved = false
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const a = clusters[i], b = clusters[j]
        const need = a.r + b.r + GAP * unit
        let dx = b.x - a.x, dy = b.y - a.y
        let d = Math.hypot(dx, dy)
        if (d >= need - 1e-9) continue
        if (d < 1e-9) { dx = Math.cos(i + j); dy = Math.sin(i + j); d = 1 } // same spot: any fixed direction
        const push = (need - Math.hypot(b.x - a.x, b.y - a.y)) / 2
        a.x -= (dx / d) * push; a.y -= (dy / d) * push
        b.x += (dx / d) * push; b.y += (dy / d) * push
        moved = true
      }
    }
    if (!moved) break
  }

  const of = new Map(clusters.map((c) => [c.group, c]))
  return {
    points: points.map((p) => {
      const c = of.get(p.group)!
      const k = c.spread > 0 ? c.r / c.spread : 0
      return { ...p, x: c.x + (p.x - c.from.x) * k, y: c.y + (p.y - c.from.y) * k }
    }),
    clusters: clusters.map(({ group, x, y, r, n }) => ({ group, x, y, r, n }))
  }
}
