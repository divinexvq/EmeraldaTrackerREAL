// Same records, field names and JSON shape as the Mac and iPhone apps (Models.swift),
// so the library file and the sync server stay interchangeable between devices.

export type UUID = string

export interface CardCollection {
  id: UUID
  name: string
  createdAt: string
  sortIndex: number
}

export interface Lot {
  id: UUID
  collectionID: UUID
  cardID: string
  name: string
  setName: string
  setID: string
  number: string
  printedTotal?: number
  rarity: string
  imageSmall: string
  imageLarge: string
  variant: string
  quantity: number
  averageCost: number
  acquiredAt: string
  notes: string
  marketPrice?: number
  lowPrice?: number
  midPrice?: number
  highPrice?: number
  priceUpdatedAt?: string
  tcgplayerURL?: string
  cardmarketTrend?: number
  priceOverride?: number
  listPrice?: number
  condition?: string
  grade?: string
  /** Hosted photo URLs (eBay listing photos), shared between devices. */
  photos?: string[]
  /** When it went up on eBay; unlisted without one. */
  listedAt?: string
}

export interface SaleRecord {
  id: UUID
  lotID?: UUID
  collectionID?: UUID
  collectionName: string
  cardID: string
  name: string
  setName: string
  number: string
  printedTotal?: number
  imageSmall: string
  variant: string
  quantity: number
  unitCost: number
  unitPrice: number
  marketPrice?: number
  soldAt: string
  notes: string
  showID?: UUID
  condition?: string
  grade?: string
}

export interface PortfolioSnapshot {
  id: UUID
  date: string
  marketValue: number
  costBasis: number
  units: number
  realizedProfit: number
}

export interface PricePoint {
  id: UUID
  cardID: string
  variant: string
  market: number
  date: string
}

export interface ShowSession {
  id: UUID
  name: string
  startedAt: string
  endedAt?: string
  notes: string
}

export interface ShowEvent {
  id: UUID
  showID: UUID
  kind: string
  date: string
  title: string
  detail: string
  collectionName: string
  amount: number
}

export interface LibraryDocument {
  version: number
  collections: CardCollection[]
  lots: Lot[]
  sales: SaleRecord[]
  snapshots: PortfolioSnapshot[]
  pricePoints: PricePoint[]
  shows: ShowSession[]
  events: ShowEvent[]
}

// MARK: Remote cards (TCGplayer)

export interface TCGPrice {
  low?: number
  mid?: number
  high?: number
  market?: number
  directLow?: number
}

export function bestPrice(price?: TCGPrice | null): number | undefined {
  if (!price) return undefined
  return price.market ?? price.mid ?? price.low ?? price.high
}

export interface RemoteSet {
  id: string
  name: string
  series?: string
  releaseDate?: string
  printedTotal?: number
  code?: string
}

export interface RemoteCard {
  id: string
  name: string
  number?: string
  rarity?: string
  set: RemoteSet
  images?: { small?: string; large?: string }
  tcgplayer?: { url?: string; updatedAt?: string; prices?: Record<string, TCGPrice> }
  cardmarket?: { url?: string; prices?: { trendPrice?: number; avg7?: number; avg30?: number } }
}

export function priceMap(card: RemoteCard): Record<string, TCGPrice> {
  return card.tcgplayer?.prices ?? {}
}

export function cardNumberLabel(card: RemoteCard): string {
  const number = card.number || '—'
  const total = card.set.printedTotal
  return total && total > 0 ? `${number}/${total}` : `#${number}`
}

export function cardSubtitle(card: RemoteCard): string {
  const parts: string[] = []
  if (card.set.series) parts.push(card.set.series)
  parts.push(card.set.name)
  parts.push(cardNumberLabel(card))
  if (card.rarity) parts.push(card.rarity)
  return parts.join(' · ')
}

export function isJapanese(card: RemoteCard): boolean {
  return card.set.series === 'Japan'
}

export function lotNumberLabel(item: { number: string; printedTotal?: number }): string {
  return item.printedTotal && item.printedTotal > 0 ? `${item.number}/${item.printedTotal}` : `#${item.number}`
}

export const saleRevenue = (sale: SaleRecord) => sale.unitPrice * sale.quantity
export const saleCost = (sale: SaleRecord) => sale.unitCost * sale.quantity
export const saleProfit = (sale: SaleRecord) => saleRevenue(sale) - saleCost(sale)

// MARK: Conditions and grades

export const CONDITIONS = [
  { raw: 'Near Mint', short: 'NM' },
  { raw: 'Lightly Played', short: 'LP' },
  { raw: 'Moderately Played', short: 'MP' },
  { raw: 'Heavily Played', short: 'HP' },
  { raw: 'Damaged', short: 'DMG' }
] as const

export type CardCondition = (typeof CONDITIONS)[number]['raw']
export const NEAR_MINT: CardCondition = 'Near Mint'

export function resolveCondition(raw?: string | null): CardCondition {
  if (!raw) return NEAR_MINT
  const exact = CONDITIONS.find((c) => c.raw === raw)
  if (exact) return exact.raw
  const folded = raw.toLowerCase().replace(/[-_]/g, ' ')
  switch (folded) {
    case 'nm': case 'near mint': case 'nearmint': return 'Near Mint'
    case 'lp': case 'lightly played': case 'lightlyplayed': return 'Lightly Played'
    case 'mp': case 'moderately played': case 'moderatelyplayed': return 'Moderately Played'
    case 'hp': case 'heavily played': case 'heavilyplayed': return 'Heavily Played'
    case 'dmg': case 'damaged': return 'Damaged'
    default: return NEAR_MINT
  }
}

