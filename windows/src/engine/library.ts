import { bridge } from './bridge'
import { PortfolioMath, QuoteFor } from './math'
import {
  CardCollection,
  CardCondition,
  conditionShort,
  LibraryDocument,
  Lot,
  NEAR_MINT,
  PortfolioSnapshot,
  priceMap,
  RemoteCard,
  resolveCondition,
  resolveGrade,
  SaleRecord,
  ShowEvent,
  ShowSession,
  SlabGrade,
  storedCondition,
  storedGrade,
  TCGPrice
} from './models'
import { Money } from './settings'
import { isoDate, newID, Observable, plural, sameDay, time } from './util'

export const LIBRARY_FILE = 'library.json'

/** Records that arrived from the sync server, ready for applySync. */
export interface SyncChange {
  collections: CardCollection[]
  lots: Lot[]
  sales: SaleRecord[]
  snapshots: PortfolioSnapshot[]
  shows: ShowSession[]
  events: ShowEvent[]
  deleted: Partial<Record<SyncKind, Set<string>>>
}

export type SyncKind = 'collection' | 'lot' | 'sale' | 'snapshot' | 'show' | 'event'

export function emptyChange(): SyncChange {
  return { collections: [], lots: [], sales: [], snapshots: [], shows: [], events: [], deleted: {} }
}

export function changeIsEmpty(change: SyncChange): boolean {
  return !change.collections.length && !change.lots.length && !change.sales.length && !change.snapshots.length
    && !change.shows.length && !change.events.length && Object.values(change.deleted).every((set) => !set || set.size === 0)
}

export interface BundleInput {
  card: RemoteCard
  variant: string
  quantity: number
  unitCost: number
  listPrice?: number
  condition?: string
  grade?: string
  market?: number
}

export interface TradeInput {
  card: RemoteCard
  variant: string
  quantity: number
  unitCost: number
  condition?: string
  market?: number
}

export class Library extends Observable {
  collections: CardCollection[] = []
  lots: Lot[] = []
  sales: SaleRecord[] = []
  snapshots: PortfolioSnapshot[] = []
  pricePoints: LibraryDocument['pricePoints'] = []
  shows: ShowSession[] = []
  events: ShowEvent[] = []
  saveError?: string
  loadError?: string
  loaded = false
  quoteFor: QuoteFor = () => undefined
  onSaved?: () => void

  private applyingSync = false
  private snapshotTimer?: ReturnType<typeof setTimeout>
  private lastPlayedConditions = new Map<string, string>()
  private clearedConditions = new Set<string>()
  private writing: Promise<void> = Promise.resolve()

  async load() {
    try {
      const text = await bridge.readData(LIBRARY_FILE)
      if (text) this.applyDocument(JSON.parse(text))
    } catch {
      const text = await bridge.readData(LIBRARY_FILE).catch(() => null)
      if (text) await bridge.writeData('library.bad.json', text).catch(() => undefined)
      this.loadError = 'The saved library could not be read. A backup is next to the original file, and a new library was started.'
    }
    this.loaded = true
    if (!this.collections.length) {
      this.collections = [{ id: newID(), name: 'Main', createdAt: isoDate(), sortIndex: 0 }]
      this.save()
    }
    this.stripSaleQuotes()
    this.changed()
  }

  /** Reads a library.json from another device (or a backup) and replaces this library with it. */
  importDocument(text: string): string | undefined {
    try {
      const parsed = JSON.parse(text)
      if (!Array.isArray(parsed.lots) || !Array.isArray(parsed.collections)) return undefined
      this.applyDocument(parsed)
      if (!this.collections.length) this.collections = [{ id: newID(), name: 'Main', createdAt: isoDate(), sortIndex: 0 }]
      this.save()
      return `Imported ${this.lots.length} ${plural(this.lots.length, 'lot', 'lots')} and ${this.sales.length} ${plural(this.sales.length, 'sale', 'sales')}.`
    } catch {
      return undefined
    }
  }

  private applyDocument(doc: Partial<LibraryDocument>) {
    this.collections = doc.collections ?? []
    this.lots = doc.lots ?? []
    this.sales = doc.sales ?? []
    this.snapshots = doc.snapshots ?? []
    this.pricePoints = doc.pricePoints ?? []
    this.shows = doc.shows ?? []
    this.events = doc.events ?? []
    this.rememberPlayedConditions()
  }

  get activeShow(): ShowSession | undefined {
    return this.shows.find((show) => !show.endedAt)
  }

  get totals() {
    return PortfolioMath.totals(this.lots, this.sales, this.quoteFor)
  }

  // MARK: Shows

