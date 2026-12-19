import { bridge, DESKTOP_UA, getJSON } from './bridge'
import { ChartDay, PortfolioMath } from './math'
import { ChartRange, CONDITIONS, Lot, NEAR_MINT, PortfolioSnapshot, rangeInfo, resolveCondition, resolveGrade, VariantName } from './models'
import { addDays, Observable, sleep, startOfDay, time } from './util'

// PriceHistory.swift and PortfolioHistory.swift.

export type HistoryRange = 'month' | 'quarter' | 'semi-annual' | 'annual'
export const HISTORY_RANGES: { id: HistoryRange; title: string; long: string }[] = [
  { id: 'month', title: '1M', long: 'past month' },
  { id: 'quarter', title: '3M', long: 'past 3 months' },
  { id: 'semi-annual', title: '6M', long: 'past 6 months' },
  { id: 'annual', title: '1Y', long: 'past year' }
]
const freshFor = (range: HistoryRange) => (range === 'month' ? 4 : 10) * 3600_000

export interface HistoryPoint {
  date: number
  market: number
  low?: number
  high?: number
  sold: number
}

export interface HistorySeries {
  variant: string
  language: string
  condition: string
  totalSold: number
  points: HistoryPoint[]
}

export interface CardHistory {
  cardID: string
  range: HistoryRange
  fetchedAt: number
  series: HistorySeries[]
}

export const seriesID = (s: HistorySeries) => `${s.variant}|${s.language}|${s.condition}`

/** Market price on a day: the latest bucket that started on or before it. */
export function priceOn(series: HistorySeries, date: number): number | undefined {
  if (!series.points.length) return undefined
  let best: HistoryPoint | undefined
  for (const point of series.points) {
    if (point.date <= date) best = point
    else break
  }
  return (best ?? series.points[0]).market
}

export function variants(history: CardHistory): string[] {
  return [...new Set(history.series.map((s) => s.variant))]
}

export function conditionsFor(history: CardHistory, variant: string, language?: string): string[] {
  const order = CONDITIONS.map((c) => c.raw as string)
  const rank = (c: string) => (order.indexOf(c) < 0 ? 99 : order.indexOf(c))
  return history.series
    .filter((s) => s.variant === variant && (language === undefined || s.language === language) && s.points.length)
    .map((s) => s.condition)
    .sort((a, b) => rank(a) - rank(b))
}

const fold = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** The series that best matches a lot: same language, variant, then condition. */
export function bestSeries(history: CardHistory, variantKey?: string, condition?: string, japanese?: boolean): HistorySeries | undefined {
  const priced = history.series.filter((s) => s.points.length)
  if (!priced.length) return undefined
  let pool = priced
  if (japanese !== undefined) {
    const same = pool.filter((s) => s.language === (japanese ? 'Japanese' : 'English'))
    if (same.length) pool = same
  }
  if (variantKey) {
    const wanted = fold(VariantName.display(variantKey))
    const same = pool.filter((s) => fold(s.variant) === wanted)
    if (same.length) pool = same
    else {
      const groups = new Map<string, HistorySeries[]>()
      for (const s of pool) groups.set(s.variant, [...(groups.get(s.variant) ?? []), s])
      let busiest: HistorySeries[] | undefined
      let sold = -1
      for (const rows of groups.values()) {
        const total = rows.reduce((t, r) => t + r.totalSold, 0)
        if (total > sold) { sold = total; busiest = rows }
      }
      if (busiest) pool = busiest
    }
  }
  const wanted = condition ?? NEAR_MINT
  return pool.find((s) => s.condition === wanted)
    ?? pool.find((s) => s.condition === NEAR_MINT)
    ?? pool.reduce<HistorySeries | undefined>((best, s) => (!best || s.totalSold > best.totalSold ? s : best), undefined)
}

const flex = (value: unknown): number | undefined => {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const parsed = parseFloat(value)
    return Number.isNaN(parsed) ? undefined : parsed
  }
  return undefined
}

function localDay(text: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text)
  if (!match) return undefined
  return new Date(parseInt(match[1]), parseInt(match[2]) - 1, parseInt(match[3])).getTime()
}

