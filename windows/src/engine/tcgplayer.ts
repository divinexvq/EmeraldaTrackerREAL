import { DESKTOP_UA, getJSON, HttpRequest } from './bridge'
import { pokemonNames, SearchLexicon, setCatalog } from './catalog'
import { RemoteCard, TCGPrice } from './models'
import { sleep } from './util'

// PokemonAPI.swift: TCGplayer search, product details and the search plan that reads set codes,
// collector numbers and rarity words out of what was typed.

export class APIError extends Error {
  constructor(public status: number, kind: 'status' | 'decoding' = 'status') {
    super(
      kind === 'decoding'
        ? 'The price service returned data this app could not read.'
        : status === 429 || status === 403
          ? 'TCGPlayer is limiting requests. Try the search again in a moment.'
          : 'The price service had a temporary problem. Search again in a moment.'
    )
  }
}

export type Language = 'all' | 'english' | 'japanese'
export type Kind = 'all' | 'cards' | 'sealed'
export type Sort = 'best' | 'priceHigh' | 'priceLow' | 'newest' | 'oldest' | 'name'

export const LANGUAGES: { id: Language; title: string }[] = [
  { id: 'all', title: 'All' },
  { id: 'english', title: 'English' },
  { id: 'japanese', title: 'Japanese' }
]
export const KINDS: { id: Kind; title: string }[] = [
  { id: 'all', title: 'Everything' },
  { id: 'cards', title: 'Singles' },
  { id: 'sealed', title: 'Sealed' }
]
export const SORTS: { id: Sort; title: string }[] = [
  { id: 'best', title: 'Best match' },
  { id: 'priceHigh', title: 'Price: high to low' },
  { id: 'priceLow', title: 'Price: low to high' },
  { id: 'newest', title: 'Newest sets' },
  { id: 'oldest', title: 'Oldest sets' },
  { id: 'name', title: 'Name' }
]

export interface SearchOptions {
  language: Language
  kind: Kind
  sort: Sort
  setName?: string
}

export const standardOptions = (): SearchOptions => ({ language: 'all', kind: 'all', sort: 'best' })

export const sameOptions = (a: SearchOptions, b: SearchOptions) =>
  a.language === b.language && a.kind === b.kind && a.sort === b.sort && (a.setName ?? '') === (b.setName ?? '')

const productLines = (language: Language) => (language === 'english' ? ['pokemon'] : language === 'japanese' ? ['pokemon-japan'] : ['pokemon', 'pokemon-japan'])
const productTypes = (kind: Kind) => (kind === 'cards' ? ['Cards'] : kind === 'sealed' ? ['Sealed Products'] : [])
const sortBody = (sort: Sort): { field?: string; order?: string } => {
  switch (sort) {
    case 'best': return {}
    case 'priceHigh': return { field: 'market-price', order: 'desc' }
    case 'priceLow': return { field: 'market-price', order: 'asc' }
    case 'newest': return { field: 'release-date', order: 'desc' }
    case 'oldest': return { field: 'release-date', order: 'asc' }
    case 'name': return { field: 'product-name', order: 'asc' }
  }
}

export interface SearchFacet { value: string; count: number }
export interface SearchFacets { sets: SearchFacet[]; types: SearchFacet[]; lines: SearchFacet[] }
export const emptyFacets = (): SearchFacets => ({ sets: [], types: [], lines: [] })

export interface CardPage {
  data: RemoteCard[]
  totalCount: number
  summary: string
  nextOffset: number
  facets: SearchFacets
  didYouMean?: string
  correction?: string
}

export interface MarketSearch {
  apiQuery: string
  sets: string[]
  rarities: string[]
  nameTokens: string[]
  number?: [number, number]
  numberText?: string
  summary: string
  options: SearchOptions
  inferredSets: boolean
  correction?: string
}

export const emptyPlan = (): MarketSearch => ({ apiQuery: '', sets: [], rarities: [], nameTokens: [], summary: '', options: standardOptions(), inferredSets: false })