  startShow(name: string, notes: string): ShowSession | undefined {
    if (this.activeShow) return undefined
    const trimmed = name.trim()
    if (!trimmed) return undefined
    const show: ShowSession = { id: newID(), name: trimmed, startedAt: isoDate(), notes: notes.trim() }
    this.shows = [show, ...this.shows]
    this.save()
    return show
  }

  endShow(): ShowSession | undefined {
    const index = this.shows.findIndex((show) => !show.endedAt)
    if (index < 0) return undefined
    this.shows[index] = { ...this.shows[index], endedAt: isoDate() }
    const ended = this.shows[index]
    this.shows = [...this.shows]
    this.save()
    return ended
  }

  resumeShow(id: string): ShowSession | undefined {
    const index = this.shows.findIndex((show) => show.id === id)
    if (this.activeShow || index < 0 || !this.shows[index].endedAt) return undefined
    const { endedAt: _ended, ...rest } = this.shows[index]
    this.shows[index] = rest
    this.shows = [...this.shows]
    this.save()
    return rest
  }

  // MARK: Collections

  collectionName(id?: string): string {
    return this.collections.find((c) => c.id === id)?.name ?? 'Collection'
  }

  defaultCollectionID(preferring: string): string {
    if (this.collections.some((c) => c.id === preferring)) return preferring
    return [...this.collections].sort((a, b) => a.sortIndex - b.sortIndex)[0]?.id ?? newID()
  }

  createCollection(name: string): string | undefined {
    const trimmed = name.trim()
    if (!trimmed) return undefined
    const id = newID()
    const next = Math.max(-1, ...this.collections.map((c) => c.sortIndex)) + 1
    this.collections = [...this.collections, { id, name: trimmed, createdAt: isoDate(), sortIndex: next }]
    this.save()
    return id
  }

  renameCollection(id: string, name: string) {
    const trimmed = name.trim()
    const index = this.collections.findIndex((c) => c.id === id)
    if (!trimmed || index < 0) return
    this.collections[index] = { ...this.collections[index], name: trimmed }
    this.collections = [...this.collections]
    this.save()
  }

  /** Removes a collection. Its cards move to `moveTo`; only without one are they taken out of inventory. */
  deleteCollection(id: string, moveTo?: string) {
    if (this.collections.length <= 1 || !this.collections.some((c) => c.id === id)) return
    if (moveTo !== undefined) {
      if (moveTo === id || !this.collections.some((c) => c.id === moveTo)) return
      this.lots = this.lots.map((lot) => (lot.collectionID === id ? { ...lot, collectionID: moveTo } : lot))
    } else this.lots = this.lots.filter((lot) => lot.collectionID !== id)
    this.collections = this.collections.filter((c) => c.id !== id)
    this.recordSnapshot()
    this.save()
  }

  // MARK: Buying

  addLot(options: {
    card: RemoteCard
    variant: string
    quantity: number
    unitCost: number
    collectionID: string
    acquiredAt: string
    notes: string
    condition?: CardCondition
    grade?: SlabGrade
    market?: number
  }): string | undefined {
    const { card, variant, quantity, unitCost, collectionID, acquiredAt } = options
    const condition = options.condition ?? NEAR_MINT
    const grade = options.grade ?? 'Raw'
    if (quantity <= 0 || unitCost < 0 || !this.collections.some((c) => c.id === collectionID)) return undefined
    const graded = grade !== 'Raw'
    if (graded && (options.market ?? 0) <= 0) return undefined
    const quote = graded ? undefined : priceMap(card)[variant]
    const kept = graded ? options.market : Library.keptRawMarket(quote, condition, options.market)
    const plain = !graded && condition === NEAR_MINT
    const notes = options.notes.trim()
    this.lots = [...this.lots, clean({
      id: newID(),
      collectionID,
      cardID: card.id,
      name: card.name,
      setName: card.set.name,
      setID: card.set.id,
      number: card.number ?? '',
      printedTotal: card.set.printedTotal,
      rarity: card.rarity ?? '',
      imageSmall: card.images?.small ?? '',
      imageLarge: card.images?.large ?? card.images?.small ?? '',
      variant,
      quantity,
      averageCost: unitCost,
      acquiredAt,
      notes,
      marketPrice: kept,
      lowPrice: plain ? quote?.low : undefined,
      midPrice: plain ? quote?.mid : undefined,
      highPrice: plain ? quote?.high : undefined,
      priceUpdatedAt: kept === undefined ? undefined : isoDate(),
      tcgplayerURL: card.tcgplayer?.url,
      priceOverride: graded ? options.market : undefined,
      condition: graded ? undefined : storedCondition(condition),
      grade: storedGrade(grade)
    })]
    this.logShow('buy', `Bought ${quantity} × ${card.name}`, notes, this.collectionName(collectionID), unitCost * quantity, acquiredAt)
    this.recordSnapshot()
    this.save()
    return `Added ${quantity} × ${card.name} to ${this.collectionName(collectionID)}`
  }

