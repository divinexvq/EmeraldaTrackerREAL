import {
  bestPrice,
  CardCollection,
  ChartRange,
  InventorySort,
  Lot,
  PortfolioSnapshot,
  rangeInfo,
  SaleRecord,
  saleProfit,
  saleRevenue,
  saleCost,
  TCGPrice
} from './models'
import { settings } from './settings'
import { addDays, compareText, startOfDay, time } from './util'

// Ports of PortfolioMath.swift, ListPrice.swift, BundleCost.swift and ShowMath.

export interface PortfolioTotals {
  units: number
  lots: number
  costBasis: number
  pricedCost: number
  marketValue: number
  unpricedUnits: number
  unrealized: number
  soldUnits: number
  revenue: number
  realized: number
}

export interface ChartDay {
  date: Date
  marketValue: number
  costBasis: number
  units: number
}

export type QuoteFor = (lot: Lot) => TCGPrice | undefined

export const unrealizedRatio = (t: PortfolioTotals) => (t.pricedCost > 0.009 ? t.unrealized / t.pricedCost : undefined)

export const PortfolioMath = {
  unitMarket(lot: Lot, quote?: TCGPrice): number | undefined {
    if (lot.priceOverride !== undefined && lot.priceOverride !== null) return lot.priceOverride
    return bestPrice(quote)
  },
  unitValue(lot: Lot, quote?: TCGPrice): number {
    return PortfolioMath.unitMarket(lot, quote) ?? lot.averageCost
  },
  value(lot: Lot, quote?: TCGPrice): number {
    return PortfolioMath.unitValue(lot, quote) * lot.quantity
  },
  gainAmount(lot: Lot, quote?: TCGPrice): number | undefined {
    const market = PortfolioMath.unitMarket(lot, quote)
    return market === undefined ? undefined : (market - lot.averageCost) * lot.quantity
  },
  gainRatio(lot: Lot, quote?: TCGPrice): number | undefined {
    const market = PortfolioMath.unitMarket(lot, quote)
    if (lot.averageCost <= 0.009 || market === undefined) return undefined
    return (market - lot.averageCost) / lot.averageCost
  },
  totals(lots: Lot[], sales: SaleRecord[], quote: QuoteFor = () => undefined): PortfolioTotals {
    const totals: PortfolioTotals = { units: 0, lots: lots.length, costBasis: 0, pricedCost: 0, marketValue: 0, unpricedUnits: 0, unrealized: 0, soldUnits: 0, revenue: 0, realized: 0 }
    for (const lot of lots) {
      const cost = lot.averageCost * lot.quantity
      totals.units += lot.quantity
      totals.costBasis += cost
      const market = PortfolioMath.unitMarket(lot, quote(lot))
      if (market !== undefined) {
        totals.pricedCost += cost
        totals.marketValue += market * lot.quantity
        totals.unrealized += (market - lot.averageCost) * lot.quantity
      } else {
        totals.unpricedUnits += lot.quantity
        totals.marketValue += cost
      }
    }
    for (const sale of sales) {
      totals.soldUnits += sale.quantity
      totals.revenue += saleRevenue(sale)
      totals.realized += saleProfit(sale)
    }
    return totals
  },
  sorted(lots: Lot[], sort: InventorySort, quote: QuoteFor = () => undefined): Lot[] {
    return [...lots].sort((a, b) => {
      switch (sort) {
        case 'value': {
          const l = PortfolioMath.value(a, quote(a))
          const r = PortfolioMath.value(b, quote(b))
          return l !== r ? r - l : compareText(a.name, b.name)
        }
        case 'gain': {
          const l = PortfolioMath.gainRatio(a, quote(a)) ?? -10000
          const r = PortfolioMath.gainRatio(b, quote(b)) ?? -10000
          return l !== r ? r - l : compareText(a.name, b.name)
        }
        case 'name': {
          const order = compareText(a.name, b.name)
          return order !== 0 ? order : time(b.acquiredAt) - time(a.acquiredAt)
        }
        case 'quantity':
          return a.quantity !== b.quantity ? b.quantity - a.quantity : compareText(a.name, b.name)
        case 'recent': {
          const diff = time(b.acquiredAt) - time(a.acquiredAt)
          return diff !== 0 ? diff : compareText(a.name, b.name)
        }
      }
    })
  },
  dailySeries(snapshots: PortfolioSnapshot[], range: ChartRange, now = new Date()): ChartDay[] {
    const today = startOfDay(now)
    const windowStart = addDays(today, -(rangeInfo(range).days - 1))
    const ordered = [...snapshots].sort((a, b) => time(a.date) - time(b.date))
    if (!ordered.length) return []
    const prior = [...ordered].reverse().find((s) => time(s.date) < windowStart.getTime())
    const firstDay = startOfDay(new Date(time(ordered[0].date)))
    let cursor = prior ? windowStart : new Date(Math.max(windowStart.getTime(), firstDay.getTime()))
    let carried = prior
    const days: ChartDay[] = []
    while (cursor <= today) {
      const next = addDays(cursor, 1)
      const latest = [...ordered].reverse().find((s) => time(s.date) >= cursor.getTime() && time(s.date) < next.getTime())
      if (latest) carried = latest
      if (carried) days.push({ date: cursor, marketValue: carried.marketValue, costBasis: carried.costBasis, units: carried.units })
      cursor = next
    }
    return days
  },
  breakdown(collections: CardCollection[], lots: Lot[], quote: QuoteFor = () => undefined) {
    return [...collections]
      .sort((a, b) => a.sortIndex - b.sortIndex)
      .map((collection) => {
        const rows = lots.filter((lot) => lot.collectionID === collection.id)
        return {
          id: collection.id,
          name: collection.name,
          units: rows.reduce((s, l) => s + l.quantity, 0),
          value: rows.reduce((s, l) => s + PortfolioMath.value(l, quote(l)), 0),
          cost: rows.reduce((s, l) => s + l.averageCost * l.quantity, 0)
        }
      })
  }
}