const STOPWORDS = new Set(['the', 'of', 'and', 'a', 'an', 'set', 'pokemon', 'card', 'tcg', 'expansion', 'pack'])
const RARITIES: [string, string][] = [
  ['special illustration rare', 'Special Illustration Rare'],
  ['special art rare', 'Special Art Rare'],
  ['character super rare', 'Character Super Rare'],
  ['illustration rare', 'Illustration Rare'],
  ['character rare', 'Character Rare'],
  ['amazing rare', 'Amazing Rare'],
  ['radiant rare', 'Radiant Rare'],
  ['double rare', 'Double Rare'],
  ['secret rare', 'Secret Rare'],
  ['shiny rare', 'Shiny Rare'],
  ['hyper rare', 'Hyper Rare'],
  ['ultra rare', 'Ultra Rare'],
  ['super rare', 'Super Rare'],
  ['holo rare', 'Holo Rare'],
  ['art rare', 'Art Rare'],
  ['sir', 'Special Illustration Rare'],
  ['sar', 'Special Art Rare'],
  ['ir', 'Illustration Rare'],
  ['ar', 'Art Rare'],
  ['ur', 'Ultra Rare'],
  ['holo', 'Holo Rare'],
  ['uncommon', 'Uncommon'],
  ['common', 'Common'],
  ['promo', 'Promo'],
  ['rare', 'Rare']
]

interface Parsed {
  allTokens: string[]
  nameTokens: string[]
  number?: [number, number]
  numberText?: string
  rarities: string[]
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function parseSearch(raw: string): Parsed {
  let text = ` ${raw.toLowerCase()} `
  const rarities: string[] = []
  const phrases = [...RARITIES].sort((a, b) => b[0].length - a[0].length)
  for (const [phrase, canonical] of phrases) {
    const pattern = new RegExp(`\\b${escape(phrase)}\\b`, 'g')
    if (!pattern.test(text)) continue
    if (!rarities.includes(canonical)) rarities.push(canonical)
    text = text.replace(new RegExp(`\\b${escape(phrase)}\\b`, 'g'), ' ')
  }
  let number: [number, number] | undefined
  let numberText: string | undefined
  const match = /\b(\d{1,4})\s*\/\s*(\d{1,4})\b/.exec(text)
  if (match) {
    number = [parseInt(match[1], 10), parseInt(match[2], 10)]
    numberText = `${match[1]}/${match[2]}`
    text = text.slice(0, match.index) + text.slice(match.index + match[0].length)
  }
  const tokens = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return {
    allTokens: tokens,
    nameTokens: tokens.filter((t) => t.length > 1 && !STOPWORDS.has(t)),
    number,
    numberText,
    rarities
  }
}

function summaryOf(sets: string[], numberText: string | undefined, rarities: string[]): string {
  const parts: string[] = []
  if (sets.length) parts.push(sets.join(', '))
  if (numberText) parts.push(numberText)
  if (rarities.length) parts.push(rarities.join(', '))
  return parts.join(' · ')
}

function score(plan: Pick<MarketSearch, 'nameTokens' | 'number' | 'rarities' | 'sets'>, card: RemoteCard): number {
  let total = 0
  if (plan.number && parseInt(card.number ?? '', 10) === plan.number[0] && card.set.printedTotal === plan.number[1]) total += 8
  if (plan.rarities.some((r) => r.toLowerCase() === (card.rarity ?? '').toLowerCase())) total += 4
  if (plan.sets.some((s) => s.toLowerCase() === card.set.name.toLowerCase())) total += 4
  const name = card.name.toLowerCase()
  const hits = plan.nameTokens.reduce((s, t) => s + (name.includes(t) ? 1 : 0), 0)
  total += hits * 2
  if (plan.nameTokens.length && hits === plan.nameTokens.length) total += 2
  return total
}

function dedupe(cards: RemoteCard[]): RemoteCard[] {
  const seen = new Set<string>()
  return cards.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)))
}

function rank(cards: RemoteCard[], plan: MarketSearch): RemoteCard[] {
  const order = new Map<string, number>()
  cards.forEach((c, i) => { if (!order.has(c.id)) order.set(c.id, i) })
  return dedupe(cards).sort((a, b) => {
    const l = score(plan, a)
    const r = score(plan, b)
    return l !== r ? r - l : (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9)
  })
}

interface TCGProduct {
  productId: number | string
  productName: string
  setName?: string
  setId?: number
  rarityName?: string
  productLineName?: string
  marketPrice?: number
  lowestPrice?: number
  medianPrice?: number
  foilOnly?: boolean
  customAttributes?: { number?: string; releaseDate?: string }
  setCode?: string
}

const positive = (value?: number | null) => (typeof value === 'number' && value > 0 ? value : undefined)