  addBundle(lines: BundleInput[], collectionID: string, acquiredAt: string): string | undefined {
    if (!lines.length || !this.collections.some((c) => c.id === collectionID)) return undefined
    if (!lines.every((l) => l.quantity > 0 && l.unitCost >= 0 && (resolveGrade(l.grade) === 'Raw' || (l.market ?? 0) > 0))) return undefined
    const added: Lot[] = []
    for (const line of lines) {
      const graded = resolveGrade(line.grade) !== 'Raw'
      const condition = resolveCondition(line.condition)
      const plain = !graded && condition === NEAR_MINT
      const quote = plain ? priceMap(line.card)[line.variant] : undefined
      const kept = graded ? line.market : Library.keptRawMarket(quote, condition, line.market)
      added.push(clean({
        id: newID(),
        collectionID,
        cardID: line.card.id,
        name: line.card.name,
        setName: line.card.set.name,
        setID: line.card.set.id,
        number: line.card.number ?? '',
        printedTotal: line.card.set.printedTotal,
        rarity: line.card.rarity ?? '',
        imageSmall: line.card.images?.small ?? '',
        imageLarge: line.card.images?.large ?? line.card.images?.small ?? '',
        variant: line.variant,
        quantity: line.quantity,
        averageCost: line.unitCost,
        acquiredAt,
        notes: 'Bundle',
        marketPrice: kept,
        lowPrice: plain ? quote?.low : undefined,
        midPrice: plain ? quote?.mid : undefined,
        highPrice: plain ? quote?.high : undefined,
        priceUpdatedAt: kept === undefined ? undefined : isoDate(),
        tcgplayerURL: line.card.tcgplayer?.url,
        priceOverride: graded ? line.market : undefined,
        listPrice: line.listPrice,
        condition: graded ? undefined : line.condition,
        grade: graded ? line.grade : undefined
      }))
    }
    this.lots = [...this.lots, ...added]
    const copies = lines.reduce((s, l) => s + l.quantity, 0)
    const spent = lines.reduce((s, l) => s + l.unitCost * l.quantity, 0)
    this.logShow('buy', `Bought ${copies} ${plural(copies, 'card', 'cards')}`, 'Bundle', this.collectionName(collectionID), spent, acquiredAt)
    this.recordSnapshot()
    this.save()
    return `Added ${copies} ${plural(copies, 'copy', 'copies')} from the bundle`
  }

  addCopies(id: string, quantity: number, unitCost: number): string | undefined {
    const index = this.lots.findIndex((l) => l.id === id)
    if (quantity <= 0 || unitCost < 0 || index < 0) return undefined
    const lot = this.lots[index]
    const newQuantity = lot.quantity + quantity
    const averageCost = (lot.averageCost * lot.quantity + unitCost * quantity) / newQuantity
    this.replaceLot(index, { ...lot, averageCost, quantity: newQuantity })
    this.logShow('buy', `Bought ${quantity} × ${lot.name}`, '', this.collectionName(lot.collectionID), unitCost * quantity, isoDate())
    this.recordSnapshot()
    this.save()
    return `Added ${quantity} × ${lot.name}`
  }