async function fetchHistory(id: string, range: HistoryRange): Promise<CardHistory> {
  let lastError: unknown = new Error('No answer')
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { status, data } = await getJSON<{ result?: any[] }>({
        url: `https://infinite-api.tcgplayer.com/price/history/${id}/detailed?range=${range}`,
        headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json', Origin: 'https://www.tcgplayer.com', Referer: 'https://www.tcgplayer.com/' },
        timeout: 25000
      })
      if (status === 429 || status >= 500) {
        lastError = new Error(`HTTP ${status}`)
        await sleep(400 * (attempt + 1))
        continue
      }
      if (status < 200 || status >= 300 || !data) throw new Error(`HTTP ${status}`)
      return {
        cardID: id,
        range,
        fetchedAt: Date.now(),
        series: (data.result ?? []).map((row: any) => ({
          variant: row.variant ?? 'Normal',
          language: row.language ?? 'English',
          condition: row.condition ?? 'Near Mint',
          totalSold: Math.trunc(flex(row.totalQuantitySold) ?? 0),
          points: (row.buckets ?? [])
            .map((bucket: any): HistoryPoint | undefined => {
              const date = bucket.bucketStartDate ? localDay(String(bucket.bucketStartDate)) : undefined
              const market = flex(bucket.marketPrice)
              if (date === undefined || market === undefined || market <= 0) return undefined
              const low = flex(bucket.lowSalePrice)
              const high = flex(bucket.highSalePrice)
              return { date, market, low: low && low > 0 ? low : undefined, high: high && high > 0 ? high : undefined, sold: Math.trunc(flex(bucket.quantitySold) ?? 0) }
            })
            .filter(Boolean)
            .sort((a: HistoryPoint, b: HistoryPoint) => a.date - b.date)
        }))
      }
    } catch (error) {
      lastError = error
      if (attempt < 2) await sleep(300 * (attempt + 1))
    }
  }
  throw lastError
}

class PriceHistoryStore extends Observable {
  histories = new Map<string, CardHistory>()
  loading = new Set<string>()
  failed = new Set<string>()
  private inFlight = new Map<string, Promise<CardHistory | undefined>>()

  private key = (id: string, range: HistoryRange) => `${id}|${range}`

  cached(id: string, range: HistoryRange) { return this.histories.get(this.key(id, range)) }
  isLoading(id: string, range: HistoryRange) { return this.loading.has(this.key(id, range)) }
  didFail(id: string, range: HistoryRange) { return this.failed.has(this.key(id, range)) }

  load(id: string, range: HistoryRange, force = false) {
    return this.loadOne(id, range, force, true)
  }

  private async loadOne(id: string, range: HistoryRange, force: boolean, publish: boolean): Promise<CardHistory | undefined> {
    if (!/^\d+$/.test(id)) return undefined
    const key = this.key(id, range)
    const hit = this.histories.get(key)
    if (!force && hit && Date.now() - hit.fetchedAt < freshFor(range)) return hit
    const running = this.inFlight.get(key)
    if (running) return running
    const task = (async () => {
      let disk: CardHistory | undefined
      try {
        const text = await bridge.readCache(`history/${id}-${range}.json`)
        if (text) disk = JSON.parse(text)
      } catch {}
      if (!force && disk && Date.now() - disk.fetchedAt < freshFor(range)) return disk
      try {
        const fresh = await fetchHistory(id, range)
        bridge.writeCache(`history/${id}-${range}.json`, JSON.stringify(fresh)).catch(() => undefined)
        return fresh
      } catch {
        return disk
      }
    })()
    this.inFlight.set(key, task)
    if (publish) { this.loading.add(key); this.changed() }
    const result = await task
    this.inFlight.delete(key)
    if (publish) {
      this.loading.delete(key)
      if (result) { this.histories.set(key, result); this.failed.delete(key) } else this.failed.add(key)
      this.changed()
    }
    return result
  }

  /** A few cards at a time, published in groups so screens redraw a handful of times. */
  async loadMany(ids: string[], range: HistoryRange, concurrency = 4) {
    const queue = [...new Set(ids)].filter((id) => /^\d+$/.test(id))
    if (!queue.length) return
    let pending = false
    let lastFlush = Date.now()
    const flush = () => { if (pending) { pending = false; lastFlush = Date.now(); this.changed() } }
    const worker = async () => {
      while (queue.length) {
        const id = queue.pop()!
        const result = await this.loadOne(id, range, false, false)
        if (result) { this.histories.set(this.key(id, range), result); pending = true }
        if (Date.now() - lastFlush > 800) flush()
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker))
    flush()
  }
}

export const priceHistory = new PriceHistoryStore()

// MARK: Portfolio curve

export type CurveMode = 'sinceAdded' | 'marketMoves'
export const CURVE_MODES: { id: CurveMode; title: string }[] = [
  { id: 'sinceAdded', title: 'Since added' },
  { id: 'marketMoves', title: 'Market moves' }
]

