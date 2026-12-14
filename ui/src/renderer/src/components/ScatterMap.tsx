// A zoomable 2D map of papers or questions, drawn by lib/mapCanvas.ts. Zooming and panning stay inside the canvas
// (no React state changes); the list beside it hears about the visible area once the map is still.
import { ActionIcon, Group, Tooltip } from '@mantine/core'
import { useElementSize } from '@mantine/hooks'
import { useEffect, useMemo, useRef, useState } from 'react'
import { categoryColor, hexToRgb } from '../lib/colors'
import { MapCanvas, type MapPoint } from '../lib/mapCanvas'
import { useTheme } from '../lib/theme'
import { Icon } from './Icon'

export type Point = MapPoint
export interface Bounds { minX: number; maxX: number; minY: number; maxY: number }

interface Props {
  points: Point[]
  selection: Set<string>
  /** Zoom to these points; `n` changes with each request. */
  frame?: { ids: string[]; n: number } | null
  focused?: string | null
  /** Group names at their centres; the glow behind each group takes the colour of its dots. */
  labels?: { text: string; x: number; y: number }[]
  /** Pairs of point ids drawn as faint lines (citations). */
  links?: [string, string][]
  /** Names shown beside dots once zoomed in. */
  names?: Map<string, string>
  /** Dots drawn at their own radius. */
  sized?: boolean
  renderHover: (id: string) => React.ReactNode
  onClick: (id: string, additive: boolean) => void
  onBoxSelect?: (ids: string[]) => void
  onBounds?: (b: Bounds) => void
  fitKey?: string
}

const CLICK_SLOP = 4 // px a press may move and still be a click