  addTrade(lines: TradeInput[], outgoing: { id: string; quantity: number; unitPrice: number }[], collectionID: string, acquiredAt: string, percent: number): string | undefined {
    if (!lines.length || !outgoing.length || !this.collections.some((c) => c.id === collectionID)) return undefined
    if (!lines.every((l) => l.quantity > 0 && l.unitCost >= 0)) return undefined
    if (new Set(outgoing.map((o) => o.id)).size !== outgoing.length) return undefined
    for (const offer of outgoing) {
      const lot = this.lots.find((l) => l.id === offer.id)
      if (offer.quantity <= 0 || offer.unitPrice < 0 || !lot || offer.quantity > lot.quantity) return undefined
    }
    const awayNames: string[] = []
    let awayProfit = 0
    for (const offer of outgoing) {
      const index = this.lots.findIndex((l) => l.id === offer.id)
      if (index < 0) return undefined
      const lot = this.lots[index]
      this.sales = [...this.sales, this.saleFrom(lot, offer.quantity, offer.unitPrice, acquiredAt, 'Trade', this.activeShow?.id)]
      awayProfit += (offer.unitPrice - lot.averageCost) * offer.quantity
      awayNames.push(lot.name)
      this.takeFromLot(index, offer.quantity)
    }
    for (const line of lines) {
      const condition = resolveCondition(line.condition)
      const quote = condition === NEAR_MINT ? priceMap(line.card)[line.variant] : undefined
      const kept = Library.keptRawMarket(quote, condition, line.market)
      this.lots = [...this.lots, clean({
        id: newID(),
        collectionID,
        cardID: line.card.id,
        name: line.card.name,
        setName: line.card.set.name,
        setID: line.card.set.id,
        number: line.card.number ?? '',
        printedTotal: line.card.set.printedTotal,
        rarity: line.card.rarity ?? '',
        imageSmall: line.card.images?.small ?? '',
        imageLarge: line.card.images?.large ?? line.card.images?.small ?? '',
        variant: line.variant,
        quantity: line.quantity,
        averageCost: line.unitCost,
        acquiredAt,
        notes: 'Trade',
        marketPrice: kept,
        lowPrice: condition === NEAR_MINT ? quote?.low : undefined,
        midPrice: condition === NEAR_MINT ? quote?.mid : undefined,
        highPrice: condition === NEAR_MINT ? quote?.high : undefined,
        priceUpdatedAt: kept === undefined ? undefined : isoDate(),
        tcgplayerURL: line.card.tcgplayer?.url,
        condition: line.condition
      })]
    }
    const copies = lines.reduce((s, l) => s + l.quantity, 0)
    const spent = lines.reduce((s, l) => s + l.unitCost * l.quantity, 0)
    const awayCopies = outgoing.reduce((s, o) => s + o.quantity, 0)
    const incomingNames = lines.map((l) => l.card.name).join(', ')
    this.logShow('trade', `Traded ${awayCopies} away for ${copies}`, `${Math.round(percent)}% · away ${awayNames.join(', ')} · in ${incomingNames}`, this.collectionName(collectionID), awayProfit, acquiredAt)
    this.recordSnapshot()
    this.save()
    return `Traded away ${awayCopies} ${plural(awayCopies, 'card', 'cards')} for ${copies}. New cards are in at ${Money.usd(spent)}.`
  }

  // MARK: Selling

  sell(id: string, quantity: number, unitPrice: number, date: string, notes: string): string | undefined {
    const index = this.lots.findIndex((l) => l.id === id)
    if (quantity <= 0 || unitPrice < 0 || index < 0) return undefined
    const lot = this.lots[index]
    const sold = Math.min(quantity, lot.quantity)
    if (sold <= 0) return undefined
    this.sales = [...this.sales, this.saleFrom(lot, sold, unitPrice, date, notes.trim(), this.activeShow?.id)]
    this.takeFromLot(index, sold)
    this.recordSnapshot()
    this.save()
    return `Sold ${sold} × ${lot.name} for ${Money.usd(unitPrice * sold)}`
  }

  sellBundle(lines: { id: string; quantity: number; unitPrice: number }[], date: string, notes: string): string | undefined {
    if (lines.length < 2) return undefined
    if (!lines.every((l) => l.quantity > 0 && l.unitPrice >= 0)) return undefined
    if (new Set(lines.map((l) => l.id)).size !== lines.length) return undefined
    for (const line of lines) {
      const lot = this.lots.find((l) => l.id === line.id)
      if (!lot || line.quantity > lot.quantity) return undefined
    }
    const note = notes.trim() || 'Bundle'
    const showID = this.activeShow?.id
    let copies = 0
    let proceeds = 0
    for (const line of lines) {
      const index = this.lots.findIndex((l) => l.id === line.id)
      if (index < 0) return undefined
      const lot = this.lots[index]
      this.sales = [...this.sales, this.saleFrom(lot, line.quantity, line.unitPrice, date, note, showID)]
      copies += line.quantity
      proceeds += line.unitPrice * line.quantity
      this.takeFromLot(index, line.quantity)
    }
    this.recordSnapshot()
    this.save()
    return `Sold ${copies} copies as a bundle for ${Money.usd(proceeds)}`
  }

  removeCopies(id: string, quantity: number): string | undefined {
    const index = this.lots.findIndex((l) => l.id === id)
    if (quantity <= 0 || index < 0) return undefined
    const lot = this.lots[index]
    const removed = Math.min(quantity, lot.quantity)
    this.takeFromLot(index, removed)
    this.recordSnapshot()
    this.save()
    return `Removed ${removed} × ${lot.name} without a sale`
  }

  /** Removes whole lots without recording sales (lost, given away, or added by mistake). */
  removeLots(ids: string[]): string | undefined {
    let lots = 0
    let units = 0
    for (const id of ids) {
      const index = this.lots.findIndex((l) => l.id === id)
      if (index < 0) continue
      units += this.lots[index].quantity
      this.takeFromLot(index, this.lots[index].quantity)
      lots++
    }
    if (!lots) return undefined
    this.recordSnapshot()
    this.save()
    return `Removed ${units} ${units === 1 ? 'card' : 'cards'} (${lots} ${lots === 1 ? 'lot' : 'lots'}) without a sale`
  }

