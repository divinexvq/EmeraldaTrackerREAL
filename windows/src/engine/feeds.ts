import { bridge, DESKTOP_UA, getJSON } from './bridge'
import { CONDITIONS } from './models'
import { sleep } from './util'

// MarketFeeds.swift and EbaySoldSearch.swift: lowest TCGplayer listing per condition, and recent
// sales from Fanatics, Goldin and eBay.

export interface ConditionQuote {
  id: string
  name: string
  shortName: string
  price?: number
  shipping?: number
}

export interface AuctionSale {
  id: string
  source: string
  title: string
  price: number
  date?: number
  slab: string
  grade: string
  saleType: string
  imageURL?: string
  url?: string
}

export interface PreviewQuery {
  productID: string
  name: string
  setName: string
  number: string
  language: string
}

export function keyword(query: PreviewQuery): string {
  const parts = ['Pokemon', query.name]
  if (query.setName) parts.push(query.setName)
  const digits = query.number.split('/')[0] ?? query.number
  if (digits) parts.push(digits)
  return parts.join(' ')
}

export type SlabFilter = 'Raw' | 'PSA' | 'CGC' | 'Other'
export const SLAB_FILTERS: SlabFilter[] = ['Raw', 'PSA', 'CGC', 'Other']

export interface PreviewReport {
  conditions: ConditionQuote[]
  fanatics: AuctionSale[]
  goldin: AuctionSale[]
  conditionNote?: string
  fanaticsNote?: string
  goldinNote?: string
}

export const emptyReport = (): PreviewReport => ({ conditions: [], fanatics: [], goldin: [] })

async function data(request: Parameters<typeof getJSON>[0]): Promise<any | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await getJSON<any>({ timeout: 25000, ...request })
      if (response.status >= 200 && response.status < 300) return response.data
      if ([403, 429, 500, 502, 503, 504].includes(response.status) && attempt === 0) { await sleep(600); continue }
      return null
    } catch {
      if (attempt === 0) { await sleep(300); continue }
      return null
    }
  }
  return null
}

async function lowestListing(productID: number, condition: string, language: string, printing?: string): Promise<{ price?: number; shipping?: number } | null> {
  const body = {
    filters: {
      term: { sellerStatus: 'Live', channelId: 0, language: [language], condition: [condition], ...(printing ? { printing: [printing] } : {}) },
      range: { quantity: { gte: 1 } },
      exclude: { channelExclusion: [0] }
    },
    from: 0,
    size: 1,
    sort: { field: 'price+shipping', order: 'asc' },
    context: { shippingCountry: 'US', cart: {} }
  }
  const envelope = await data({
    url: `https://mp-search-api.tcgplayer.com/v1/product/${productID}/listings`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': DESKTOP_UA },
    body: JSON.stringify(body)
  })
  if (envelope === null) return null
  const row = envelope?.results?.[0]?.results?.[0]
  const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) || undefined : undefined)
  return row ? { price: num(row.price), shipping: num(row.shippingPrice) } : {}
}

export async function conditionLadder(productID: string, language: string, printing?: string): Promise<{ quotes: ConditionQuote[]; note?: string }> {
  const id = parseInt(productID, 10)
  const blank = CONDITIONS.map((c) => ({ id: c.raw, name: c.raw, shortName: c.short }) as ConditionQuote)
  if (!(id > 0)) return { quotes: blank, note: 'Condition prices need a TCGPlayer product.' }
  let failures = 0
  const quotes = await Promise.all(CONDITIONS.map(async (c, index) => {
    const row = await lowestListing(id, c.raw, language, printing)
    if (row === null) { failures += 1; return blank[index] }
    return { ...blank[index], price: row.price, shipping: row.shipping }
  }))
  return { quotes, note: failures === CONDITIONS.length ? 'TCGPlayer is limiting condition lookups. Open the card again in a moment.' : undefined }
}

const mentions = (name: string, title: string) => name.trim().length >= 2 && title.toLowerCase().includes(name.trim().toLowerCase())
const isSingleCard = (title: string) => !['lot of', 'collection', 'assorted', 'cards including', 'different cards'].some((w) => title.toLowerCase().includes(w))
const number = (value: unknown) => (typeof value === 'number' ? value : typeof value === 'string' ? parseFloat(value.replace(/,/g, '').trim()) || undefined : undefined)
const day = (value?: string) => (value && value.length >= 10 ? Date.parse(value.slice(0, 10) + 'T00:00:00Z') || undefined : undefined)