export function productToCard(product: TCGProduct): RemoteCard {
  const id = String(Math.trunc(Number(product.productId)))
  const raw = product.customAttributes?.number ?? ''
  let number = raw
  let total: number | undefined
  const parts = raw.split('/')
  if (parts.length >= 2 && /^\d+$/.test(parts.slice(1).join('/'))) {
    number = parts[0]
    total = parseInt(parts.slice(1).join('/'), 10)
  }
  const variant = product.foilOnly ? 'holofoil' : 'normal'
  const quote: TCGPrice = {}
  const low = positive(product.lowestPrice)
  const mid = positive(product.medianPrice)
  const market = positive(product.marketPrice)
  if (low !== undefined) quote.low = low
  if (mid !== undefined) quote.mid = mid
  if (market !== undefined) quote.market = market
  return {
    id,
    name: product.productName,
    number,
    rarity: product.rarityName,
    set: {
      id: product.setId !== undefined && product.setId !== null ? String(Math.trunc(product.setId)) : '',
      name: product.setName ?? 'Unknown set',
      series: product.productLineName === 'Pokemon Japan' ? 'Japan' : undefined,
      releaseDate: product.customAttributes?.releaseDate?.slice(0, 10),
      printedTotal: total,
      code: product.setCode
    },
    images: {
      small: `https://tcgplayer-cdn.tcgplayer.com/product/${id}_200w.jpg`,
      large: `https://product-images.tcgplayer.com/fit-in/437x614/${id}.jpg`
    },
    tcgplayer: { url: `https://www.tcgplayer.com/product/${id}`, prices: { [variant]: quote } }
  }
}