  undoSale(id: string): string | undefined {
    const sale = this.sales.find((s) => s.id === id)
    if (!sale) return undefined
    const collectionID = this.resolvedCollectionID(sale.collectionID)
    const gradedMarket = resolveGrade(sale.grade) === 'Raw' ? undefined : sale.marketPrice
    this.lots = [...this.lots, clean({
      id: newID(),
      collectionID,
      cardID: sale.cardID,
      name: sale.name,
      setName: sale.setName,
      setID: '',
      number: sale.number,
      printedTotal: sale.printedTotal,
      rarity: '',
      imageSmall: sale.imageSmall,
      imageLarge: sale.imageSmall,
      variant: sale.variant,
      quantity: sale.quantity,
      averageCost: sale.unitCost,
      acquiredAt: sale.soldAt,
      notes: '',
      marketPrice: gradedMarket,
      priceUpdatedAt: gradedMarket === undefined ? undefined : isoDate(),
      priceOverride: gradedMarket,
      condition: sale.condition,
      grade: sale.grade
    })]
    this.sales = this.sales.filter((s) => s.id !== id)
    this.recordSnapshot()
    this.save()
    return `Returned ${sale.quantity} × ${sale.name} to inventory`
  }

  // MARK: Editing a lot

  moveLots(ids: string[], collectionID: string): string | undefined {
    const wanted = new Set(ids)
    if (!this.collections.some((c) => c.id === collectionID)) return undefined
    const moving = this.lots.filter((l) => wanted.has(l.id) && l.collectionID !== collectionID)
    if (!moving.length) return undefined
    this.lots = this.lots.map((l) => (wanted.has(l.id) && l.collectionID !== collectionID ? { ...l, collectionID } : l))
    this.save()
    const copies = moving.reduce((n, l) => n + l.quantity, 0)
    return `Moved ${copies} ${plural(copies, 'card', 'cards')} to ${this.collectionName(collectionID)}`
  }

  /** The lots saved together with this one from the same bundle. */
  bundleMates(id: string): Lot[] {
    const lot = this.lots.find((l) => l.id === id)
    if (!lot) return []
    return this.lots.filter((l) => l.id === id || (lot.notes === 'Bundle' && l.notes === 'Bundle' && l.acquiredAt === lot.acquiredAt && l.collectionID === lot.collectionID))
  }

  /** Corrects which card a lot is. The lot stays the same one: its SKU, photos, cost, quantity, condition, date and notes are kept. */
  changeCard(id: string, card: RemoteCard, variant: string): string | undefined {
    const index = this.lots.findIndex((l) => l.id === id)
    if (index < 0) return undefined
    const lot = this.lots[index]
    if (lot.cardID === card.id && lot.variant === variant) return undefined
    const graded = resolveGrade(lot.grade) !== 'Raw'
    const plain = !graded && resolveCondition(lot.condition) === NEAR_MINT
    const quote = plain ? priceMap(card)[variant] : undefined
    const kept = graded ? lot.marketPrice : Library.keptRawMarket(quote, resolveCondition(lot.condition))
    this.replaceLot(index, clean({
      ...lot,
      cardID: card.id,
      name: card.name,
      setName: card.set.name,
      setID: card.set.id,
      number: card.number ?? '',
      printedTotal: card.set.printedTotal,
      rarity: card.rarity ?? '',
      imageSmall: card.images?.small ?? '',
      imageLarge: card.images?.large ?? card.images?.small ?? '',
      variant,
      // Prices belonged to the wrong card. A slab's price is typed by hand, so that one stays until it's changed.
      marketPrice: kept,
      lowPrice: quote?.low,
      midPrice: quote?.mid,
      highPrice: quote?.high,
      priceUpdatedAt: graded ? lot.priceUpdatedAt : kept === undefined ? undefined : isoDate(),
      cardmarketTrend: undefined,
      priceOverride: graded ? lot.priceOverride : undefined,
      listPrice: undefined,
      tcgplayerURL: card.tcgplayer?.url
    }))
    this.recordSnapshot()
    this.save()
    return `Changed to ${card.name}. The SKU is the same.`
  }

  move(id: string, collectionID: string) {
    const index = this.lots.findIndex((l) => l.id === id)
    if (index < 0 || !this.collections.some((c) => c.id === collectionID)) return
    this.replaceLot(index, { ...this.lots[index], collectionID })
    this.save()
  }

  setCost(id: string, cost: number) {
    const index = this.lots.findIndex((l) => l.id === id)
    if (cost < 0 || index < 0 || Math.abs(this.lots[index].averageCost - cost) <= 0.0001) return
    this.replaceLot(index, { ...this.lots[index], averageCost: cost })
    this.save()
    this.scheduleSnapshot()
  }

