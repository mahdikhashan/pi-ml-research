// The paper and question maps, drawn on one 2D canvas.
//
// Smoothness comes from doing as little as possible per frame:
//   - Everything that depends only on the data (dots, links, the glowing regions) is built once per data change,
//     in world coordinates: dots and links as Path2D batches (one fill or stroke per colour), regions as a small
//     blurred bitmap. A frame then only sets the camera transform and replays them.
//   - One requestAnimationFrame loop with a dirty flag: input changes the camera and marks the map dirty; nothing
//     is drawn while nothing changes.
//   - The camera lives here, not in React state, so zooming and panning never re-render a component.
// The look (dark field, faint links, soft coloured regions with their names, labels that fade in as you zoom)
// follows learnharness's knowledge graph; the code is our own.

import { hexToRgb } from './colors'
import { mix, rgba } from './palette'
import type { Theme as AppTheme } from './themes'

export interface MapPoint {
  id: string
  x: number
  y: number
  color: [number, number, number, number]
  radius: number
  strong?: boolean
  /** The named group it belongs to: hovering the name lights the group up. */
  group?: string
}

export interface MapRegion { text: string; x: number; y: number; color: [number, number, number, number] }

export interface MapData {
  points: MapPoint[]
  links: [string, string][]
  regions: MapRegion[]
  /** Short names drawn next to dots once zoomed in (always, when there are few dots). */
  names?: Map<string, string>
  /** Draw each dot at its own `radius` (e.g. a question's size) instead of one small size. */
  sized?: boolean
}

export interface Camera { x: number; y: number; k: number } // screen = world * k + (x, y)

const REGION_BITMAP = 384 // pixels on the long side of the region bitmap
const REGION_BLUR = 22 // px, in that bitmap
const ZOOM_EASE = 0.22 // share of the remaining zoom done per frame: a short glide per wheel notch
const NAMES_AT = 1.8 // camera scale (relative to fit) from which dot names start to show
const MAX_NAMES = 40 // dot names drawn at most, nearest the centre first
const FEW = 40 // up to this many dots, every one is named at any zoom
const PICK_PX = 9 // a dot is hovered from this far away (screen px)
const FONT = '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace'

type Rgba = [number, number, number, number]
const css = ([r, g, b]: Rgba, a: number) => `rgba(${r}, ${g}, ${b}, ${a})`

interface Theme { field: string; link: string; dot: Rgba; dotStrong: Rgba; name: string; accent: Rgba; focus: Rgba }
const START: Theme = { field: '#171e24', link: 'rgba(138, 141, 148, 0.3)', dot: [138, 141, 148, 255], dotStrong: [200, 200, 202, 255], name: 'rgba(220, 219, 220, 0.9)', accent: [192, 130, 114, 255], focus: [200, 162, 94, 255] }