// MARK: List price

export const ListPrice = {
  /** At $5 and under: $1, $1.50, $2.50, $3.50, $4.50 or $5. Up to $50: nearest dollar. Over $50: nearest $5. */
  roundList(amount: number): number {
    if (amount <= 0) return 0
    if (amount <= 5) {
      if (amount < 0.5) return 1
      if (amount <= 1) return 1.5
      if (amount <= 2) return 2.5
      if (amount <= 3) return 3.5
      if (amount <= 4) return 4.5
      return 5
    }
    if (amount > 50) return Math.round(amount / 5) * 5
    return Math.round(amount)
  },
  suggestion(market: number | undefined, markupPercent: number): number | undefined {
    if (market === undefined || market <= 0) return undefined
    const percent = Math.min(Math.max(markupPercent, -50), 300)
    const rounded = ListPrice.roundList(market * (1 + percent / 100))
    return rounded > 0 ? rounded : undefined
  },
  displayAmount(listPriceUSD: number | undefined, marketUSD: number | undefined, markupPercent = settings.listMarkup): number | undefined {
    if (listPriceUSD !== undefined && listPriceUSD !== null && listPriceUSD >= 0) return ListPrice.roundList(settings.fromUSD(listPriceUSD))
    if (marketUSD === undefined) return undefined
    return ListPrice.suggestion(settings.fromUSD(marketUSD), markupPercent)
  },
  storedUSD(listPriceUSD: number | undefined, marketUSD: number | undefined, markupPercent = settings.listMarkup): number | undefined {
    const display = ListPrice.displayAmount(listPriceUSD, marketUSD, markupPercent)
    return display === undefined ? undefined : settings.toUSD(display)
  },
  format(displayAmount: number): string {
    const cents = Math.round(displayAmount * 100)
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: settings.displayCode,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
      maximumFractionDigits: cents % 100 === 0 ? 0 : 2
    }).format(displayAmount)
  },
  markupLabel(markup: number): string {
    return Math.abs(Math.round(markup) - markup) < 0.05 ? `${Math.round(markup)}%` : `${markup.toFixed(1)}%`
  }
}

// MARK: Bundle and trade costs

export interface Share {
  id: string
  quantity: number
  marketEach: number
}

export interface ShareResult {
  id: string
  unitCost: number
  lineCost: number
  lineMarket: number
}