  /** Corrects what several lots cost, each copy. */
  setCosts(costs: { id: string; unitCost: number }[]): number {
    const next = new Map(costs.filter((c) => c.unitCost >= 0 && Number.isFinite(c.unitCost)).map((c) => [c.id, c.unitCost]))
    let changed = 0
    this.lots = this.lots.map((l) => {
      const cost = next.get(l.id)
      if (cost === undefined || Math.abs(l.averageCost - cost) <= 0.0001) return l
      changed++
      return { ...l, averageCost: cost }
    })
    if (changed) { this.save(); this.scheduleSnapshot() }
    return changed
  }

  setOverride(id: string, price: number | undefined) {
    const index = this.lots.findIndex((l) => l.id === id)
    if (index < 0 || (price !== undefined && price < 0)) return
    this.replaceLot(index, clean({ ...this.lots[index], priceOverride: price }))
    this.save()
    this.scheduleSnapshot()
  }

  setGrade(id: string, grade: SlabGrade) {
    const index = this.lots.findIndex((l) => l.id === id)
    if (index < 0) return
    const lot = this.lots[index]
    const stored = storedGrade(grade)
    if (lot.grade === stored) return
    const previous = resolveGrade(lot.grade)
    const next: Lot = { ...lot, grade: stored }
    const wipe = grade === 'Raw' || previous === 'Raw' || lot.priceOverride === undefined
    if (wipe) {
      next.priceOverride = undefined
      next.marketPrice = undefined
      next.lowPrice = undefined
      next.midPrice = undefined
      next.highPrice = undefined
      next.priceUpdatedAt = undefined
    }
    this.replaceLot(index, clean(next))
    this.save()
    this.scheduleSnapshot()
  }

  setManualMarket(id: string, price: number) {
    const index = this.lots.findIndex((l) => l.id === id)
    if (price <= 0 || index < 0) return
    const lot = this.lots[index]
    if (lot.priceOverride !== undefined && Math.abs(lot.priceOverride - price) < 0.0001 && lot.marketPrice !== undefined && Math.abs(lot.marketPrice - price) < 0.0001) return
    this.replaceLot(index, clean({ ...lot, priceOverride: price, marketPrice: price, lowPrice: undefined, midPrice: undefined, highPrice: undefined, priceUpdatedAt: isoDate() }))
    this.save()
    this.scheduleSnapshot()
  }

  setCondition(id: string, condition: CardCondition) { this.setConditions([id], condition) }

  /** Changes the condition of raw cards (slabs keep their grade) and returns the lots that changed. Their market price is looked up again. */
  setConditions(ids: string[], condition: CardCondition): string[] {
    const wanted = new Set(ids)
    const stored = storedCondition(condition)
    const changed: string[] = []
    this.lots = this.lots.map((lot) => {
      if (!wanted.has(lot.id) || resolveGrade(lot.grade) !== 'Raw' || lot.condition === stored) return lot
      changed.push(lot.id)
      if (stored === undefined) {
        this.clearedConditions.add(lot.id)
        this.lastPlayedConditions.delete(lot.id)
      } else {
        this.clearedConditions.delete(lot.id)
        this.lastPlayedConditions.set(lot.id, stored)
      }
      return clean({ ...lot, condition: stored, marketPrice: undefined, lowPrice: undefined, midPrice: undefined, highPrice: undefined, priceUpdatedAt: undefined })
    })
    if (changed.length) { this.save(); this.scheduleSnapshot() }
    return changed
  }

  storeMarkets(updates: { id: string; market: number; low?: number; mid?: number; high?: number; url?: string }[]) {
    let changed = false
    for (const update of updates) {
      const index = this.lots.findIndex((l) => l.id === update.id)
      if (update.market <= 0 || index < 0) continue
      const current = this.lots[index]
      if (resolveGrade(current.grade) !== 'Raw') continue
      const same = current.marketPrice !== undefined && Math.abs(current.marketPrice - update.market) < 0.0001
        && current.lowPrice === update.low && current.midPrice === update.mid && current.highPrice === update.high
        && (current.tcgplayerURL === update.url || update.url === undefined)
      if (same) continue
      this.replaceLot(index, clean({
        ...current,
        marketPrice: update.market,
        lowPrice: update.low,
        midPrice: update.mid,
        highPrice: update.high,
        tcgplayerURL: update.url ?? current.tcgplayerURL,
        priceUpdatedAt: isoDate()
      }))
      changed = true
    }
    if (changed) this.save()
  }

  setListPrice(id: string, price: number | undefined) {
    const index = this.lots.findIndex((l) => l.id === id)
    if (index < 0) return
    const lot = this.lots[index]
    if (price !== undefined) {
      if (price < 0 || lot.listPrice === price) return
    } else if (lot.listPrice === undefined) return
    this.replaceLot(index, clean({ ...lot, listPrice: price }))
    this.save()
  }

