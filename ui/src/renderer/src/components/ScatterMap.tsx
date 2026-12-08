// A zoomable 2D scatter map (deck.gl, orthographic). Used for the paper map and the question map.
// Scales to the ~9k NeurIPS points; reports the visible bounds so the list beside it can follow.
import { OrthographicView, type OrthographicViewState } from '@deck.gl/core'
import { ScatterplotLayer, TextLayer } from '@deck.gl/layers'
import DeckGL from '@deck.gl/react'
import { ActionIcon, Group, Tooltip } from '@mantine/core'
import { useElementSize } from '@mantine/hooks'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useIsDark } from '../lib/theme'
import { Icon } from './Icon'

export interface Point {
  id: string
  x: number
  y: number
  color: [number, number, number, number]
  radius: number
  strong?: boolean
}
export interface Bounds { minX: number; maxX: number; minY: number; maxY: number }

interface Props {
  points: Point[]
  selection: Set<string>
  focused?: string | null
  labels?: { text: string; x: number; y: number }[]
  renderHover: (id: string) => React.ReactNode
  onClick: (id: string, additive: boolean) => void
  onBoxSelect?: (ids: string[]) => void
  onBounds?: (b: Bounds) => void
  fitKey?: string
}

export function ScatterMap({ points, selection, focused, labels, renderHover, onClick, onBoxSelect, onBounds, fitKey }: Props) {
  const { ref, width, height } = useElementSize()
  const dark = useIsDark()
  const deckRef = useRef<any>(null)
  const [view, setView] = useState<OrthographicViewState>({ target: [0, 0, 0], zoom: 0 })
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null)
  const [boxMode, setBoxMode] = useState(false)
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const fitted = useRef<string | null>(null)

  const fit = () => {
    if (!points.length || !width || !height) return
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (const p of points) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y)
    }
    const w = Math.max(maxX - minX, 1e-3), h = Math.max(maxY - minY, 1e-3)
    const zoom = Math.log2(Math.min(width / w, height / h) * 0.82)
    setView({ target: [(minX + maxX) / 2, (minY + maxY) / 2, 0], zoom: Math.min(zoom, 8) })
  }

  useEffect(() => {
    const key = `${fitKey}|${points.length > 0}|${width > 0}`
    if (fitted.current !== key && points.length && width) {
      fitted.current = key
      fit()
    }
  }, [fitKey, points.length, width, height])

  useEffect(() => {
    if (!onBounds || !width || !height) return
    const s = 2 ** (view.zoom as number)
    const [cx, cy] = view.target as number[]
    onBounds({ minX: cx - width / 2 / s, maxX: cx + width / 2 / s, minY: cy - height / 2 / s, maxY: cy + height / 2 / s })
  }, [view, width, height])

  useEffect(() => {
    if (!focused) return
    const p = points.find((q) => q.id === focused)
    if (p) setView((v) => ({ ...v, target: [p.x, p.y, 0], zoom: Math.max(v.zoom as number, 3) }))
  }, [focused])

  const sorted = useMemo(() => [...points].sort((a, b) => Number(!!a.strong) - Number(!!b.strong)), [points])
  const layers = [
    new ScatterplotLayer<Point>({
      id: 'points',
      data: sorted,
      getPosition: (d) => [d.x, d.y],
      getFillColor: (d) => d.color,
      getRadius: (d) => (selection.has(d.id) || d.id === focused ? d.radius * 1.6 : d.radius),
      radiusUnits: 'pixels',
      stroked: true,
      getLineColor: (d) => (d.id === focused ? [232, 89, 12, 255] : selection.has(d.id) ? [76, 110, 245, 255] : d.strong ? (dark ? [222, 226, 230, 200] : [33, 37, 41, 200]) : [0, 0, 0, 0]),
      getLineWidth: (d) => (d.id === focused || selection.has(d.id) ? 2.5 : d.strong ? 1.2 : 0),
      lineWidthUnits: 'pixels',
      pickable: true,
      autoHighlight: true,
      highlightColor: dark ? [255, 255, 255, 70] : [255, 255, 255, 120],
      updateTriggers: { getRadius: [selection, focused], getLineColor: [selection, focused, dark], getLineWidth: [selection, focused] }
    }),
    labels && labels.length <= 40
      ? new TextLayer({
          id: 'labels', data: labels, getPosition: (d: any) => [d.x, d.y], getText: (d: any) => d.text, getSize: 12,
          getColor: dark ? [206, 212, 218, 220] : [73, 80, 87, 200], fontWeight: 600, background: true,
          getBackgroundColor: dark ? [26, 26, 26, 170] : [248, 249, 250, 170], updateTriggers: { getColor: [dark], getBackgroundColor: [dark] },
          backgroundPadding: [3, 1], characterSet: 'auto', fontFamily: '-apple-system, Helvetica, Arial'
        })
      : null
  ]

  const toWorld = (x: number, y: number): [number, number] => {
    const vp = deckRef.current?.deck?.getViewports()?.[0]
    return vp ? (vp.unproject([x, y]) as [number, number]) : [0, 0]
  }

  return (
    <div ref={ref} style={{ position: 'absolute', inset: 0 }}>
      {width > 0 && (
        <DeckGL
          ref={deckRef}
          width={width}
          height={height}
          views={new OrthographicView({ id: 'map', flipY: true })}
          viewState={view}
          onViewStateChange={({ viewState }) => setView(viewState as OrthographicViewState)}
          controller={{ dragPan: !boxMode, scrollZoom: { speed: 0.02, smooth: true }, doubleClickZoom: true }}
          layers={layers}
          getCursor={({ isHovering }) => (boxMode ? 'crosshair' : isHovering ? 'pointer' : 'grab')}
          onHover={(info) => setHover(info.object ? { id: (info.object as Point).id, x: info.x, y: info.y } : null)}
          onClick={(info, ev) => {
            if (info.object) onClick((info.object as Point).id, !!(ev?.srcEvent as MouseEvent)?.metaKey || !!(ev?.srcEvent as MouseEvent)?.shiftKey)
          }}
        />
      )}
      {boxMode && (
        <div style={{ position: 'absolute', inset: 0, cursor: 'crosshair', zIndex: 3 }}
          onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); setBox({ x0: e.clientX - r.left, y0: e.clientY - r.top, x1: e.clientX - r.left, y1: e.clientY - r.top }) }}
          onPointerMove={(e) => { if (!box) return; const r = e.currentTarget.getBoundingClientRect(); setBox({ ...box, x1: e.clientX - r.left, y1: e.clientY - r.top }) }}
          onPointerUp={() => {
            if (box && onBoxSelect) {
              const [ax, ay] = toWorld(Math.min(box.x0, box.x1), Math.min(box.y0, box.y1))
              const [bx, by] = toWorld(Math.max(box.x0, box.x1), Math.max(box.y0, box.y1))
              const [x0, x1, y0, y1] = [Math.min(ax, bx), Math.max(ax, bx), Math.min(ay, by), Math.max(ay, by)]
              onBoxSelect(points.filter((p) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1).map((p) => p.id))
            }
            setBox(null); setBoxMode(false)
          }}>
          {box && <div style={{ position: 'absolute', left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0), border: '1px dashed #4c6ef5', background: 'rgba(76,110,245,.08)' }} />}
        </div>
      )}
      {hover && !boxMode && (
        <div className="hover-card" style={{ left: Math.min(hover.x + 12, width - 330), top: Math.min(hover.y + 12, height - 120) }}>{renderHover(hover.id)}</div>
      )}
      <Group gap={4} style={{ position: 'absolute', right: 8, bottom: 8, zIndex: 4 }}>
        {onBoxSelect && (
          <Tooltip label="Box select (then ask the chat or open the lineage)">
            <ActionIcon variant={boxMode ? 'filled' : 'default'} onClick={() => setBoxMode(!boxMode)} aria-label="Box select"><Icon name="boxSelect" /></ActionIcon>
          </Tooltip>
        )}
        <Tooltip label="Fit all"><ActionIcon variant="default" onClick={fit} aria-label="Fit"><Icon name="fit" /></ActionIcon></Tooltip>
      </Group>
    </div>
  )
}