function saleType(auction: string): string {
  const value = auction.toUpperCase()
  if (value.includes('FIX') || value === 'BO' || value.includes('BUY')) return 'Fixed Price'
  if (value.includes('WEEK') || value.includes('AUCTION') || !value) return 'Auction'
  return auction.charAt(0).toUpperCase() + auction.slice(1).toLowerCase()
}

const spacedGrades = (title: string) => title.replace(/\b(PSA|CGC|BGS|BECKETT|SGC|HGA|CSG|ACE|TAG|GMA)(?=\d)/gi, '$1 ')

export function classify(service: string, title: string): { slab: string; label: string } {
  const ordered = ['PSA', 'CGC', 'BGS', 'BECKETT', 'SGC', 'HGA', 'CSG', 'ACE', 'TAG', 'GMA']
  const upperTitle = spacedGrades(title).toUpperCase()
  const serviceName = service.toUpperCase().trim()
  let found = ''
  if (ordered.includes(serviceName)) found = serviceName === 'BECKETT' ? 'BGS' : serviceName
  else for (const name of ordered) if (new RegExp(`\\b${name}\\b`).test(upperTitle)) { found = name === 'BECKETT' ? 'BGS' : name; break }
  const slab = found === 'PSA' ? 'PSA' : found === 'CGC' ? 'CGC' : found === '' ? 'Raw' : 'Other'
  if (slab === 'Raw') return { slab, label: 'Raw' }
  const match = /(PSA|CGC|BGS|SGC|HGA|CSG|ACE|TAG)(?:\s+[A-Z0-9+-]+)*\s*(AUTH|[0-9]+(?:\.[0-9])?)/i.exec(spacedGrades(title))
  if (match) return { slab, label: match[0].toUpperCase() }
  return { slab, label: serviceName || found }
}

async function fanatics(query: PreviewQuery): Promise<{ sales: AuctionSale[]; note?: string }> {
  const object = await data({
    url: `https://sales-history-api.services.fanaticscollect.com/api/v1/pub/sales?title=${encodeURIComponent(keyword(query))}&page=0&size=7`,
    headers: { Accept: 'application/json', Origin: 'https://sales-history.fanaticscollect.com', Referer: 'https://sales-history.fanaticscollect.com/', 'User-Agent': DESKTOP_UA }
  })
  const records = object?._embedded?.SalesRecords
  if (!Array.isArray(records)) return { sales: [], note: 'Fanatics is unavailable right now.' }
  const sales: AuctionSale[] = []
  for (const record of records) {
    const title = String(record.title ?? '')
    const price = number(record.purchasePrice)
    if (!mentions(query.name, title) || !isSingleCard(title) || !price || price <= 0) continue
    const classified = classify(String(record.gradingService ?? ''), title)
    const auction = String(record.auctionType ?? '').toUpperCase()
    const ref = number(record.refId)
    sales.push({
      id: String(record.id ?? crypto.randomUUID()),
      source: 'Fanatics',
      title,
      price,
      date: day(record.soldDate),
      slab: classified.slab,
      grade: classified.label,
      saleType: saleType(auction),
      imageURL: record.thumbnailImage1 ?? record.smallImage1,
      url: ref ? `https://www.fanaticscollect.com/${auction === 'FIXED' || auction === 'BO' ? 'buy-now' : 'weekly'}/${Math.trunc(ref)}` : undefined
    })
  }
  return { sales: sales.slice(0, 7) }
}

async function goldin(query: PreviewQuery): Promise<{ sales: AuctionSale[]; note?: string }> {
  const object = await data({
    url: 'https://d1wu47wucybvr3.cloudfront.net/api/lots_v2',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://goldin.co', Referer: 'https://goldin.co/', 'User-Agent': DESKTOP_UA },
    body: JSON.stringify({ search: { queryType: 'Ending_Soonest', keyword: keyword(query), size: 7, from: 0, show_only: 'Sold' } })
  })
  const lots = object?.searchalgolia?.lots
  if (!Array.isArray(lots)) return { sales: [], note: 'Goldin is unavailable right now.' }
  const sales: AuctionSale[] = []
  for (const lot of lots) {
    const title = String(lot.title ?? '')
    const price = number(lot.current_price)
    if (!String(lot.status ?? '').toLowerCase().includes('sold') || !mentions(query.name, title) || !isSingleCard(title) || !price || price <= 0) continue
    const classified = classify('', title)
    const slug = String(lot.meta_slug ?? '')
    const image = String(lot.primary_image_name ?? '')
    sales.push({
      id: String(lot.lot_id ?? crypto.randomUUID()),
      source: 'Goldin',
      title,
      price,
      date: day(lot.end_timestamp),
      slab: classified.slab,
      grade: classified.label,
      saleType: saleType(String(lot.auction_type ?? '')),
      imageURL: image ? `https://d2tt46f3mh26nl.cloudfront.net/${image}@1x` : undefined,
      url: slug ? `https://goldin.co/item/${slug}` : undefined
    })
  }
  return { sales: sales.slice(0, 7) }
}