  setPhotos(id: string, photos: string[]) {
    const index = this.lots.findIndex((l) => l.id === id)
    if (index < 0 || JSON.stringify(this.lots[index].photos ?? []) === JSON.stringify(photos)) return
    this.replaceLot(index, clean({ ...this.lots[index], photos: photos.length ? photos : undefined }))
    this.save()
  }

  setListed(ids: string[], listed: boolean): number {
    const wanted = new Set(ids)
    let changed = 0
    this.lots = this.lots.map((l) => {
      if (!wanted.has(l.id) || !!l.listedAt === listed) return l
      changed++
      return clean({ ...l, listedAt: listed ? isoDate() : undefined })
    })
    if (changed) this.save()
    return changed
  }

  updateNotes(id: string, notes: string) {
    const index = this.lots.findIndex((l) => l.id === id)
    if (index < 0 || this.lots[index].notes === notes) return
    this.replaceLot(index, { ...this.lots[index], notes })
    this.save()
  }

  // MARK: Snapshots

  captureSnapshot() {
    const before = JSON.stringify(this.snapshots)
    this.recordSnapshot()
    if (JSON.stringify(this.snapshots) !== before) this.save()
  }

  private scheduleSnapshot() {
    clearTimeout(this.snapshotTimer)
    this.snapshotTimer = setTimeout(() => this.captureSnapshot(), 700)
  }

  recordSnapshot() {
    if (!this.lots.length && !this.sales.length && !this.snapshots.length) return
    const current = this.totals
    const now = new Date()
    const index = this.snapshots.map((s) => sameDay(new Date(time(s.date)), now)).lastIndexOf(true)
    if (index >= 0) {
      const last = this.snapshots[index]
      const unchanged = Math.abs(last.marketValue - current.marketValue) < 0.009
        && Math.abs(last.costBasis - current.costBasis) < 0.009
        && last.units === current.units
        && Math.abs(last.realizedProfit - current.realized) < 0.009
      if (unchanged) return
      const updated: PortfolioSnapshot = { id: last.id, date: isoDate(now), marketValue: current.marketValue, costBasis: current.costBasis, units: current.units, realizedProfit: current.realized }
      this.snapshots = this.snapshots
        .map((s, i) => (i === index ? updated : s))
        .filter((s) => !(sameDay(new Date(time(s.date)), now) && s.id !== last.id))
      return
    }
    this.snapshots = [...this.snapshots, { id: newID(), date: isoDate(now), marketValue: current.marketValue, costBasis: current.costBasis, units: current.units, realizedProfit: current.realized }]
  }

  // MARK: Sync

  /** Merges records from the sync server. Records are matched by id, so untouched ones stay as they are. */
  applySync(change: SyncChange, replacingBlankStart: boolean) {
    if (changeIsEmpty(change)) return
    if (replacingBlankStart && change.collections.length && !this.lots.length && !this.sales.length && !this.shows.length && this.collections.length === 1) {
      this.collections = []
    }
    const removed = (kind: SyncKind) => change.deleted[kind] ?? new Set<string>()
    this.collections = merged(this.collections, change.collections, removed('collection'))
    this.lots = merged(this.lots, change.lots, removed('lot'))
    this.sales = merged(this.sales, change.sales, removed('sale'))
    this.snapshots = merged(this.snapshots, change.snapshots, removed('snapshot')).sort((a, b) => time(a.date) - time(b.date))
    this.shows = merged(this.shows, change.shows, removed('show'), true)
    this.events = merged(this.events, change.events, removed('event'))
    for (const lot of change.lots) if (!lot.condition) this.lastPlayedConditions.delete(lot.id)
    if (!this.collections.length) this.collections = [{ id: newID(), name: 'Main', createdAt: isoDate(), sortIndex: 0 }]
    this.applyingSync = true
    this.save()
    this.applyingSync = false
  }

  // MARK: Internals

  private saleFrom(lot: Lot, quantity: number, unitPrice: number, date: string, notes: string, showID?: string): SaleRecord {
    return clean({
      id: newID(),
      lotID: lot.id,
      collectionID: lot.collectionID,
      collectionName: this.collectionName(lot.collectionID),
      cardID: lot.cardID,
      name: lot.name,
      setName: lot.setName,
      number: lot.number,
      printedTotal: lot.printedTotal,
      imageSmall: lot.imageSmall,
      variant: lot.variant,
      quantity,
      unitCost: lot.averageCost,
      unitPrice,
      marketPrice: Library.keptSlabMarket(lot),
      soldAt: date,
      notes,
      showID,
      condition: lot.condition,
      grade: lot.grade
    })
  }

  private takeFromLot(index: number, quantity: number) {
    const lot = this.lots[index]
    if (quantity >= lot.quantity) this.lots = this.lots.filter((_, i) => i !== index)
    else this.replaceLot(index, { ...lot, quantity: lot.quantity - quantity })
  }