export function ScatterMap({ points, selection, focused, labels, links, names, sized, renderHover, onClick, onBoxSelect, onBounds, fitKey, frame }: Props) {
  const { ref, width, height } = useElementSize()
  const theme = useTheme()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const map = useRef<MapCanvas | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const [boxMode, setBoxMode] = useState(false)
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const fitted = useRef<string | null>(null)
  const latest = useRef({ onBounds, onClick, points })
  latest.current = { onBounds, onClick, points }

  useEffect(() => {
    const m = new MapCanvas(canvasRef.current!)
    map.current = m
    // the visible area, once the camera has been still for a moment
    let still = 0
    m.onCamera = (c) => {
      window.clearTimeout(still)
      still = window.setTimeout(() => {
        const r = canvasRef.current?.getBoundingClientRect()
        if (!r || !latest.current.onBounds) return
        const [ax, ay] = m.toWorld(0, 0), [bx, by] = m.toWorld(r.width, r.height)
        latest.current.onBounds({ minX: Math.min(ax, bx), maxX: Math.max(ax, bx), minY: Math.min(ay, by), maxY: Math.max(ay, by) })
      }, 180)
      void c
    }
    return () => { window.clearTimeout(still); m.destroy(); map.current = null }
  }, [])

  // region names, biggest group first (a name that would overlap a bigger one is left out)
  const regions = useMemo(() => {
    const size = new Map<string, number>()
    for (const p of points) { const k = p.color.join(','); size.set(k, (size.get(k) ?? 0) + 1) }
    return (labels ?? []).map((l) => ({ ...l, color: hexToRgb(categoryColor(l.text)) }))
      .sort((a, b) => (size.get(b.color.slice(0, 3).join(',') + ',230') ?? 0) - (size.get(a.color.slice(0, 3).join(',') + ',230') ?? 0))
  }, [labels, points])
  useEffect(() => { map.current?.setData({ points, links: links ?? [], regions, names, sized }) }, [points, links, regions, names, sized])
  useEffect(() => { map.current?.setTheme(theme) }, [theme])
  useEffect(() => { map.current?.setMarks(selection, focused ?? null) }, [selection, focused])
  useEffect(() => { if (width && height) map.current?.resize(width, height) }, [width, height])
  useEffect(() => {
    const key = `${fitKey}|${points.length > 0}|${width > 0}`
    if (fitted.current !== key && points.length && width) {
      fitted.current = key
      map.current?.fit()
    }
  }, [fitKey, points.length, width, height])
  // selecting a paper does not move the map, unless the paper is out of view
  useEffect(() => { if (focused) map.current?.reveal(focused) }, [focused])
  // zoom to what was asked for, once per request and after the fit above
  const framed = useRef(0)
  useEffect(() => {
    if (!frame || framed.current === frame.n || !points.length || !width) return
    framed.current = frame.n
    const wanted = new Set(frame.ids)
    const only = points.filter((p) => wanted.has(p.id))
    if (only.length > 1) map.current?.fit(only)
    else { map.current?.fit(); if (only.length) map.current?.centre(only[0].id) }
  }, [frame, points, width, height])

  // wheel zooms about the cursor (a trackpad pinch arrives as a wheel with ctrlKey); listened to directly so the
  // page does not scroll
  useEffect(() => {
    const el = canvasRef.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const step = e.ctrlKey ? e.deltaY * 2.5 : e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY
      map.current?.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-Math.max(-120, Math.min(120, step)) * 0.004))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const local = (e: React.PointerEvent) => { const r = e.currentTarget.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const }
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const [x, y] = local(e)
    e.currentTarget.setPointerCapture(e.pointerId)
    if (boxMode) return setBox({ x0: x, y0: y, x1: x, y1: y })
    press.current = { x, y, moved: false }
  }
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const [x, y] = local(e)
    if (box) return setBox({ ...box, x1: x, y1: y })
    const p = press.current
    if (p && e.buttons) {
      if (!p.moved && Math.hypot(x - p.x, y - p.y) < CLICK_SLOP) return
      p.moved = true
      map.current?.panBy(e.movementX, e.movementY)
      return
    }
    const id = map.current?.pick(x, y) ?? null
    map.current?.setSpot(id ? null : map.current.pickGroup(x, y))
    map.current?.setHover(id)
    if (id !== hover) setHover(id)
    if (card.current) card.current.style.transform = `translate(${Math.min(x + 12, width - 330)}px, ${Math.min(y + 12, height - 120)}px)`
  }
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const [x, y] = local(e)
    if (box && map.current) {
      const [ax, ay] = map.current.toWorld(Math.min(box.x0, box.x1), Math.min(box.y0, box.y1))
      const [bx, by] = map.current.toWorld(Math.max(box.x0, box.x1), Math.max(box.y0, box.y1))
      onBoxSelect?.(points.filter((p) => p.x >= ax && p.x <= bx && p.y >= ay && p.y <= by).map((p) => p.id))
      setBox(null); setBoxMode(false)
      return
    }
    const p = press.current
    press.current = null
    if (p && !p.moved) {
      const id = map.current?.pick(x, y)
      if (id) latest.current.onClick(id, e.metaKey || e.shiftKey)
    }
  }

  return (
    <div ref={ref} style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
      <canvas ref={canvasRef} aria-label="Map" style={{ position: 'absolute', inset: 0, touchAction: 'none', cursor: boxMode ? 'crosshair' : hover ? 'pointer' : 'grab' }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
        onPointerLeave={() => { if (!press.current) { map.current?.setHover(null); map.current?.setSpot(null); setHover(null) } }}
        onDoubleClick={(e) => { const [x, y] = local(e as unknown as React.PointerEvent); map.current?.zoomAt(x, y, 2) }} />
      {box && <div style={{ position: 'absolute', pointerEvents: 'none', left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0), border: '1px dashed var(--pmr-accent)', background: 'rgba(173,112,97,.1)' }} />}
      <div ref={card} className="hover-card" style={{ left: 0, top: 0, display: hover && !boxMode ? undefined : 'none' }}>{hover && renderHover(hover)}</div>
      <Group gap={4} style={{ position: 'absolute', right: 8, bottom: 8, zIndex: 4 }}>
        {onBoxSelect && (
          <Tooltip label="Box select (then ask the chat or open the lineage)">
            <ActionIcon variant={boxMode ? 'filled' : 'default'} onClick={() => setBoxMode(!boxMode)} aria-label="Box select"><Icon name="boxSelect" /></ActionIcon>
          </Tooltip>
        )}
        <Tooltip label="Fit all"><ActionIcon variant="default" onClick={() => map.current?.fit()} aria-label="Fit"><Icon name="fit" /></ActionIcon></Tooltip>
      </Group>
    </div>
  )
}