export function historyRangeFor(range: ChartRange): HistoryRange {
  switch (range) {
    case 'd7': case 'd30': return 'month'
    case 'd90': return 'quarter'
    case 'd180': return 'semi-annual'
    default: return 'annual'
  }
}

export function traceable(lot: Lot): boolean {
  return resolveGrade(lot.grade) === 'Raw' && lot.priceOverride === undefined && /^\d+$/.test(lot.cardID)
}

export function lotSeries(lot: Lot, history?: CardHistory, japanese?: boolean): HistorySeries | undefined {
  if (!traceable(lot) || !history) return undefined
  return bestSeries(history, lot.variant, resolveCondition(lot.condition), japanese)
}

export function windowStart(range: ChartRange, now = new Date()): Date {
  const today = startOfDay(now)
  const days = range === 'all' ? 365 : rangeInfo(range).days
  return addDays(today, -(days - 1))
}

export interface Mover {
  lot: Lot
  startPrice: number
  nowPrice: number
}
export const moverChange = (m: Mover) => (m.nowPrice - m.startPrice) * m.lot.quantity
export const moverRatio = (m: Mover) => (m.startPrice > 0.009 ? (m.nowPrice - m.startPrice) / m.startPrice : undefined)

export function portfolioCurve(args: {
  lots: Lot[]
  range: ChartRange
  mode: CurveMode
  history: (id: string) => CardHistory | undefined
  unitValueNow: (lot: Lot) => number
  snapshots: PortfolioSnapshot[]
  now?: Date
}): ChartDay[] | undefined {
  const { lots, range, mode, history, unitValueNow, snapshots } = args
  const now = args.now ?? new Date()
  if (!lots.length) return undefined
  const today = startOfDay(now).getTime()
  const start = windowStart(range, now).getTime()
  const traced = lots.map((lot) => ({ lot, series: lotSeries(lot, history(lot.cardID)) }))
  if (!traced.some((t) => t.series)) return undefined
  const dates = new Set<number>()
  for (const entry of traced) for (const point of entry.series?.points ?? []) {
    const day = startOfDay(new Date(point.date)).getTime()
    if (day >= start && day < today) dates.add(day)
  }
  dates.add(start)
  if (mode === 'sinceAdded') for (const lot of lots) {
    const added = startOfDay(new Date(time(lot.acquiredAt))).getTime()
    if (added > start && added < today) dates.add(added)
  }
  let ordered = [...dates].sort((a, b) => a - b)
  if (range === 'd7') ordered = ordered.filter((d) => d >= start)
  let days: ChartDay[] = ordered.map((day) => {
    let value = 0
    let cost = 0
    let units = 0
    for (const { lot, series } of traced) {
      if (mode === 'sinceAdded' && startOfDay(new Date(time(lot.acquiredAt))).getTime() > day) continue
      const unit = (series ? priceOn(series, day) : undefined) ?? unitValueNow(lot)
      value += unit * lot.quantity
      cost += lot.averageCost * lot.quantity
      units += lot.quantity
    }
    return { date: new Date(day), marketValue: value, costBasis: cost, units }
  })
  days.push({
    date: now,
    marketValue: lots.reduce((s, l) => s + unitValueNow(l) * l.quantity, 0),
    costBasis: lots.reduce((s, l) => s + l.averageCost * l.quantity, 0),
    units: lots.reduce((s, l) => s + l.quantity, 0)
  })
  if (range === 'all') {
    const older = PortfolioMath.dailySeries(snapshots, 'all', now).filter((d) => d.date.getTime() < start)
    if (older.length) days = [...older, ...days]
  }
  if (mode === 'sinceAdded') {
    const firstHeld = days.findIndex((d) => d.units > 0)
    if (firstHeld > 0) days = days.slice(firstHeld)
    if (days.length < 3) return portfolioCurve({ ...args, mode: 'marketMoves' })
  }
  return days.length >= 2 ? days : undefined
}

export function portfolioMovers(lots: Lot[], range: ChartRange, history: (id: string) => CardHistory | undefined, unitMarketNow: (lot: Lot) => number | undefined): Mover[] {
  const start = windowStart(range).getTime()
  const result: Mover[] = []
  for (const lot of lots) {
    const series = lotSeries(lot, history(lot.cardID))
    if (!series) continue
    const then = priceOn(series, start)
    const now = unitMarketNow(lot)
    if (then === undefined || now === undefined || now <= 0) continue
    result.push({ lot, startPrice: then, nowPrice: now })
  }
  return result
}

export function sparkline(lot: Lot, history?: CardHistory): number[] {
  return lotSeries(lot, history)?.points.map((p) => p.market) ?? []
}
