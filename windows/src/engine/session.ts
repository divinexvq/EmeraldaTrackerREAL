import { isEditionVariant, withEditions } from './editions'
import { editDistance, pokemonNames, setCatalog } from './catalog'
import { conditionLadder, ConditionQuote } from './feeds'
import { library, Library } from './library'
import { AppSection, Banner, bestPrice, ChartRange, conditionPrice, InventorySort, isJapanese, Lot, NEAR_MINT, priceMap, RemoteCard, resolveCondition, resolveGrade, TCGPrice, VariantName, CardCondition, SlabGrade } from './models'
import { settings } from './settings'
import { Effect, sound } from './sound'
import { cardByID, CardPage, emptyFacets, emptyPlan, MarketSearch, productIDIn, sameOptions, search, SearchFacets, SearchOptions, standardOptions } from './tcgplayer'
import { newID, Observable, plural } from './util'

// Session.swift: everything on screen that isn't saved in the library.

export interface SearchSuggestion { kind: 'pokemon' | 'set' | 'owned' | 'recent'; title: string; detail: string }

export interface BundleLine { id: string; card: RemoteCard; variant: string; quantity: number; estimate?: number; condition?: string; grade?: string; photoPaths?: string[]; scanKey?: string; /** What this card cost, typed by hand, each. */ paidEach?: number }
export interface TradeLine { id: string; card: RemoteCard; variant: string; quantity: number; estimate?: number; condition?: string }
export interface TradeOffer { id: string; quantity: number; estimate?: number }

export interface AddRequest { id: string; card: RemoteCard; variant: string; condition: CardCondition; grade: SlabGrade; scan?: { key: string; photoPaths: string[] } }

export const publishedMarket = (card: RemoteCard, variant: string) => {
  const market = priceMap(card)[variant]?.market ?? 0
  return market > 0 ? market : undefined
}

interface CachedSearch { date: number; plan: MarketSearch; page: CardPage; results: RemoteCard[] }

export class Session extends Observable {
  section: AppSection = 'portfolio'
  selectedLotID?: string
  selectedSaleID?: string
  selectedCardID?: string
  inventoryQuery = ''
  soldQuery = ''
  inventorySort: InventorySort = 'value'
  collectionFilter = 'all'
  chartRange: ChartRange = 'd90'

  query = ''
  searchOptions: SearchOptions = standardOptions()
  searchFacets: SearchFacets = emptyFacets()
  searchCorrection?: string
  suggestions: SearchSuggestion[] = []
  focusSearchToken = 0
  results: RemoteCard[] = []
  totalCount = 0
  isSearching = false
  searchSummary = ''
  searchError?: string
  hasSearched = false
  isLoadingMore = false
  detailCache = new Map<string, RemoteCard>()
  conditionCache = new Map<string, ConditionQuote[]>()

  isRefreshing = false
  refreshLabel?: string
  banner?: Banner

  addRequest?: AddRequest
  sellLotID?: string
  removeLotID?: string
  settingsOpen = false
  bundleOpen = false
  bundleLines: BundleLine[] = []
  bundlePaid = 0
  bundlePaidCustom = false
  tradeOpen = false
  tradeLines: TradeLine[] = []
  tradeOffers: TradeOffer[] = []
  startShowSheet = false
  selectedShowID?: string

  private searchTimer?: ReturnType<typeof setTimeout>
  private searchGeneration = 0
  private bannerTimer?: ReturnType<typeof setTimeout>
  private plan: MarketSearch = emptyPlan()
  private nextOffset = 0
  private resultCache = new Map<string, CachedSearch>()
  private suggestionToken = 0
  private readonly firstPageSize = 60

  constructor(private lib: Library) {
    super()
  }

  update(change: (session: this) => void) {
    change(this)
    this.changed()
  }

  set<K extends keyof this>(key: K, value: this[K]) {
    if (this[key] === value) return
    this[key] = value
    this.changed()
  }

  go(section: AppSection) {
    if (this.section === section) return
    this.section = section
    this.changed()
  }

  get canLoadMore() {
    return this.hasSearched && !this.searchError && this.totalCount > this.results.length && this.nextOffset < this.totalCount
  }

  get selectedCard(): RemoteCard | undefined {
    if (!this.selectedCardID) return undefined
    return this.detailCache.get(this.selectedCardID) ?? this.results.find((c) => c.id === this.selectedCardID)
  }

