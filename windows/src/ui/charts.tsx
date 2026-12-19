import { useMemo, useRef, useState } from 'react'
import { ChartDay } from '../engine/math'
import { ChartRange } from '../engine/models'
import { HistoryPoint } from '../engine/history'
import { settings } from '../engine/settings'
import { useStores } from './common'

// Hand-drawn SVG charts: an area line with a hover cursor that draws itself in from the left.

function monotonePath(points: [number, number][]): string {
  if (points.length < 2) return ''
  const n = points.length
  const dx: number[] = []
  const slope: number[] = []
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1][0] - points[i][0])
    slope.push(dx[i] === 0 ? 0 : (points[i + 1][1] - points[i][1]) / dx[i])
  }
  const tangent = [slope[0]]
  for (let i = 1; i < n - 1; i++) tangent.push(slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2)
  tangent.push(slope[n - 2])
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) { tangent[i] = 0; tangent[i + 1] = 0; continue }
    const a = tangent[i] / slope[i]
    const b = tangent[i + 1] / slope[i]
    const h = a * a + b * b
    if (h > 9) { const t = 3 / Math.sqrt(h); tangent[i] = t * a * slope[i]; tangent[i + 1] = t * b * slope[i] }
  }
  let d = `M${points[0][0]},${points[0][1]}`
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i]
    const [x1, y1] = points[i + 1]
    const h = dx[i] / 3
    d += ` C${x0 + h},${y0 + tangent[i] * h} ${x1 - h},${y1 - tangent[i + 1] * h} ${x1},${y1}`
  }
  return d
}

function stepPath(points: [number, number][]): string {
  if (!points.length) return ''
  let d = `M${points[0][0]},${points[0][1]}`
  for (let i = 1; i < points.length; i++) d += ` H${points[i][0]} V${points[i][1]}`
  return d
}

function niceTicks(low: number, high: number, count: number): number[] {
  const span = high - low
  if (span <= 0) return [low]
  const raw = span / count
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? raw
  const ticks: number[] = []
  for (let v = Math.ceil(low / step) * step; v <= high + 1e-9; v += step) ticks.push(v)
  return ticks
}

function axisMoney(value: number): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: settings.displayCode, currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0, notation: Math.abs(value) >= 100000 ? 'compact' : 'standard' }).format(value)
}

interface Props {
  points: ChartDay[]
  range: ChartRange
  hover: ChartDay | null
  onHover: (day: ChartDay | null) => void
  height?: number
}