export function allocate(lines: Share[], paid: number): ShareResult[] | undefined {
  if (paid < 0 || !lines.length) return undefined
  if (!lines.every((l) => l.quantity > 0 && l.marketEach > 0)) return undefined
  const market = lines.reduce((s, l) => s + l.marketEach * l.quantity, 0)
  if (market <= 0) return undefined
  const paidCents = Math.round(paid * 100)
  const exact = lines.map((l) => (paidCents * l.marketEach * l.quantity) / market)
  const cents = exact.map((e) => Math.floor(e))
  let leftover = paidCents - cents.reduce((s, c) => s + c, 0)
  const order = exact
    .map((value, offset) => ({ value, offset }))
    .sort((a, b) => {
      const l = a.value - cents[a.offset]
      const r = b.value - cents[b.offset]
      return l !== r ? r - l : a.offset - b.offset
    })
  let cursor = 0
  while (leftover > 0) {
    cents[order[cursor % order.length].offset] += 1
    leftover -= 1
    cursor += 1
  }
  return lines.map((line, index) => {
    const lineCost = cents[index] / 100
    return { id: line.id, unitCost: lineCost / line.quantity, lineCost, lineMarket: line.marketEach * line.quantity }
  })
}

/** A bundle's costs. Cards with a price typed for them keep it; the others share the rest by market.
 *  `total` is a typed bundle price; without one the others cost `percent` of their market. */
export function bundleCosts(lines: { id: string; quantity: number; marketEach?: number; paidEach?: number }[], percent: number, total?: number): { paid: number; shares?: ShareResult[]; problem?: string } {
  const cents = (v: number) => Math.round(v * 100) / 100
  const set = lines.filter((l) => l.paidEach !== undefined)
  const rest = lines.filter((l) => l.paidEach === undefined)
  const setTotal = cents(set.reduce((s, l) => s + l.paidEach! * l.quantity, 0))
  const restMarket = rest.reduce((s, l) => s + (l.marketEach ?? 0) * l.quantity, 0)
  const restPaid = !rest.length ? 0 : total !== undefined ? cents(total - setTotal) : percentOf(restMarket, percent)
  const paid = !rest.length ? setTotal : total ?? cents(setTotal + restPaid)
  if (restPaid < 0) return { paid, problem: 'over' }
  if (!lines.length || rest.some((l) => !l.marketEach)) return { paid }
  const shared = rest.length ? allocate(rest.map((l) => ({ id: l.id, quantity: l.quantity, marketEach: l.marketEach! })), restPaid) : []
  if (!shared) return { paid }
  const fixed = set.map((l) => ({ id: l.id, unitCost: l.paidEach!, lineCost: l.paidEach! * l.quantity, lineMarket: (l.marketEach ?? 0) * l.quantity }))
  return { paid, shares: [...shared, ...fixed] }
}

/** Cents of `percent` of `market`, as the bundle pay suggestion and trade unit cost use. */
export function percentOf(market: number, percent: number, cap = 300): number {
  if (market <= 0 || percent <= 0) return 0
  const clamped = Math.min(percent, cap)
  return Math.max(Math.round(((market * clamped) / 100) * 100), 0) / 100
}

// MARK: Shows

export interface ShowBucket {
  id: string
  name: string
  units: number
  saleCount: number
  revenue: number
  cost: number
  profit: number
}

function bucket(id: string, name: string, sales: SaleRecord[]): ShowBucket {
  return {
    id,
    name,
    units: sales.reduce((s, x) => s + x.quantity, 0),
    saleCount: sales.length,
    revenue: sales.reduce((s, x) => s + saleRevenue(x), 0),
    cost: sales.reduce((s, x) => s + saleCost(x), 0),
    profit: sales.reduce((s, x) => s + saleProfit(x), 0)
  }
}

export const ShowMath = {
  combined(sales: SaleRecord[]): ShowBucket {
    return bucket('all', 'All collections', sales.filter((s) => s.notes !== 'Trade'))
  },
  byCollection(sales: SaleRecord[]): ShowBucket[] {
    const groups = new Map<string, SaleRecord[]>()
    for (const sale of sales.filter((s) => s.notes !== 'Trade')) {
      const key = sale.collectionID ?? sale.collectionName
      groups.set(key, [...(groups.get(key) ?? []), sale])
    }
    return [...groups.entries()]
      .map(([key, rows]) => bucket(key, rows[0]?.collectionName.trim() || 'Collection', rows))
      .sort((a, b) => (a.revenue !== b.revenue ? b.revenue - a.revenue : compareText(a.name, b.name)))
  }
}