  showBanner(text: string, error = false, effect?: Effect) {
    sound.play(effect ?? (error ? 'error' : 'notify'))
    this.banner = { text, isError: error }
    clearTimeout(this.bannerTimer)
    this.bannerTimer = setTimeout(() => { this.banner = undefined; this.changed() }, 4500)
    this.changed()
  }

  // MARK: Search

  queryChanged(text: string) {
    if (text === this.query) return
    this.query = text
    clearTimeout(this.searchTimer)
    this.updateSuggestions(text)
    const trimmed = text.trim()
    if (trimmed.length < 2 && !this.searchOptions.setName) {
      this.clearResults()
      this.changed()
      return
    }
    const cached = this.cachedSearch(trimmed)
    if (cached) { this.apply(cached); return }
    this.changed()
    this.searchTimer = setTimeout(() => this.runSearch(trimmed), 260)
  }

  submitSearch() {
    clearTimeout(this.searchTimer)
    this.suggestions = []
    const trimmed = this.query.trim()
    if (trimmed.length < 2 && !this.searchOptions.setName) { this.changed(); return }
    settings.rememberSearch(trimmed)
    this.runSearch(trimmed)
  }

  search(text: string) {
    this.query = text
    this.suggestions = []
    clearTimeout(this.searchTimer)
    const trimmed = text.trim()
    if (trimmed.length < 2 && !this.searchOptions.setName) { this.clearResults(); this.changed(); return }
    settings.rememberSearch(trimmed)
    const cached = this.cachedSearch(trimmed)
    if (cached) { this.apply(cached); return }
    this.runSearch(trimmed)
  }

  browseSet(name: string) {
    const words = this.query.trim()
    this.searchOptions = { ...this.searchOptions, setName: name, sort: words ? 'best' : 'priceHigh' }
    this.search(this.query)
  }

  setSearchOptions(change: (options: SearchOptions) => SearchOptions) {
    const next = change({ ...this.searchOptions })
    if (sameOptions(next, this.searchOptions)) return
    this.searchOptions = next
    const trimmed = this.query.trim()
    if (trimmed.length < 2 && !next.setName) { this.clearResults(); this.changed(); return }
    clearTimeout(this.searchTimer)
    const cached = this.cachedSearch(trimmed)
    if (cached) { this.apply(cached); return }
    this.runSearch(trimmed)
  }

  private clearResults() {
    this.results = []
    this.totalCount = 0
    this.searchError = undefined
    this.searchSummary = ''
    this.searchCorrection = undefined
    this.searchFacets = emptyFacets()
    this.isSearching = false
    this.isLoadingMore = false
    this.hasSearched = false
    this.selectedCardID = undefined
    this.nextOffset = 0
    this.plan = emptyPlan()
  }

  private cacheKey(text: string) {
    const o = this.searchOptions
    return [text.toLowerCase(), o.language, o.kind, o.sort, o.setName ?? ''].join('|')
  }

  private cachedSearch(text: string) {
    const hit = this.resultCache.get(this.cacheKey(text))
    return hit && Date.now() - hit.date < 300_000 ? hit : undefined
  }

  private apply(cached: CachedSearch) {
    this.searchGeneration += 1
    this.plan = cached.plan
    this.results = cached.results
    this.totalCount = cached.page.totalCount
    this.nextOffset = Math.max(cached.page.nextOffset, cached.results.length)
    this.searchSummary = cached.page.summary
    this.searchFacets = cached.page.facets
    this.searchCorrection = cached.page.correction
    this.searchError = undefined
    this.hasSearched = true
    this.isSearching = false
    for (const card of cached.results) this.detailCache.set(card.id, card)
    this.changed()
  }

  private storeCache(text: string) {
    if (!this.hasSearched || this.searchError) return
    this.resultCache.set(this.cacheKey(text), {
      date: Date.now(),
      plan: this.plan,
      page: { data: [], totalCount: this.totalCount, summary: this.searchSummary, nextOffset: this.nextOffset, facets: this.searchFacets, correction: this.searchCorrection },
      results: this.results
    })
    if (this.resultCache.size > 40) {
      const oldest = [...this.resultCache.entries()].sort((a, b) => a[1].date - b[1].date).slice(0, 10)
      for (const [key] of oldest) this.resultCache.delete(key)
    }
  }

  ownedNames: string[] = []