export function PortfolioChart({ points, range, hover, onHover, height = 250 }: Props) {
  useStores(settings)
  const ref = useRef<SVGSVGElement>(null)
  const [width, setWidth] = useState(800)
  const rate = settings.fromUSD(1)
  const geometry = useMemo(() => {
    const values = points.flatMap((p) => [p.marketValue * rate, p.costBasis * rate])
    const lowV = Math.min(...values)
    const highV = Math.max(...values)
    const pad = Math.max((highV - lowV) * 0.12, Math.max(highV * 0.02, 1))
    const low = Math.max(0, lowV - pad)
    const high = highV + pad
    const t0 = points[0].date.getTime()
    const t1 = points[points.length - 1].date.getTime()
    const plotW = width - 64
    const x = (d: Date) => ((d.getTime() - t0) / Math.max(1, t1 - t0)) * plotW
    const y = (v: number) => 8 + (1 - (v - low) / Math.max(1e-9, high - low)) * (height - 32)
    const value = points.map((p) => [x(p.date), y(p.marketValue * rate)] as [number, number])
    const cost = points.map((p) => [x(p.date), y(p.costBasis * rate)] as [number, number])
    const line = monotonePath(value)
    const area = `${line} L${value[value.length - 1][0]},${height - 24} L${value[0][0]},${height - 24} Z`
    const yTicks = niceTicks(low, high, 4)
    const xCount = range === 'd7' ? 7 : 5
    const xTicks = Array.from({ length: xCount }, (_, i) => new Date(t0 + ((t1 - t0) * i) / (xCount - 1)))
    return { x, y, line, area, cost: stepPath(cost), yTicks, xTicks, plotW }
  }, [points, width, height, rate, range])

  const label = (d: Date) => d.toLocaleDateString(undefined, range === 'all' || range === 'd365' ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' })
  const marker = hover ?? points[points.length - 1]

  return (
    <svg
      ref={(el) => {
        ;(ref as any).current = el
        if (el && Math.abs(el.clientWidth - width) > 2) setWidth(el.clientWidth)
      }}
      className="chart"
      height={height}
      onMouseMove={(event) => {
        const box = ref.current!.getBoundingClientRect()
        const px = event.clientX - box.left
        let nearest = points[0]
        let best = Infinity
        for (const p of points) {
          const distance = Math.abs(geometry.x(p.date) - px)
          if (distance < best) { best = distance; nearest = p }
        }
        if (nearest !== hover) onHover(nearest)
      }}
      onMouseLeave={() => onHover(null)}
    >
      <defs>
        <linearGradient id="area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#6beda3" stopOpacity={0.32} />
          <stop offset="100%" stopColor="#6beda3" stopOpacity={0} />
        </linearGradient>
        <linearGradient id="stroke" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#29c287" />
          <stop offset="100%" stopColor="#8cfabd" />
        </linearGradient>
      </defs>
      {geometry.yTicks.map((t) => (
        <g key={t}>
          <line className="grid" x1={0} x2={geometry.plotW} y1={geometry.y(t)} y2={geometry.y(t)} />
          <text className="axis" x={geometry.plotW + 8} y={geometry.y(t) + 3}>{axisMoney(t)}</text>
        </g>
      ))}
      {geometry.xTicks.map((t, i) => (
        <text key={i} className="axis" x={geometry.x(t)} y={height - 6} textAnchor={i === 0 ? 'start' : i === geometry.xTicks.length - 1 ? 'end' : 'middle'}>{label(t)}</text>
      ))}
      <g className="chart-reveal" key={`${range}|${points.length}|${points[0].date.getTime()}`}>
        <path d={geometry.area} fill="url(#area)" />
        <path d={geometry.cost} fill="none" stroke="rgba(255,255,255,0.45)" strokeWidth={1.3} strokeDasharray="4 4" />
        <path d={geometry.line} fill="none" stroke="url(#stroke)" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" style={{ filter: 'drop-shadow(0 0 6px rgba(107,237,163,0.35))' }} />
      </g>
      {hover && <line x1={geometry.x(hover.date)} x2={geometry.x(hover.date)} y1={8} y2={height - 24} stroke="rgba(255,255,255,0.35)" strokeDasharray="3 3" />}
      <circle cx={geometry.x(marker.date)} cy={geometry.y(marker.marketValue * rate)} r={hover ? 9 : 7} fill="rgba(107,237,163,0.22)" />
      <circle cx={geometry.x(marker.date)} cy={geometry.y(marker.marketValue * rate)} r={hover ? 4 : 3.5} fill="#8cfabd" stroke="#05120b" strokeWidth={1.5} />
    </svg>
  )
}

export function HistoryChart({ points, hover, onHover, height = 170 }: { points: HistoryPoint[]; hover: HistoryPoint | null; onHover: (p: HistoryPoint | null) => void; height?: number }) {
  useStores(settings)
  const ref = useRef<SVGSVGElement>(null)
  const [width, setWidth] = useState(520)
  const rate = settings.fromUSD(1)
  const g = useMemo(() => {
    const values = points.map((p) => p.market * rate)
    const lowV = Math.min(...values)
    const highV = Math.max(...values)
    const pad = Math.max((highV - lowV) * 0.15, highV * 0.03, 0.05)
    const low = Math.max(0, lowV - pad)
    const high = highV + pad
    const t0 = points[0].date
    const t1 = points[points.length - 1].date
    const plotW = width - 56
    const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * plotW
    const y = (v: number) => 6 + (1 - (v - low) / Math.max(1e-9, high - low)) * (height - 28)
    const coords = points.map((p) => [x(p.date), y(p.market * rate)] as [number, number])
    const line = monotonePath(coords)
    return { x, y, line, area: `${line} L${coords[coords.length - 1][0]},${height - 22} L${coords[0][0]},${height - 22} Z`, ticks: niceTicks(low, high, 3), plotW, t0, t1 }
  }, [points, width, height, rate])
  const up = points[points.length - 1].market >= points[0].market
  const color = up ? '#4fe38f' : '#ff6b6b'
  const marker = hover ?? points[points.length - 1]
  const dates = [g.t0, (g.t0 + g.t1) / 2, g.t1]
  return (
    <svg
      ref={(el) => { ;(ref as any).current = el; if (el && Math.abs(el.clientWidth - width) > 2) setWidth(el.clientWidth) }}
      className="chart"
      height={height}
      onMouseMove={(event) => {
        const px = event.clientX - ref.current!.getBoundingClientRect().left
        let nearest = points[0]
        for (const p of points) if (Math.abs(g.x(p.date) - px) < Math.abs(g.x(nearest.date) - px)) nearest = p
        if (nearest !== hover) onHover(nearest)
      }}
      onMouseLeave={() => onHover(null)}
    >
      <defs>
        <linearGradient id={`h${up ? 'u' : 'd'}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.28} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      {g.ticks.map((t) => (
        <g key={t}>
          <line className="grid" x1={0} x2={g.plotW} y1={g.y(t)} y2={g.y(t)} />
          <text className="axis" x={g.plotW + 6} y={g.y(t) + 3}>{axisMoney(t)}</text>
        </g>
      ))}
      {dates.map((t, i) => (
        <text key={i} className="axis" x={g.x(t)} y={height - 5} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}>{new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</text>
      ))}
      <g className="chart-reveal" key={`${points.length}|${g.t0}`}>
        <path d={g.area} fill={`url(#h${up ? 'u' : 'd'})`} />
        <path d={g.line} fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
      </g>
      {hover && <line x1={g.x(hover.date)} x2={g.x(hover.date)} y1={6} y2={height - 22} stroke="rgba(255,255,255,0.35)" strokeDasharray="3 3" />}
      <circle cx={g.x(marker.date)} cy={g.y(marker.market * rate)} r={3.5} fill={color} stroke="#05120b" strokeWidth={1.5} />
    </svg>
  )
}

export function VolumeStrip({ points, hover }: { points: HistoryPoint[]; hover: HistoryPoint | null }) {
  const max = Math.max(1, ...points.map((p) => p.sold))
  return (
    <div className="row" style={{ alignItems: 'flex-end', gap: 2, height: 26, paddingRight: 56 }}>
      {points.map((p) => (
        <div key={p.date} title={`${p.sold} sold`} style={{ flex: 1, height: `${Math.max(6, (p.sold / max) * 100)}%`, borderRadius: 2, background: hover?.date === p.date ? 'var(--gold)' : 'rgba(107,237,163,0.28)', transition: 'background 0.15s' }} />
      ))}
    </div>
  )
}
