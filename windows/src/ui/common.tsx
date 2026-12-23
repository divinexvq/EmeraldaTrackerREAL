import { ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowDownRight, ArrowUpRight, Minus, Plus, X } from 'lucide-react'
import { CONDITIONS, CardCondition, slabImage, TCGPrice, VariantName } from '../engine/models'
import { Money, settings, tone } from '../engine/settings'
import { sound } from '../engine/sound'
import { Observable } from '../engine/util'

/** Re-renders when any of the given stores change. */
export function useStores(...stores: Observable[]) {
  for (const store of stores) useSyncExternalStore(store.subscribe, store.getVersion)
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <div className="eyebrow">{children}</div>
}

// MARK: Images

export function RemoteImage({ src, alt = '', className = '' }: { src?: string; alt?: string; className?: string }) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => { setLoaded(false); setFailed(false) }, [src])
  if (!src || failed) return <div className={`skeleton ${className}`} style={{ width: '100%', height: '100%', animation: 'none' }} />
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      draggable={false}
      className={`img-fade ${loaded ? 'loaded' : ''} ${className}`}
      onLoad={() => setLoaded(true)}
      onError={() => setFailed(true)}
    />
  )
}

// Slab artwork geometry from Components.swift (SlabArt).
const SLAB = { aspect: 1024 / 616, x: 72 / 616, y: 275 / 1024, w: 473 / 616, h: 664 / 1024 }

export function CardThumb({ src, width = 44, grade }: { src?: string; width?: number; grade?: string }) {
  const frame = slabImage(grade)
  if (frame) {
    const slabWidth = width / SLAB.w
    const slabHeight = slabWidth * SLAB.aspect
    return (
      <div className="slab" style={{ width: slabWidth, height: slabHeight }}>
        <div className="window" style={{ left: slabWidth * SLAB.x, top: slabHeight * SLAB.y, width: slabWidth * SLAB.w, height: slabHeight * SLAB.h, borderRadius: Math.max(2, width * 0.02) }}>
          <RemoteImage src={src} />
        </div>
        <img className="frame" src={frame} alt="" draggable={false} />
      </div>
    )
  }
  return (
    <div className="thumb" style={{ width, height: width * 1.4 }}>
      <RemoteImage src={src} />
    </div>
  )
}

/** Big card art that tilts toward the pointer with a holo sheen, like HoloCard on the Mac. */
export function HoloArt({ src, grade, width = 280 }: { src?: string; grade?: string; width?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  const frame = slabImage(grade)
  const tilt = point ? `rotateX(${(0.5 - point.y) * 18}deg) rotateY(${(point.x - 0.5) * 18}deg) scale(1.03)` : 'none'
  const shine = point
    ? `linear-gradient(${135}deg, transparent ${point.x * 100 - 45}%, rgba(153,255,230,0.16) ${point.x * 100 - 20}%, rgba(255,255,255,0.24) ${point.x * 100}%, rgba(255,190,240,0.14) ${point.x * 100 + 20}%, transparent ${point.x * 100 + 45}%)`
    : undefined
  return (
    <div
      className="holo"
      ref={ref}
      onMouseMove={(event) => {
        const box = ref.current?.firstElementChild?.getBoundingClientRect()
        if (!box) return
        setPoint({ x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) })
      }}
      onMouseLeave={() => setPoint(null)}
    >
      {frame ? (
        <div className="holo-inner" style={{ transform: tilt, borderRadius: 10, background: 'none', boxShadow: 'none', overflow: 'visible' }}>
          <CardThumb src={src} grade={grade} width={width * 0.75} />
        </div>
      ) : (
        <div className="holo-inner" style={{ width, height: width / 0.716, transform: tilt }}>
          <RemoteImage src={src} />
          <div className="holo-shine" style={{ background: shine }} />
        </div>
      )}
    </div>
  )
}

// MARK: Numbers

/** Counts smoothly to a new value, like RollingMoney. */
export function RollingMoney({ value, size = 22, weight = 700, className = '' }: { value: number; size?: number; weight?: number; className?: string }) {
  useStores(settings)
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    const start = performance.now()
    const origin = from.current
    if (Math.abs(origin - value) < 0.005) { setShown(value); return }
    let frame = 0
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 650)
      const eased = 1 - Math.pow(1 - t, 3)
      const next = origin + (value - origin) * eased
      setShown(next)
      from.current = next
      if (t < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [value])
  return <span className={`num ${className}`} style={{ fontSize: size, fontWeight: weight, whiteSpace: 'nowrap' }}>{Money.usd(shown)}</span>
}