  private updateSuggestions(text: string) {
    const token = ++this.suggestionToken
    const trimmed = text.trim()
    const lowered = trimmed.toLowerCase()
    if (!trimmed) { this.suggestions = []; return }
    const list: SearchSuggestion[] = []
    const words = lowered.split(' ').filter(Boolean)
    const lastWord = words[words.length - 1] ?? lowered
    const head = words.slice(0, -1).join(' ')
    if (lastWord.length >= 2 && pokemonNames.englishNames.length) {
      const names = pokemonNames.englishNames
      let picked = names.filter((n) => n.toLowerCase().startsWith(lastWord)).sort((a, b) => a.length - b.length)
      if (!picked.length && lastWord.length >= 4) {
        const limit = lastWord.length <= 5 ? 1 : 2
        picked = names.map((n) => [n, editDistance(n.toLowerCase(), lastWord, 2)] as const).filter((p) => p[1] <= limit).sort((a, b) => a[1] - b[1]).map((p) => p[0])
      }
      for (const name of picked.slice(0, 4)) if (name.toLowerCase() !== lastWord) list.push({ kind: 'pokemon', title: head ? `${head} ${name}` : name, detail: 'Pokémon' })
    }
    for (const name of this.ownedNames.filter((n) => n.toLowerCase().includes(lowered)).slice(0, 3)) list.push({ kind: 'owned', title: name, detail: 'In your collection' })
    let recent = 0
    for (const item of settings.recentSearches) {
      if (item.toLowerCase().startsWith(lowered) && item.toLowerCase() !== lowered) {
        list.push({ kind: 'recent', title: item, detail: 'Recent' })
        if (++recent >= 2) break
      }
    }
    this.suggestions = dedupeSuggestions(list)
    setCatalog.suggestions(trimmed).then((sets) => {
      if (token !== this.suggestionToken || this.query !== text) return
      const extra = sets.map((set) => ({
        kind: 'set' as const,
        title: set.name,
        detail: [set.abbreviation, set.japanese ? 'Japanese' : '', set.releaseDate?.slice(0, 4) ?? ''].filter(Boolean).join(' · ')
      }))
      this.suggestions = dedupeSuggestions([...this.suggestions, ...extra])
      this.changed()
    })
  }

  selectCard(card: RemoteCard | undefined) {
    if (card) this.detailCache.set(card.id, card)
    this.selectedCardID = card?.id
    this.changed()
  }

  beginAdd(card: RemoteCard, variant?: string, condition: CardCondition = NEAR_MINT, grade: SlabGrade = 'Raw', scan?: AddRequest['scan']) {
    this.detailCache.set(card.id, card)
    this.addRequest = { id: newID(), card, variant: variant ?? VariantName.defaultFor(card), condition, grade, scan }
    this.changed()
  }

  // MARK: Bundle and trade

  openBundle() {
    this.closeTrade(false)
    this.section = 'research'
    this.bundleOpen = true
    this.changed()
  }

  closeBundle(notify = true) {
    this.bundleOpen = false
    this.bundleLines = []
    this.bundlePaid = 0
    this.bundlePaidCustom = false
    if (notify) this.changed()
  }

  addToBundle(card: RemoteCard, variant?: string, market?: number, extras: { condition?: string; grade?: string; photoPaths?: string[]; scanKey?: string } = {}) {
    this.detailCache.set(card.id, card)
    this.bundleOpen = true
    if (this.tradeOpen) this.closeTrade(false)
    if (this.section !== 'photo') this.section = 'research'
    const chosen = variant ?? VariantName.defaultFor(card)
    // A scanned card keeps its own line (and its own photos): it's that copy, not just another of the same card.
    const index = extras.scanKey || extras.photoPaths?.length ? -1 : this.bundleLines.findIndex((l) => l.card.id === card.id && l.variant === chosen && !l.scanKey && !l.photoPaths?.length)
    if (index >= 0) {
      const line = { ...this.bundleLines[index], quantity: Math.min(500, this.bundleLines[index].quantity + 1) }
      if (line.estimate === undefined && market && market > 0) line.estimate = market
      this.bundleLines = this.bundleLines.map((l, i) => (i === index ? line : l))
    } else {
      this.bundleLines = [...this.bundleLines, { id: newID(), card, variant: chosen, quantity: 1, estimate: market && market > 0 ? market : undefined, ...extras }]
    }
    this.changed()
  }

  updateBundleLine(id: string, change: (line: BundleLine) => BundleLine) {
    this.bundleLines = this.bundleLines.map((l) => (l.id === id ? change({ ...l }) : l))
    this.changed()
  }

  openTrade() {
    this.closeBundle(false)
    this.tradeOpen = true
    this.changed()
  }