  private replaceLot(index: number, lot: Lot) {
    this.lots = this.lots.map((item, i) => (i === index ? lot : item))
  }

  private logShow(kind: string, title: string, detail: string, collectionName: string, amount: number, date: string) {
    const showID = this.activeShow?.id
    if (!showID) return
    this.events = [...this.events, { id: newID(), showID, kind, date, title, detail, collectionName, amount }]
  }

  private resolvedCollectionID(id?: string): string {
    if (id && this.collections.some((c) => c.id === id)) return id
    return [...this.collections].sort((a, b) => a.sortIndex - b.sortIndex)[0]?.id ?? newID()
  }

  private stripSaleQuotes() {
    let changed = this.pricePoints.length > 0
    this.pricePoints = []
    this.sales = this.sales.map((sale) => {
      if (sale.marketPrice !== undefined && resolveGrade(sale.grade) === 'Raw') {
        changed = true
        const { marketPrice: _drop, ...rest } = sale
        return rest
      }
      return sale
    })
    if (changed) this.save()
  }

  private restorePlayedConditions() {
    this.lots = this.lots.map((lot) => {
      const kept = this.lastPlayedConditions.get(lot.id)
      if (lot.condition || this.clearedConditions.has(lot.id) || !kept) return lot
      return { ...lot, condition: kept }
    })
  }

  private rememberPlayedConditions() {
    for (const lot of this.lots) {
      if (lot.condition && resolveCondition(lot.condition) !== NEAR_MINT) this.lastPlayedConditions.set(lot.id, lot.condition)
      else if (this.clearedConditions.has(lot.id)) this.lastPlayedConditions.delete(lot.id)
    }
  }

  document(): LibraryDocument {
    return { version: 1, collections: this.collections, lots: this.lots, sales: this.sales, snapshots: this.snapshots, pricePoints: this.pricePoints, shows: this.shows, events: this.events }
  }

  save() {
    this.restorePlayedConditions()
    const text = JSON.stringify(this.document(), null, 2)
    this.rememberPlayedConditions()
    const fromSync = this.applyingSync
    this.writing = this.writing
      .then(() => bridge.writeData(LIBRARY_FILE, text))
      .then(() => {
        if (this.saveError) {
          this.saveError = undefined
          this.changed()
        }
      })
      .catch((error) => {
        this.saveError = `Could not save the library. ${error?.message ?? error}`
        this.changed()
      })
    this.changed()
    if (!fromSync) this.onSaved?.()
  }

  // MARK: Prices kept with a lot

  /** Near Mint keeps the TCGplayer market. Any other condition keeps that condition's own price. */
  static keptRawMarket(quote: TCGPrice | undefined, condition: CardCondition, conditionMarket?: number): number | undefined {
    if (condition !== NEAR_MINT) return conditionMarket !== undefined && conditionMarket > 0 ? conditionMarket : undefined
    const market = quote?.market ?? quote?.mid ?? quote?.low ?? quote?.high
    return market !== undefined && market > 0 ? market : undefined
  }

  static keptSlabMarket(lot: Lot): number | undefined {
    if (resolveGrade(lot.grade) === 'Raw') return undefined
    const market = lot.priceOverride ?? lot.marketPrice
    return market !== undefined && market > 0 ? market : undefined
  }
}

/** Drops undefined and null fields so the JSON matches Swift's encodeIfPresent output. */
export function clean<T extends object>(value: T): T {
  const out: any = {}
  for (const [key, item] of Object.entries(value)) if (item !== undefined && item !== null) out[key] = item
  return out
}

function merged<T extends { id: string }>(current: T[], incoming: T[], removing: Set<string>, newFirst = false): T[] {
  if (!incoming.length && !removing.size) return current
  const result = removing.size ? current.filter((item) => !removing.has(item.id)) : [...current]
  const position = new Map(result.map((item, index) => [item.id, index]))
  const added: T[] = []
  const addedIndex = new Map<string, number>()
  for (const item of incoming) {
    if (removing.has(item.id)) continue
    const at = position.get(item.id)
    if (at !== undefined) result[at] = item
    else if (addedIndex.has(item.id)) added[addedIndex.get(item.id)!] = item
    else {
      addedIndex.set(item.id, added.length)
      added.push(item)
    }
  }
  return newFirst ? [...added.reverse(), ...result] : [...result, ...added]
}

export function conditionLabel(lot: { condition?: string; grade?: string }): string | undefined {
  if (resolveGrade(lot.grade) !== 'Raw') return lot.grade
  const condition = resolveCondition(lot.condition)
  return condition === NEAR_MINT ? undefined : conditionShort(condition)
}

export const library = new Library()