export async function loadPreview(query: PreviewQuery): Promise<PreviewReport> {
  const [conditions, fan, gold] = await Promise.all([conditionLadder(query.productID, query.language), fanatics(query), goldin(query)])
  return { conditions: conditions.quotes, conditionNote: conditions.note, fanatics: fan.sales, fanaticsNote: fan.note, goldin: gold.sales, goldinNote: gold.note }
}

// MARK: eBay

function isMeta(line: string): boolean {
  const value = line.toLowerCase()
  if (value.startsWith('sold') || value.startsWith('$') || value.startsWith('+$') || value.startsWith('us $') || value.startsWith('au $')) return true
  if (['buy it now', 'or best offer', 'best offer', 'auction', 'new (other)', 'brand new', 'pre-owned', 'sponsored', 'shop on ebay'].includes(value)) return true
  if (value.includes('delivery') || value.includes('located in') || value.includes('watcher')) return true
  if (value.includes('out of 5 stars') || value.includes('product rating') || value.includes('opens in a new window')) return true
  return /^\d+\s+bids?$/.test(value)
}

function soldDate(blob: string): number | undefined {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  let match = /Sold\s+([A-Za-z]{3,9})\s+(\d{1,2}),\s+(\d{4})/.exec(blob)
  if (match) {
    const month = months.indexOf(match[1].slice(0, 3).toLowerCase())
    if (month >= 0) return Date.UTC(parseInt(match[3]), month, parseInt(match[2]))
  }
  match = /Sold\s+(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})/.exec(blob)
  if (match) {
    const month = months.indexOf(match[2].slice(0, 3).toLowerCase())
    if (month >= 0) return Date.UTC(parseInt(match[3]), month, parseInt(match[1]))
  }
  return undefined
}

export function ebaySale(id: string, text: string, image: string): AuctionSale | undefined {
  const lines = text.replace(/Opens in a new window or tab/g, '\n').replace(/derosnopS/g, '').split(/\n/).map((l) => l.trim()).filter(Boolean)
  const title = lines.find((l) => !isMeta(l) && l.length > 6)
  if (!title || /shop on ebay/i.test(title)) return undefined
  let price = 0
  for (const line of lines) {
    if (line.startsWith('+')) continue
    const m = /\$\s*([0-9][0-9,]*(?:\.[0-9]{2})?)/.exec(line)
    if (m) { const value = parseFloat(m[1].replace(/,/g, '')); if (value > 0) { price = value; break } }
  }
  const blob = lines.join('\n')
  const classified = classify('', blob)
  const seller = lines.find((l) => (l.toLowerCase().startsWith('ebay - ') || l.toLowerCase().startsWith('seller ')) && l.length < 40)
  const lower = blob.toLowerCase()
  return {
    id: `ebay-${id}`,
    source: seller ? `eBay - ${seller}` : 'eBay',
    title,
    price,
    date: soldDate(blob),
    slab: classified.slab,
    grade: classified.label,
    saleType: lower.includes('best offer') ? 'Best Offer' : lower.includes('auction') || lower.includes('bid') ? 'Auction' : 'Fixed Price',
    imageURL: image || undefined,
    url: `https://www.ebay.com/itm/${id}`
  }
}

const scoped = (kw: string, slab: SlabFilter) => (slab === 'PSA' ? `${kw} PSA` : slab === 'CGC' ? `${kw} CGC` : kw)

export async function ebaySolds(kw: string, slab: SlabFilter, page: number): Promise<{ sales: AuctionSale[]; needsSignIn: boolean }> {
  try {
    const result = await bridge.ebaySearch(scoped(kw, slab), page)
    const seen = new Set<string>()
    const sales = result.rows
      .map((row) => ebaySale(row.id, row.text, row.img))
      .filter((s): s is AuctionSale => !!s && !seen.has(s.id) && (seen.add(s.id), true))
      .filter((s) => slab === 'Raw' || s.slab === slab)
    return { sales, needsSignIn: result.needsSignIn }
  } catch {
    return { sales: [], needsSignIn: false }
  }
}

export async function ebaySignIn(kw: string): Promise<AuctionSale[]> {
  const rows = await bridge.ebaySignIn(`${kw} PSA`)
  return rows.map((row) => ebaySale(row.id, row.text, row.img)).filter((s): s is AuctionSale => !!s)
}