  closeTrade(notify = true) {
    this.tradeOpen = false
    this.tradeLines = []
    this.tradeOffers = []
    if (notify) this.changed()
  }

  toggleTradeOffer(lot: Lot) {
    if (this.tradeOffers.some((o) => o.id === lot.id)) this.tradeOffers = this.tradeOffers.filter((o) => o.id !== lot.id)
    else if (lot.quantity > 0) this.tradeOffers = [...this.tradeOffers, { id: lot.id, quantity: 1 }]
    this.changed()
  }

  updateTradeOffer(id: string, change: (offer: TradeOffer) => TradeOffer) {
    this.tradeOffers = this.tradeOffers.map((o) => (o.id === id ? change({ ...o }) : o))
    this.changed()
  }

  addToTrade(card: RemoteCard) {
    this.detailCache.set(card.id, card)
    if (this.bundleOpen) this.closeBundle(false)
    this.tradeOpen = true
    this.section = 'research'
    const variant = VariantName.defaultFor(card)
    const index = this.tradeLines.findIndex((l) => l.card.id === card.id && l.variant === variant)
    if (index >= 0) this.tradeLines = this.tradeLines.map((l, i) => (i === index ? { ...l, quantity: Math.min(500, l.quantity + 1) } : l))
    else this.tradeLines = [...this.tradeLines, { id: newID(), card, variant, quantity: 1 }]
    this.changed()
  }

  updateTradeLine(id: string, change: (line: TradeLine) => TradeLine) {
    this.tradeLines = this.tradeLines.map((l) => (l.id === id ? change({ ...l }) : l))
    this.changed()
  }

  // MARK: Prices

  price = (lot: Lot): TCGPrice | undefined => {
    if (resolveGrade(lot.grade) !== 'Raw') {
      const market = lot.priceOverride ?? lot.marketPrice
      return market && market > 0 ? { market } : undefined
    }
    const condition = resolveCondition(lot.condition)
    if (condition !== NEAR_MINT) {
      const listing = this.conditionListing(lot.cardID, condition, lot.variant)
      if (listing !== undefined) return { market: listing }
      if (lot.marketPrice && lot.marketPrice > 0) return { market: lot.marketPrice }
      return undefined
    }
    if (lot.marketPrice && lot.marketPrice > 0) return clean({ low: lot.lowPrice, mid: lot.midPrice, high: lot.highPrice, market: lot.marketPrice })
    return this.adjusted(this.detailCache.get(lot.cardID) ? priceMap(this.detailCache.get(lot.cardID)!)[lot.variant] : undefined, lot.cardID, lot.condition, lot.variant)
  }

  /** Condition prices are per card, except 1st Edition and Unlimited, which have their own. */
  private conditionKey(cardID: string, variant?: string) { return isEditionVariant(variant) ? `${cardID}|${variant}` : cardID }

  private forgetConditions(cardID: string) {
    for (const key of [...this.conditionCache.keys()]) if (key === cardID || key.startsWith(`${cardID}|`)) this.conditionCache.delete(key)
  }

  /** Condition prices for every printing of this card that's in inventory. */
  private async ensureLotConditions(id: string) {
    const variants = new Map(this.lib.lots.filter((l) => l.cardID === id && resolveCondition(l.condition) !== NEAR_MINT).map((l) => [this.conditionKey(id, l.variant), l.variant]))
    for (const variant of variants.values()) await this.ensureConditions(id, this.listingLanguage(id), variant)
  }

  /** A card's current price, with each edition's own when inventory has one. */
  private async fetchCard(id: string, force = false): Promise<RemoteCard> {
    const card = await cardByID(id)
    return this.lib.lots.some((l) => l.cardID === id && isEditionVariant(l.variant)) ? withEditions(card, force) : card
  }

  conditionListing(cardID: string, condition: CardCondition, variant?: string): number | undefined {
    if (condition === NEAR_MINT) return undefined
    const price = this.conditionCache.get(this.conditionKey(cardID, variant))?.find((q) => q.id === condition)?.price
    return price && price > 0 ? price : undefined
  }

  listingLanguage(cardID: string): string {
    const card = this.detailCache.get(cardID)
    return card && isJapanese(card) ? 'Japanese' : 'English'
  }

  async ensureConditions(cardID: string, language: string, variant?: string) {
    const key = this.conditionKey(cardID, variant)
    if (this.conditionCache.get(key)?.some((q) => q.price !== undefined)) return
    const { quotes } = await conditionLadder(cardID, language, key === cardID ? undefined : VariantName.display(variant!))
    if (quotes.length) {
      this.conditionCache.set(key, quotes)
      this.changed()
    }
  }