async function fetchJSON<T>(request: HttpRequest): Promise<T> {
  let lastStatus = -1
  for (let attempt = 0; attempt < 4; attempt++) {
    let response
    try {
      response = await getJSON<T>({ timeout: 40000, ...request, headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json', ...(request.body ? { 'Content-Type': 'application/json' } : {}), ...request.headers } })
    } catch (error) {
      if (attempt < 3) { await sleep(300 * (attempt + 1)); continue }
      throw error
    }
    if (response.status >= 200 && response.status < 300) {
      if (response.data === null) throw new APIError(response.status, 'decoding')
      return response.data
    }
    lastStatus = response.status
    if ([500, 502, 503, 504].includes(response.status) && attempt < 3) { await sleep(300 * (attempt + 1)); continue }
    throw new APIError(response.status)
  }
  throw new APIError(lastStatus)
}

interface SearchEnvelope {
  results: {
    results?: TCGProduct[]
    totalResults?: number
    aggregations?: Record<string, { value?: string; count?: number }[]>
    didYouMean?: { suggestion?: string }
  }[]
}

async function fetchSearchPage(query: string, from: number, plan: MarketSearch, size: number) {
  const term: Record<string, string[]> = { productLineName: productLines(plan.options.language) }
  const types = productTypes(plan.options.kind)
  if (types.length) term.productTypeName = types
  if (plan.sets.length) term.setName = plan.sets
  if (plan.rarities.length) term.rarityName = plan.rarities
  const body = {
    algorithm: 'sales_synonym_v2',
    from,
    size,
    filters: { term, range: {}, match: {} },
    context: { cart: {}, shippingCountry: 'US' },
    settings: { useFuzzySearch: true, didYouMean: {} },
    sort: sortBody(plan.options.sort)
  }
  const envelope = await fetchJSON<SearchEnvelope>({
    url: `https://mp-search-api.tcgplayer.com/v1/search/request?q=${encodeURIComponent(query)}&isList=false`,
    method: 'POST',
    body: JSON.stringify(body)
  })
  const bucket = envelope.results?.[0]
  const products = bucket?.results ?? []
  const facet = (rows?: { value?: string; count?: number }[]) => (rows ?? []).filter((r) => r.value).map((r) => ({ value: r.value!, count: Math.trunc(Number(r.count ?? 0)) }))
  return {
    cards: products.map(productToCard),
    total: typeof bucket?.totalResults === 'number' ? bucket.totalResults : products.length,
    facets: { sets: facet(bucket?.aggregations?.setName), types: facet(bucket?.aggregations?.productTypeName), lines: facet(bucket?.aggregations?.productLineName) },
    didYouMean: bucket?.didYouMean?.suggestion
  }
}

async function fetchBatch(plan: MarketSearch, from: number, limit: number): Promise<CardPage> {
  const collected: RemoteCard[] = []
  let offset = Math.max(0, from)
  let total = 0
  let facets = emptyFacets()
  let didYouMean: string | undefined
  const end = offset + limit
  let first = true
  while (offset < end) {
    const size = Math.min(50, end - offset)
    const page = await fetchSearchPage(plan.apiQuery, offset, plan, size)
    if (first) {
      facets = page.facets
      didYouMean = page.didYouMean
      first = false
    }
    total = page.total
    collected.push(...page.cards)
    if (!page.cards.length || offset + page.cards.length >= total) {
      offset = total
      break
    }
    offset += page.cards.length
  }
  const ordered = plan.options.sort === 'best' ? rank(collected, plan) : dedupe(collected)
  return { data: ordered, totalCount: total, summary: plan.summary, nextOffset: Math.min(offset, total), facets, didYouMean }
}

async function resolve(trimmed: string, input: SearchOptions): Promise<MarketSearch> {
  const parsed = parseSearch(trimmed)
  const options = { ...input }
  let nameTokens = parsed.nameTokens
  let tokens = parsed.allTokens
  const strip = (set: Set<string>) => {
    tokens = tokens.filter((t) => !set.has(t))
    nameTokens = nameTokens.filter((t) => !set.has(t))
  }
  if (tokens.some((t) => SearchLexicon.japaneseWords.has(t))) {
    if (options.language === 'all') options.language = 'japanese'
    strip(SearchLexicon.japaneseWords)
  }
  if (tokens.some((t) => SearchLexicon.englishWords.has(t))) {
    if (options.language === 'all') options.language = 'english'
    strip(SearchLexicon.englishWords)
  }
  if (tokens.some((t) => SearchLexicon.sealedWords.has(t))) {
    if (options.kind === 'all') options.kind = 'sealed'
    strip(SearchLexicon.sealedWords)
  }
  let sets: string[] = []
  let inferredSets = false
  if (options.setName) {
    sets = [options.setName]
  } else if (tokens.length) {
    await pokemonNames.load()
    const index = await setCatalog.matcher()
    if (index) {
      const match = index.match(tokens, trimmed, options.language, pokemonNames.englishTokens)
      if (match.sets.length) {
        sets = match.sets.map((s) => s.name)
        inferredSets = true
        nameTokens = nameTokens.filter((t) => !match.consumed.has(t))
        tokens = tokens.filter((t) => !match.consumed.has(t))
      }
    }
  }
  const words = tokens.filter((t) => !STOPWORDS.has(t) || nameTokens.includes(t))
  if (parsed.numberText) words.push(parsed.numberText)
  return {
    apiQuery: words.join(' '),
    sets,
    rarities: parsed.rarities,
    nameTokens,
    number: parsed.number,
    numberText: parsed.numberText,
    summary: summaryOf(sets, parsed.numberText, parsed.rarities),
    options,
    inferredSets
  }
}

export async function search(query: string, options: { plan?: MarketSearch; from?: number; limit?: number; options?: SearchOptions } = {}): Promise<[MarketSearch, CardPage]> {
  const trimmed = query.trim()
  const limit = Math.max(1, options.limit ?? 100)
  const from = options.from ?? 0
  if (options.plan) return [options.plan, await fetchBatch(options.plan, from, limit)]
  const searchOptions = options.options ?? standardOptions()
  if (!trimmed && !searchOptions.setName) return [emptyPlan(), { data: [], totalCount: 0, summary: '', nextOffset: 0, facets: emptyFacets() }]
  let plan = await resolve(trimmed, searchOptions)
  let page = await fetchBatch(plan, from, limit)
  if (page.totalCount === 0 && (plan.inferredSets || plan.rarities.length)) {
    const parsed = parseSearch(trimmed)
    plan = { ...plan, sets: plan.inferredSets ? [] : plan.sets, rarities: [], inferredSets: false, nameTokens: parsed.nameTokens, apiQuery: trimmed }
    plan.summary = summaryOf(plan.sets, plan.numberText, [])
    page = await fetchBatch(plan, from, limit)
  }
  const suggestion = page.didYouMean?.trim()
  if (suggestion && suggestion.toLowerCase() !== plan.apiQuery.toLowerCase()) {
    if (page.totalCount === 0) {
      plan = { ...plan, nameTokens: parseSearch(suggestion).nameTokens, apiQuery: suggestion, correction: suggestion }
      page = await fetchBatch(plan, from, limit)
    } else if (plan.nameTokens.length && !page.data.slice(0, 12).some((card) => plan.nameTokens.every((t) => card.name.toLowerCase().includes(t)))) {
      plan = { ...plan, nameTokens: parseSearch(suggestion).nameTokens, correction: suggestion }
      page.data = rank(page.data, plan)
    }
  }
  page.correction = plan.correction
  return [plan, page]
}

export async function cardByID(id: string): Promise<RemoteCard> {
  const productID = parseInt(id, 10)
  if (!(productID > 0)) throw new APIError(-1)
  const product = await fetchJSON<TCGProduct>({ url: `https://mp-search-api.tcgplayer.com/v2/product/${productID}/details` })
  return productToCard(product)
}

export function productIDIn(text: string): string | undefined {
  const lowered = text.toLowerCase()
  const at = lowered.indexOf('tcgplayer.com/product/')
  if (at < 0) return undefined
  const digits = /^\d+/.exec(lowered.slice(at + 'tcgplayer.com/product/'.length))
  return digits?.[0]
}