export function ChangeBadge({ amount, ratio, compact = false }: { amount: number; ratio?: number; compact?: boolean }) {
  const t = tone(amount)
  const Icon = t === 'up' ? ArrowUpRight : t === 'down' ? ArrowDownRight : Minus
  return (
    <span className={`change-badge ${t}`} style={compact ? { fontSize: 11, padding: '2px 7px' } : undefined}>
      <Icon size={compact ? 11 : 13} />
      {Money.signed(amount)}
      {ratio !== undefined && <span style={{ opacity: 0.85 }}>({Money.percent(ratio)})</span>}
    </span>
  )
}

export function GainText({ amount, ratio }: { amount?: number; ratio?: number }) {
  if (amount === undefined) return <span className="faint">—</span>
  const t = tone(amount)
  return (
    <span className={`num ${t}`} style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.2 }}>
      <span style={{ fontWeight: 600 }}>{Money.signed(amount)}</span>
      {ratio !== undefined && <span style={{ fontSize: 11, opacity: 0.85 }}>{Money.percent(ratio)}</span>}
    </span>
  )
}

export function Tag({ children, color }: { children: ReactNode; color?: 'gold' | 'premium' }) {
  return <span className={`tag ${color ?? ''}`}>{children}</span>
}

// MARK: Controls

export function SlidingPills<T extends string>({ items, value, onChange }: { items: { id: T; title: string }[]; value: T; onChange: (value: T) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current?.querySelector<HTMLButtonElement>(`[data-id="${CSS.escape(value)}"]`)
    if (el) setThumb({ left: el.offsetLeft, width: el.offsetWidth })
  }, [value, items.map((i) => i.title).join('|')])
  return (
    <div className="pills no-drag" ref={ref}>
      {thumb && <div className="pill-thumb" style={thumb} />}
      {items.map((item) => (
        <button
          key={item.id}
          data-id={item.id}
          className={`pill ${item.id === value ? 'on' : ''}`}
          onClick={() => {
            if (item.id === value) return
            sound.play('toggle')
            onChange(item.id)
          }}
        >
          {item.title}
        </button>
      ))}
    </div>
  )
}

export function Stepper({ value, min = 1, max = 500, step = 1, onChange, label }: { value: number; min?: number; max?: number; step?: number; onChange: (value: number) => void; label?: ReactNode }) {
  return (
    <div className="row">
      {label && <span>{label}</span>}
      <div className="stepper">
        <button disabled={value <= min} onClick={() => { sound.play('tap'); onChange(Math.max(min, value - step)) }}><Minus size={13} /></button>
        <button disabled={value >= max} onClick={() => { sound.play('tap'); onChange(Math.min(max, value + step)) }}><Plus size={13} /></button>
      </div>
    </div>
  )
}

export function Toggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return <button className={`toggle ${on ? 'on' : ''}`} onClick={() => { sound.play('toggle'); onChange(!on) }} aria-pressed={on} />
}

/** A price typed in the currency on screen, stored in US dollars. */
export function MoneyField({ usd, onChange, wide = false, plain = false, placeholder }: { usd: number; onChange: (usd: number) => void; wide?: boolean; plain?: boolean; placeholder?: string }) {
  useStores(settings)
  const display = () => (usd > 0 ? settings.fromUSD(usd).toFixed(2) : '')
  const [text, setText] = useState(display)
  const [focused, setFocused] = useState(false)
  useEffect(() => { if (!focused) setText(display()) }, [usd, settings.displayCode, settings.version])
  const commit = () => {
    if (text === display()) return // only looked at: don't let rounding to cents change it
    const amount = parseFloat(text.replace(/[^0-9.]/g, ''))
    const next = Number.isFinite(amount) ? settings.toUSD(amount) : 0
    if (Math.abs(next - usd) > 0.0001) onChange(next)
    setText(next > 0 ? settings.fromUSD(next).toFixed(2) : '')
  }
  return (
    <input
      className={`money-input ${wide ? 'wide' : ''} ${plain ? 'plain' : ''}`}
      value={text}
      inputMode="decimal"
      placeholder={placeholder ?? `${Money.symbol()}0.00`}
      onFocus={(e) => { setFocused(true); e.target.select() }}
      onBlur={() => { setFocused(false); commit() }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      onChange={(e) => setText(e.target.value)}
    />
  )
}

export function ConditionChooser({ value, onChange }: { value: CardCondition; onChange: (value: CardCondition) => void }) {
  return (
    <div className="condition-chooser">
      {CONDITIONS.map((c) => (
        <button key={c.raw} className={value === c.raw ? 'on' : ''} title={c.raw} onClick={() => { sound.play('select'); onChange(c.raw) }}>{c.short}</button>
      ))}
    </div>
  )
}

export function Select<T extends string>({ value, onChange, options, title, style }: { value: T; onChange: (value: T) => void; options: { id: T; title: string }[]; title?: string; style?: React.CSSProperties }) {
  return (
    <select className="select no-drag" value={value} title={title} style={style} onChange={(e) => { sound.play('select'); onChange(e.target.value as T) }}>
      {options.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
    </select>
  )
}

export function Menu({ trigger, children, title }: { trigger: ReactNode; children: (close: () => void) => ReactNode; title?: string }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false) }
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [open])
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="icon-btn" title={title} onClick={(e) => { e.stopPropagation(); sound.play('tap'); setOpen(!open) }}>{trigger}</button>
      {open && <div className="menu" onClick={(e) => e.stopPropagation()}>{children(() => setOpen(false))}</div>}
    </div>
  )
}