  private adjusted(quote: TCGPrice | undefined, cardID: string, raw?: string, variant?: string): TCGPrice | undefined {
    const condition = resolveCondition(raw)
    const nm = quote?.market ?? bestPrice(quote)
    const listing = this.conditionListing(cardID, condition, variant)
    const priced = conditionPrice(nm, condition, listing)
    if (priced === undefined) return quote
    if (condition === NEAR_MINT || listing === undefined) return quote
    return { ...(quote ?? {}), market: priced }
  }

  async refreshAll() {
    const ids = [...new Set(this.lib.lots.map((l) => l.cardID))]
    if (!ids.length || this.isRefreshing) return
    this.isRefreshing = true
    this.refreshLabel = `Updating 0 of ${ids.length}`
    this.changed()
    let updated = 0
    let failed = 0
    const fetched = new Set<string>()
    const queue = [...ids]
    let lastFlush = Date.now()
    const flush = () => {
      this.refreshLabel = `Updating ${updated + failed} of ${ids.length}`
      lastFlush = Date.now()
      this.changed()
    }
    const worker = async () => {
      while (queue.length) {
        const id = queue.pop()!
        try {
          const card = await this.fetchCard(id)
          this.detailCache.set(id, card)
          this.forgetConditions(id)
          fetched.add(id)
          updated += 1
        } catch {
          failed += 1
        }
        if (Date.now() - lastFlush > 1000) flush()
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
    for (const id of fetched) {
      if (this.lib.lots.some((l) => l.cardID === id && resolveCondition(l.condition) !== NEAR_MINT)) {
        this.forgetConditions(id)
        await this.ensureLotConditions(id)
      }
    }
    this.persistInventoryQuotes(fetched)
    this.lib.captureSnapshot()
    this.isRefreshing = false
    this.refreshLabel = undefined
    if (failed === 0) this.showBanner(`Prices updated for ${updated} ${plural(updated, 'card', 'cards')}.`, false, 'refresh')
    else if (updated === 0) this.showBanner('Prices could not be refreshed. Check the connection and try again.', true)
    else this.showBanner(`Updated ${updated} cards. ${failed} could not be reached.`, true)
  }

  async refreshCard(id: string) {
    try {
      const card = await this.fetchCard(id, true)
      this.detailCache.set(id, card)
      this.forgetConditions(id)
      if (this.lib.lots.some((l) => l.cardID === id && resolveCondition(l.condition) !== NEAR_MINT)) await this.ensureLotConditions(id)
      this.persistInventoryQuotes(new Set([id]))
      this.lib.captureSnapshot()
      this.showBanner(`Price updated for ${card.name}.`, false, 'refresh')
    } catch (error: any) {
      this.showBanner(error?.message ?? 'The price could not be refreshed.', true)
    }
  }

  async ensureCard(id: string) {
    const missing = this.lib.lots.some((l) => l.cardID === id && (l.marketPrice ?? 0) <= 0 && resolveGrade(l.grade) === 'Raw')
    if (!missing) return
    if (!this.detailCache.has(id)) {
      try { this.detailCache.set(id, await this.fetchCard(id)) } catch { return }
    }
    if (this.lib.lots.some((l) => l.cardID === id && resolveCondition(l.condition) !== NEAR_MINT && (l.marketPrice ?? 0) <= 0)) await this.ensureLotConditions(id)
    this.persistInventoryQuotes(new Set([id]))
    this.changed()
  }

  rememberInventoryQuotes(ids?: Set<string>) {
    this.persistInventoryQuotes(ids ?? new Set(this.lib.lots.map((l) => l.cardID)))
  }

  private persistInventoryQuotes(ids: Set<string>) {
    const updates: Parameters<Library['storeMarkets']>[0] = []
    for (const lot of this.lib.lots) {
      if (!ids.has(lot.cardID) || resolveGrade(lot.grade) !== 'Raw') continue
      const card = this.detailCache.get(lot.cardID)
      const condition = resolveCondition(lot.condition)
      if (condition !== NEAR_MINT) {
        const listing = this.conditionListing(lot.cardID, condition, lot.variant)
        if (listing !== undefined) updates.push({ id: lot.id, market: listing, url: card?.tcgplayer?.url })
        continue
      }
      const raw = card ? fetchedQuote(lot, card) : undefined
      const priced = this.adjusted(raw, lot.cardID, lot.condition, lot.variant)
      const market = priced?.market ?? bestPrice(priced)
      if (!market || market <= 0) continue
      updates.push({ id: lot.id, market, low: priced?.low, mid: priced?.mid, high: priced?.high, url: card?.tcgplayer?.url })
    }
    this.lib.storeMarkets(updates)
  }

  // MARK: Running searches

  async loadMore() {
    if (!this.canLoadMore || this.isSearching || this.isLoadingMore) return
    const plan = this.plan
    const offset = this.nextOffset
    const generation = this.searchGeneration
    this.isLoadingMore = true
    this.changed()
    try {
      const [, page] = await search(this.query, { plan, from: offset, limit: this.firstPageSize })
      if (generation !== this.searchGeneration) return
      const existing = new Set(this.results.map((c) => c.id))
      const fresh = page.data.filter((c) => !existing.has(c.id) && (existing.add(c.id), true))
      this.results = [...this.results, ...fresh]
      this.totalCount = page.totalCount
      this.nextOffset = page.nextOffset
      for (const card of fresh) this.detailCache.set(card.id, card)
      this.storeCache(this.query.trim())
    } catch {
      if (generation === this.searchGeneration) this.searchError = `Loaded ${this.results.length} of ${this.totalCount}. TCGPlayer did not return the rest.`
    } finally {
      if (generation === this.searchGeneration) this.isLoadingMore = false
      this.changed()
    }
  }

  private async runSearch(text: string) {
    const generation = ++this.searchGeneration
    this.isSearching = true
    this.isLoadingMore = false
    this.searchError = undefined
    this.changed()
    const productID = productIDIn(text)
    try {
      if (productID) {
        const card = await cardByID(productID)
        if (generation !== this.searchGeneration) return
        this.detailCache.set(card.id, card)
        this.results = [card]
        this.totalCount = 1
        this.nextOffset = 1
        this.searchSummary = `TCGplayer product ${productID}`
        this.searchFacets = emptyFacets()
        this.searchCorrection = undefined
        this.hasSearched = true
        this.selectedCardID = card.id
        sound.play('pop')
        return
      }
      const [plan, page] = await search(text, { from: 0, limit: this.firstPageSize, options: this.searchOptions })
      if (generation !== this.searchGeneration) return
      this.plan = plan
      this.nextOffset = page.nextOffset
      this.results = page.data
      this.totalCount = page.totalCount
      this.searchSummary = page.summary
      this.searchFacets = page.facets
      this.searchCorrection = page.correction
      this.hasSearched = true
      this.searchError = undefined
      if (this.selectedCardID && !page.data.some((c) => c.id === this.selectedCardID)) this.selectedCardID = undefined
      for (const card of page.data) this.detailCache.set(card.id, card)
      if (page.data.length) sound.play('pop')
      this.storeCache(text)
    } catch (error: any) {
      if (generation !== this.searchGeneration) return
      this.hasSearched = true
      this.results = []
      this.totalCount = 0
      this.searchError = productID ? 'That TCGplayer link could not be opened.' : (error?.message ?? 'Could not reach TCGplayer.')
    } finally {
      if (generation === this.searchGeneration) this.isSearching = false
      this.changed()
    }
  }
}

function fetchedQuote(lot: Lot, card: RemoteCard): TCGPrice | undefined {
  const prices = priceMap(card)
  const exact = prices[lot.variant]
  if (exact && (exact.market ?? bestPrice(exact) ?? 0) > 0) return exact
  const folded = Object.entries(prices).find(([key]) => key.toLowerCase() === lot.variant.toLowerCase())?.[1]
  if (folded && (folded.market ?? bestPrice(folded) ?? 0) > 0) return folded
  // A 1st Edition card with no price of its own must not take the ordinary card's.
  if (isEditionVariant(lot.variant)) return undefined
  const priced = Object.values(prices).filter((p) => (p.market ?? bestPrice(p) ?? 0) > 0)
  return priced.length === 1 ? priced[0] : undefined
}

function dedupeSuggestions(list: SearchSuggestion[]): SearchSuggestion[] {
  const seen = new Set<string>()
  return list.filter((s) => {
    const key = s.kind + s.title.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 9)
}

function clean(price: TCGPrice): TCGPrice {
  const out: TCGPrice = {}
  for (const [key, value] of Object.entries(price)) if (value !== undefined && value !== null) (out as any)[key] = value
  return out
}

export const session = new Session(library)
library.quoteFor = session.price