export class MapCanvas {
  private ctx: CanvasRenderingContext2D
  private w = 0
  private h = 0
  private data: MapData = { points: [], links: [], regions: [] }
  private byId = new Map<string, MapPoint>()
  private theme = START
  private dark = true
  private selection: ReadonlySet<string> = new Set()
  private focused: string | null = null
  private hover: string | null = null
  /** The group whose name is hovered: it alone is in colour. */
  private spot: string | null = null
  private nameBoxes: { text: string; box: [number, number, number, number] }[] = []
  // the camera, and where a zoom glide is heading
  cam: Camera = { x: 0, y: 0, k: 1 }
  private goal: Camera | null = null
  private kFit = 1
  // built per data change
  private dots: { color: string; path: Path2D }[] = []
  private dotsK = 0 // the camera scale the dot paths were built for
  private links = new Path2D()
  private regions: { image: HTMLCanvasElement; x: number; y: number; w: number; h: number } | null = null
  private dirty = true
  private frame = 0
  onCamera: ((c: Camera) => void) | null = null

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!
  }

  setTheme({ mode, colors: c }: AppTheme) {
    const dot = (hex: string) => hexToRgb(hex)
    this.theme = { field: c.background, link: rgba(c.muted, 0.3), dot: dot(c.muted), dotStrong: dot(mix(c.muted, c.text, 0.65)), name: rgba(c.text, 0.9), accent: dot(c.accent), focus: dot(c.warning) }
    this.dark = mode === 'dark'
    this.rebuild()
  }
  setMarks(selection: ReadonlySet<string>, focused: string | null) { this.selection = selection; this.focused = focused; this.draw() }

  setData(data: MapData) {
    this.data = data
    this.spot = null
    this.byId = new Map(data.points.map((p) => [p.id, p]))
    this.rebuild()
  }

  resize(w: number, h: number) {
    const dpr = window.devicePixelRatio || 1
    this.w = w
    this.h = h
    this.canvas.width = Math.max(1, Math.round(w * dpr))
    this.canvas.height = Math.max(1, Math.round(h * dpr))
    this.canvas.style.width = `${w}px`
    this.canvas.style.height = `${h}px`
    this.draw()
  }

  /** Frame the given points (all when none are given). */
  fit(only?: MapPoint[]) {
    const pts = only?.length ? only : this.data.points
    if (!pts.length || !this.w) return
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y) }
    // a margin all round, and more on the right when every dot is named (names run rightwards)
    const named = pts.length <= FEW && !!this.data.names
    const m = Math.min(this.w, this.h) * 0.12, right = named ? Math.min(220, this.w * 0.3) : m
    // group names are centred over their groups: leave room for half of the widest on the left
    this.ctx.font = `500 13px ${FONT}`
    const half = Math.max(0, ...this.data.regions.map((r) => this.ctx.measureText(r.text).width / 2 + 6))
    const left = Math.max(m, Math.min(half, this.w * 0.3))
    const k = Math.min((this.w - left - right) / Math.max(x1 - x0, 1e-3), (this.h - 2 * m) / Math.max(y1 - y0, 1e-3))
    this.kFit = only?.length ? this.kFit : k
    this.goal = null
    this.cam = { k, x: left + (this.w - left - right) / 2 - ((x0 + x1) / 2) * k, y: this.h / 2 - ((y0 + y1) / 2) * k }
    this.changed()
  }

  /** Centre on a point, zooming in if needed. */
  centre(id: string) {
    const p = this.byId.get(id)
    if (!p) return
    const k = Math.max(this.cam.k, this.kFit * 3)
    this.goal = { k, x: this.w / 2 - p.x * k, y: this.h / 2 - p.y * k }
    this.draw()
  }

  /** Zoom by `factor` keeping the world point under (sx, sy) in place; glides there over a few frames. */
  zoomAt(sx: number, sy: number, factor: number) {
    const from = this.goal ?? this.cam
    const k = Math.min(Math.max(from.k * factor, this.kFit * 0.2), this.kFit * 60)
    const f = k / from.k
    this.goal = { k, x: sx - (sx - from.x) * f, y: sy - (sy - from.y) * f }
    this.draw()
  }

  panBy(dx: number, dy: number) {
    this.goal = null
    this.cam = { ...this.cam, x: this.cam.x + dx, y: this.cam.y + dy }
    this.changed()
  }

  /** The dot under a screen position, if any. */
  pick(sx: number, sy: number): string | null {
    const wx = (sx - this.cam.x) / this.cam.k, wy = (sy - this.cam.y) / this.cam.k
    let best: string | null = null, bestD = Infinity
    for (const p of this.data.points) {
      const reach = (PICK_PX + p.radius) / this.cam.k
      const dx = p.x - wx, dy = p.y - wy
      if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue
      const d = dx * dx + dy * dy
      if (d < bestD && d <= reach * reach) { bestD = d; best = p.id }
    }
    return best
  }

  /** The group name under a screen position, as drawn in the last frame. */
  pickGroup(sx: number, sy: number): string | null {
    return this.nameBoxes.find(({ box: [x0, y0, x1, y1] }) => sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1)?.text ?? null
  }

  setSpot(group: string | null) {
    if (group === this.spot) return
    this.spot = group
    this.dotsK = 0
    this.regions = buildRegions(this.data.points.filter((p) => !group || p.group === group), this.data.regions)
    this.draw()
  }

  /** Bring a point into view, without moving the map when it is already there. */
  reveal(id: string) {
    const p = this.byId.get(id)
    if (!p) return
    const [x, y] = this.toScreen(p.x, p.y)
    if (x < 0 || y < 0 || x > this.w || y > this.h) this.centre(id)
  }

  setHover(id: string | null) { if (id !== this.hover) { this.hover = id; this.draw() } }

  toWorld(sx: number, sy: number): [number, number] { return [(sx - this.cam.x) / this.cam.k, (sy - this.cam.y) / this.cam.k] }
  toScreen(wx: number, wy: number): [number, number] { return [wx * this.cam.k + this.cam.x, wy * this.cam.k + this.cam.y] }

  destroy() { cancelAnimationFrame(this.frame); this.frame = 0 }

  private changed() { this.onCamera?.(this.cam); this.draw() }

  /** Ask for a frame. Several calls before it is drawn cost one frame. */
  draw() {
    this.dirty = true
    if (!this.frame) this.frame = requestAnimationFrame(() => this.paint())
  }

  // ---- built once per data or theme change --------------------------------------------------------------

  private rebuild() {
    const { points, links, regions } = this.data
    this.dotsK = 0 // built on the next frame, for its zoom
    // links
    this.links = new Path2D()
    for (const [a, b] of links) {
      const p = this.byId.get(a), q = this.byId.get(b)
      if (!p || !q) continue
      this.links.moveTo(p.x, p.y)
      this.links.lineTo(q.x, q.y)
    }
    this.regions = buildRegions(points, regions)
    this.draw()
  }

  /** Dots batched by colour, in world units that give `px` screen pixels at scale `k`. */
  private buildDots(k: number) {
    this.dotsK = k
    const grow = Math.min(1 + Math.log2(Math.max(k / this.kFit, 1)) * 0.25, 2)
    const groups = new Map<string, Path2D>()
    for (const p of [...this.data.points].sort((a, b) => Number(!!a.strong) - Number(!!b.strong))) {
      // sized dots (questions) keep their own colour, which says something about them
      const color = this.data.sized ? css(p.color, 0.9)
        : this.spot ? (p.group === this.spot ? css(p.color, 1) : css(this.theme.dot, 0.3))
        : p.group ? css(p.color, p.strong ? 0.95 : 0.7) // each group in its own colour
        : css(p.strong ? this.theme.dotStrong : this.theme.dot, p.strong ? 0.95 : 0.7)
      let path = groups.get(color)
      if (!path) groups.set(color, (path = new Path2D()))
      const r = ((this.data.sized ? p.radius * 0.6 : p.strong ? 2.1 : 1.5) * grow) / k
      path.moveTo(p.x + r, p.y)
      path.arc(p.x, p.y, r, 0, Math.PI * 2)
    }
    this.dots = [...groups].map(([color, path]) => ({ color, path }))
  }

  // ---- a frame ---------------------------------------------------------------------------------------

  private paint() {
    this.frame = 0
    if (!this.dirty || !this.w) return
    this.dirty = false
    if (this.goal) { // glide toward the zoom target
      const g = this.goal, c = this.cam
      const next = { k: c.k + (g.k - c.k) * ZOOM_EASE, x: c.x + (g.x - c.x) * ZOOM_EASE, y: c.y + (g.y - c.y) * ZOOM_EASE }
      const done = Math.abs(next.k - g.k) / g.k < 0.002 && Math.abs(next.x - g.x) < 0.5 && Math.abs(next.y - g.y) < 0.5
      this.cam = done ? g : next
      if (done) this.goal = null
      this.onCamera?.(this.cam)
      if (this.goal) this.draw()
    }
    const { ctx, cam, theme } = this
    const dpr = window.devicePixelRatio || 1
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = theme.field
    ctx.fillRect(0, 0, this.w, this.h)

    // world layers under one transform
    ctx.setTransform(dpr * cam.k, 0, 0, dpr * cam.k, dpr * cam.x, dpr * cam.y)
    if (this.regions) {
      const r = this.regions
      ctx.globalAlpha = this.dark ? 0.9 : 0.55
      ctx.imageSmoothingEnabled = true
      ctx.drawImage(r.image, r.x, r.y, r.w, r.h)
      ctx.globalAlpha = 1
    }
    ctx.strokeStyle = theme.link
    ctx.globalAlpha = Math.min(1, 40 / Math.sqrt(this.data.links.length + 1))
    ctx.lineWidth = 0.8 / cam.k // a hairline at any zoom
    ctx.stroke(this.links)
    ctx.globalAlpha = 1
    // dots keep their size on screen (growing a little as you zoom in): their paths are rebuilt only once the
    // zoom has moved by more than a sixth, and look the same in between
    if (!this.dotsK || Math.abs(cam.k / this.dotsK - 1) > 1 / 6) this.buildDots(cam.k)
    for (const { color, path } of this.dots) {
      ctx.fillStyle = color
      ctx.fill(path)
    }

    // screen-space marks: selection, focus, hover
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const ring = (id: string, color: Rgba, r: number, width: number) => {
      const p = this.byId.get(id)
      if (!p) return
      const [x, y] = this.toScreen(p.x, p.y)
      if (x < -20 || y < -20 || x > this.w + 20 || y > this.h + 20) return
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.strokeStyle = css(color, 1); ctx.lineWidth = width; ctx.stroke()
    }
    if (this.selection.size <= 2000) for (const id of this.selection) ring(id, theme.accent, 4.5, 1.6)
    if (this.focused) ring(this.focused, theme.focus, 6, 2)
    if (this.hover) {
      const p = this.byId.get(this.hover)
      if (p) {
        const [x, y] = this.toScreen(p.x, p.y)
        const glow = ctx.createRadialGradient(x, y, 0, x, y, 14)
        glow.addColorStop(0, css(p.color, 0.55)); glow.addColorStop(1, css(p.color, 0))
        ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(x, y, 14, 0, Math.PI * 2); ctx.fill()
      }
    }

    // names: region names when zoomed out, dot names when zoomed in, crossing over
    const zoom = cam.k / this.kFit
    // a few dots are always named; many only once zoomed in
    const dotNames = this.data.points.length <= FEW ? 1 : Math.min(Math.max((zoom - NAMES_AT) / NAMES_AT, 0), 1)
    const regionNames = this.data.points.length <= FEW ? 1 : 1 - dotNames
    const regionBoxes: [number, number, number, number][] = []
    this.nameBoxes = []
    if (regionNames > 0.01) {
      ctx.font = `500 13px ${FONT}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      const taken = regionBoxes
      for (const r of this.data.regions) {
        const [x, top] = this.toScreen(r.x, r.y)
        const y = top - 14 // above the group's highest dot, at any zoom
        if (x < -200 || y < -40 || x > this.w + 200 || y > this.h + 40) continue
        const half = ctx.measureText(r.text).width / 2 + 6
        const box: [number, number, number, number] = [x - half, y - 11, x + half, y + 11]
        if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue
        taken.push(box)
        this.nameBoxes.push({ text: r.text, box })
        ctx.fillStyle = this.spot && this.spot !== r.text ? css(this.theme.dot, 0.55 * regionNames) : css(lighten(r.color, this.dark ? 0.35 : -0.25), 0.95 * regionNames)
        ctx.fillText(r.text, x, y)
      }
    }
    if (dotNames > 0.01 && this.data.names) {
      ctx.font = `400 11px ${FONT}`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = theme.name
      ctx.globalAlpha = dotNames
      const onScreen: [number, number, string][] = []
      for (const p of this.data.points) {
        const [x, y] = this.toScreen(p.x, p.y)
        if (x > -10 && y > -10 && x < this.w + 10 && y < this.h + 10) onScreen.push([x, y, p.id])
      }
      onScreen.sort((a, b) => Math.hypot(a[0] - this.w / 2, a[1] - this.h / 2) - Math.hypot(b[0] - this.w / 2, b[1] - this.h / 2))
      // nearest the centre first; a title that would touch one already drawn is left out
      const taken: [number, number, number, number][] = regionNames > 0.3 ? [...regionBoxes] : []
      let drawn = 0
      for (const [x, y, id] of onScreen) {
        if (drawn >= MAX_NAMES) break
        const full = this.data.names.get(id)
        if (!full) continue
        const name = full.length > 42 ? `${full.slice(0, 41)}…` : full
        const box: [number, number, number, number] = [x + 4, y - 8, x + 8 + ctx.measureText(name).width, y + 8]
        if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue
        taken.push(box)
        drawn++
        ctx.fillText(name, x + 6, y)
      }
      ctx.globalAlpha = 1
    }
  }
}

function lighten([r, g, b, a]: Rgba, f: number): Rgba {
  const t = f >= 0 ? 255 : 0, m = Math.abs(f)
  return [r + (t - r) * m, g + (t - g) * m, b + (t - b) * m, a]
}

/** The coloured glow behind each group of dots: every dot is splatted in its group's colour into a small bitmap of
 *  the world, which is then blurred. Concave groups come out right, and a frame costs one image draw. */
function buildRegions(points: MapPoint[], regions: MapRegion[]) {
  if (!points.length || typeof document === 'undefined') return null
  void regions
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const p of points) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y) }
  const span = Math.max(x1 - x0, y1 - y0, 1e-3)
  const pad = span * 0.18
  x0 -= pad; y0 -= pad; x1 += pad; y1 += pad
  const scale = REGION_BITMAP / Math.max(x1 - x0, y1 - y0)
  const w = Math.max(8, Math.round((x1 - x0) * scale)), h = Math.max(8, Math.round((y1 - y0) * scale))
  const splat = document.createElement('canvas')
  splat.width = w; splat.height = h
  const g = splat.getContext('2d')!
  // each dot adds a little of its own colour; dense groups glow more
  const dot = Math.max(2, REGION_BITMAP / 60)
  for (const p of points) {
    g.fillStyle = css(p.color, Math.min(0.35, 4 / Math.sqrt(points.length)))
    g.beginPath(); g.arc((p.x - x0) * scale, (p.y - y0) * scale, dot, 0, Math.PI * 2); g.fill()
  }
  const out = document.createElement('canvas')
  out.width = w; out.height = h
  const o = out.getContext('2d')!
  o.filter = `blur(${REGION_BLUR}px)`
  o.drawImage(splat, 0, 0)
  o.filter = 'none'
  return { image: out, x: x0, y: y0, w: w / scale, h: h / scale }
}
