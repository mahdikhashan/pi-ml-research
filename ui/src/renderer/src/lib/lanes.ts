// Lane layout for a commit list drawn like `git log --graph`: commits newest first, one row each.
// Pure: no React, no DOM. Each row gets the lane of its dot and the line segments to draw in the
// row's top half (from the row above into the dot, or straight through) and bottom half (from the
// dot to its parents, or straight through).

export interface LaneCommit {
  id: string
  /** First parent first; a merge has two. */
  parents: string[]
  color: string
}

/** A segment inside one half of a row, from lane `from` (upper edge) to lane `to` (lower edge). */
export interface LaneSeg { from: number; to: number; color: string }

export interface LaneRow {
  id: string
  lane: number
  color: string
  /** y: 0 → middle. Lines from the rows above: through-lines and children that end in this dot. */
  top: LaneSeg[]
  /** y: middle → bottom. Lines to the parents and through-lines. */
  bottom: LaneSeg[]
}

export interface LaneLayout { rows: LaneRow[]; lanes: number }

/**
 * @param commits newest first; a commit must come before its parents (children first).
 * @param colorOf colour of a parent's line when it starts in another lane (a merge's second parent).
 */
export function layoutLanes(commits: LaneCommit[], colorOf: (id: string) => string | undefined = () => undefined): LaneLayout {
  // lanes[i]: the commit id this lane is heading down to, or null when free.
  const lanes: ({ id: string; color: string } | null)[] = []
  const rows: LaneRow[] = []
  let max = 1
  const free = (skip = -1) => {
    const i = lanes.findIndex((l, k) => l === null && k !== skip)
    return i === -1 ? Math.max(lanes.length, skip + 1) : i
  }
  for (const c of commits) {
    let lane = lanes.findIndex((l) => l?.id === c.id)
    if (lane === -1) lane = free()
    const top: LaneSeg[] = []
    lanes.forEach((l, i) => {
      if (!l) return
      top.push({ from: i, to: l.id === c.id ? lane : i, color: l.color })
    })
    for (let i = 0; i < lanes.length; i++) if (lanes[i]?.id === c.id) lanes[i] = null
    while (lanes.length <= lane) lanes.push(null)

    const bottom: LaneSeg[] = []
    const started = new Set<number>()
    c.parents.forEach((p, k) => {
      const color = k === 0 ? c.color : colorOf(p) ?? c.color
      let j = lanes.findIndex((l) => l?.id === p)
      if (j === -1) {
        j = k === 0 && lanes[lane] === null ? lane : free(lane)
        while (lanes.length <= j) lanes.push(null)
        lanes[j] = { id: p, color }
        started.add(j)
      }
      bottom.push({ from: lane, to: j, color: k === 0 && !started.has(j) ? c.color : lanes[j]!.color })
    })
    lanes.forEach((l, i) => {
      if (l && !started.has(i)) bottom.push({ from: i, to: i, color: l.color })
    })
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop()
    max = Math.max(max, lane + 1, lanes.length, ...top.map((s) => s.from + 1))
    rows.push({ id: c.id, lane, color: c.color, top, bottom })
  }
  return { rows, lanes: max }
}

/** SVG path for one segment. `y0`/`y1` are the half's top and bottom. Lane centres at x(i). */
export function segPath(s: LaneSeg, x: (i: number) => number, y0: number, y1: number): string {
  const a = x(s.from)
  const b = x(s.to)
  if (a === b) return `M${a},${y0}L${b},${y1}`
  const h = y1 - y0
  return `M${a},${y0}C${a},${y0 + h * 0.75} ${b},${y0 + h * 0.25} ${b},${y1}`
}