export function conditionShort(condition: CardCondition): string {
  return CONDITIONS.find((c) => c.raw === condition)?.short ?? 'NM'
}

export function storedCondition(condition: CardCondition): string | undefined {
  return condition === NEAR_MINT ? undefined : condition
}

export function conditionPrice(nmMarket: number | undefined, condition: CardCondition, listing: number | undefined): number | undefined {
  if (condition === NEAR_MINT) return nmMarket
  if (listing !== undefined && listing > 0) return listing
  return nmMarket
}

export const SLAB_GRADES = ['Raw', 'PSA 10', 'PSA 9', 'PSA 8', 'PSA 7', 'PSA 6', 'PSA 5', 'PSA 4', 'PSA 3', 'PSA 2', 'PSA 1'] as const
export type SlabGrade = (typeof SLAB_GRADES)[number]

export function resolveGrade(raw?: string | null): SlabGrade {
  return (SLAB_GRADES as readonly string[]).includes(raw ?? '') ? (raw as SlabGrade) : 'Raw'
}

export function storedGrade(grade: SlabGrade): string | undefined {
  return grade === 'Raw' ? undefined : grade
}

export function slabImage(grade?: string | null): string | undefined {
  const resolved = resolveGrade(grade)
  if (resolved === 'Raw') return undefined
  return `./${resolved.replace(' ', '')}Slab.png`
}

// MARK: Variants

export const VariantName = {
  display(key: string): string {
    switch (key) {
      case 'normal': return 'Normal'
      case 'holofoil': return 'Holofoil'
      case 'reverseHolofoil': return 'Reverse Holofoil'
      case '1stEditionHolofoil': return '1st Edition Holofoil'
      case '1stEditionNormal': return '1st Edition'
      case 'unlimitedHolofoil': return 'Unlimited Holofoil'
      case 'unlimited': return 'Unlimited'
      default: {
        let result = ''
        let previous = ''
        for (const ch of key) {
          const upper = ch !== ch.toLowerCase()
          const prevUpper = previous !== '' && previous !== previous.toLowerCase()
          if (previous && upper && !prevUpper) result += ' '
          result += ch
          previous = ch
        }
        return result ? result[0].toUpperCase() + result.slice(1) : key
      }
    }
  },
  sorted(keys: string[]): string[] {
    const rank = ['1stEditionHolofoil', '1stEditionNormal', 'unlimitedHolofoil', 'unlimited', 'holofoil', 'reverseHolofoil', 'normal']
    return [...keys].sort((a, b) => {
      const l = rank.indexOf(a) < 0 ? 100 : rank.indexOf(a)
      const r = rank.indexOf(b) < 0 ? 100 : rank.indexOf(b)
      return l !== r ? l - r : a.localeCompare(b)
    })
  },
  preferred(prices: Record<string, TCGPrice>, rarity?: string): string | undefined {
    const r = (rarity ?? '').toLowerCase()
    let order: string[]
    if (r.includes('reverse')) order = ['reverseHolofoil', 'holofoil', 'normal']
    else if (r.includes('holo') || r.includes('illustration') || r.includes('special')) order = ['holofoil', '1stEditionHolofoil', 'unlimitedHolofoil', 'reverseHolofoil', 'normal']
    else order = ['normal', '1stEditionNormal', 'holofoil', 'reverseHolofoil', 'unlimitedHolofoil']
    for (const key of order) if (prices[key]) return key
    return VariantName.sorted(Object.keys(prices))[0]
  },
  defaultFor(card: RemoteCard): string {
    const prices = priceMap(card)
    return VariantName.preferred(prices, card.rarity) ?? VariantName.sorted(Object.keys(prices))[0] ?? 'normal'
  }
}

// MARK: Sections and options

export type AppSection = 'portfolio' | 'inventory' | 'sold' | 'shows' | 'research' | 'photo' | 'labels' | 'listings'
export const SECTIONS: { id: AppSection; title: string }[] = [
  { id: 'portfolio', title: 'Portfolio' },
  { id: 'inventory', title: 'Inventory' },
  { id: 'sold', title: 'Sold' },
  { id: 'shows', title: 'Shows' },
  { id: 'research', title: 'Research' },
  { id: 'photo', title: 'Photo ID' },
  { id: 'labels', title: 'Labels' },
  { id: 'listings', title: 'eBay' }
]

export type InventorySort = 'value' | 'gain' | 'name' | 'quantity' | 'recent'
export const INVENTORY_SORTS: { id: InventorySort; title: string }[] = [
  { id: 'value', title: 'Value' },
  { id: 'gain', title: 'Gain' },
  { id: 'name', title: 'Name' },
  { id: 'quantity', title: 'Quantity' },
  { id: 'recent', title: 'Newest' }
]

export type ChartRange = 'd7' | 'd30' | 'd90' | 'd180' | 'd365' | 'all'
export const CHART_RANGES: { id: ChartRange; title: string; long: string; days: number }[] = [
  { id: 'd7', title: '7D', long: 'past week', days: 7 },
  { id: 'd30', title: '1M', long: 'past month', days: 30 },
  { id: 'd90', title: '3M', long: 'past 3 months', days: 90 },
  { id: 'd180', title: '6M', long: 'past 6 months', days: 182 },
  { id: 'd365', title: '1Y', long: 'past year', days: 365 },
  { id: 'all', title: 'All', long: 'all time', days: 3650 }
]
export const rangeInfo = (range: ChartRange) => CHART_RANGES.find((r) => r.id === range)!

export interface Banner {
  text: string
  isError: boolean
}