export function Modal({ children, onClose, wide = false }: { children: ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`modal ${wide ? 'wide' : ''}`}>{children}</div>
    </div>
  )
}

export function CloseGlyph({ onClick }: { onClick: () => void }) {
  return <button className="close-glyph no-drag" onClick={() => { sound.play('tap'); onClick() }} title="Close (Esc)"><X size={14} /></button>
}

export function EmptyState({ title, message, button, icon, onClick }: { title: string; message: string; button?: string; icon?: ReactNode; onClick?: () => void }) {
  return (
    <div className="empty appear">
      {icon && <div className="glyph">{icon}</div>}
      <h3>{title}</h3>
      <p>{message}</p>
      {button && <button className="btn gold" onClick={() => { sound.play('press'); onClick?.() }}>{button}</button>}
    </div>
  )
}

export function Skeleton({ width, height, radius = 8 }: { width?: number | string; height: number; radius?: number }) {
  return <div className="skeleton" style={{ width: width ?? '100%', height, borderRadius: radius }} />
}

export function CountBadge({ count }: { count: number }) {
  return <span className="count-badge">×{count}</span>
}

export function MetricTile({ label, value, detail, icon, valueTone, detailTone }: { label: string; value: string; detail: string; icon: ReactNode; valueTone?: string; detailTone?: string }) {
  return (
    <div className="card metric">
      <div className="row spread"><Eyebrow>{label}</Eyebrow><span className="icon">{icon}</span></div>
      <div className={`value ${valueTone ?? ''}`}>{value}</div>
      <div className={`small ${detailTone ?? 'faint'}`}>{detail}</div>
    </div>
  )
}

export function PriceTable({ prices, highlight }: { prices: Record<string, TCGPrice>; highlight?: string }) {
  useStores(settings)
  const keys = VariantName.sorted(Object.keys(prices))
  const cell = (v?: number) => (v !== undefined ? Money.usd(v) : '—')
  return (
    <div className="price-table num">
      <span className="head">Printing</span><span className="head">Low</span><span className="head">Mid</span><span className="head">High</span><span className="head">Market</span>
      {keys.map((key) => {
        const p = prices[key]
        const hl = key === highlight ? 'hl' : ''
        return [
          <span key={key + 'n'} className={hl}>{VariantName.display(key)}</span>,
          <span key={key + 'l'} className={hl}>{cell(p.low)}</span>,
          <span key={key + 'm'} className={hl}>{cell(p.mid)}</span>,
          <span key={key + 'h'} className={hl}>{cell(p.high)}</span>,
          <span key={key + 'k'} className={hl}>{cell(p.market)}</span>
        ]
      })}
    </div>
  )
}

export function Sparkline({ values, width = 64, height = 22 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return <svg width={width} height={height}><line x1={4} x2={width - 4} y1={height / 2} y2={height / 2} stroke="var(--line-strong)" strokeDasharray="2 3" /></svg>
  const low = Math.min(...values)
  const high = Math.max(...values)
  const span = high - low || 1
  const points = values.map((v, i) => `${(i / (values.length - 1)) * (width - 2) + 1},${height - 2 - ((v - low) / span) * (height - 4)}`).join(' ')
  const color = values[values.length - 1] >= values[0] ? 'var(--up)' : 'var(--down)'
  return <svg width={width} height={height}><polyline points={points} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" /></svg>
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <svg className="spin" width={size} height={size} viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" stroke="var(--gold)" strokeWidth="3" fill="none" strokeDasharray="40 20" strokeLinecap="round" /></svg>
}
