import { bridge } from './bridge'
import { buildCSV, EbayOptions, ListingItem, loadEbayOptions, saveEbayOptions } from './ebaycsv'
import { audListPrice, lotSKU } from './labelstore'
import { library } from './library'
import { PortfolioMath } from './math'
import { bestPrice, CardCondition, isJapanese, Lot, priceMap, RemoteCard, resolveCondition, resolveGrade, TCGPrice, VariantName } from './models'
import { cardIndex } from './recognizer'
import { session } from './session'
import { sync } from './sync'
import { newID, Observable, sleep } from './util'

// The eBay list: cards waiting to be listed, with their price, condition and photos.
// Export uploads the photos (to the user's own Cloudflare server, see sync-server/) and writes the File Exchange CSV.

export interface ListingDraft {
  id: string
  lotID?: string
  cardID: string
  name: string
  set: string
  number: string
  rarity: string
  year: string
  japanese: boolean
  variant?: string
  price?: number // AUD
  quantity: number
  condition: string
  photoPaths: string[] // files on this PC
  photoURLs: string[] // already hosted (lot photos)
  image?: string
  sku?: string
  scanKey?: string // the scanned page this card came from
  exportedAt?: string // already in a saved CSV, so it isn't exported again
}

const KEY = 'Emeralda.ebayDrafts'
const PHOTO_KEY = 'Emeralda.lotPhotos'
const HOSTED_KEY = 'Emeralda.hostedPhotos'

/** Photo files already uploaded, and their links, so a photo is only uploaded once. */
const hosted = {
  all(): Record<string, string> {
    try { return JSON.parse(localStorage.getItem(HOSTED_KEY) ?? '{}') } catch { return {} }
  },
  /** Links that were replaced because the photo was cropped or scanned again. */
  old(): string[] {
    try { return JSON.parse(localStorage.getItem(HOSTED_KEY + '.old') ?? '[]') } catch { return [] }
  },
  set(path: string, url: string) {
    const all = hosted.all()
    if (all[path] === url) return
    if (all[path]) try { localStorage.setItem(HOSTED_KEY + '.old', JSON.stringify([...hosted.old(), all[path]])) } catch {}
    all[path] = url
    try { localStorage.setItem(HOSTED_KEY, JSON.stringify(all)) } catch {}
  }
}

/** Photo files on this PC for inventory lots (front, back…). Only the uploaded URLs travel with the lot. */
export const lotPhotos = {
  all(): Record<string, string[]> {
    try { return JSON.parse(localStorage.getItem(PHOTO_KEY) ?? '{}') } catch { return {} }
  },
  get(lotID: string): string[] { return lotPhotos.all()[lotID] ?? [] },
  set(lotID: string, paths: string[]) {
    const all = lotPhotos.all()
    if (paths.length) all[lotID] = paths
    else delete all[lotID]
    try { localStorage.setItem(PHOTO_KEY, JSON.stringify(all)) } catch {}
  }
}

/** Japanese or not, from the card index (or the set code when the index isn't there). */
export function isJapaneseProduct(cardID: string, set: string): boolean {
  const known = cardIndex.cards.get(cardID)
  if (known) return known.jp
  return /japan/i.test(set) || /^(SV\d+[a-z]|SV-P|S\d+[a-z]?|S-P|M\d+[a-z]?|M-P|SM\d+[a-z+]?|SM-P):/i.test(set)
}

/** Which scanned page an inventory lot came from, so photos saved later still reach it. */
const lotScans = new Map<string, string>()
export function linkScan(lotID: string, scanKey: string | undefined, paths: string[] | undefined) {
  if (scanKey) lotScans.set(lotID, scanKey)
  if (paths?.length) lotPhotos.set(lotID, paths)
  // Put on the eBay list from Photo ID first: that listing is this lot's, not a second one.
  const draft = scanKey ? listings.drafts.find((d) => d.scanKey === scanKey && !d.lotID) : undefined
  if (draft) {
    listings.update(draft.id, { lotID, sku: lotSKU({ id: lotID }) })
    if (draft.exportedAt) library.setListed([lotID], true)
  }
}

/** Whether a scanned card has been saved to inventory and is still there, or was sold from it. */
export function scanSaved(scanKey: string): boolean {
  return [...lotScans].some(([lot, key]) => key === scanKey && (library.lots.some((l) => l.id === lot) || library.sales.some((s) => s.lotID === lot)))
}

/** A scanned card's photos were saved, replaced or joined by its back: pass them on to everywhere that card has gone. */
export function sharePhotos(scanKey: string, paths: string[]) {
  if (!paths.length) return
  for (const line of session.bundleLines) if (line.scanKey === scanKey) session.updateBundleLine(line.id, (l) => ({ ...l, photoPaths: paths }))
  const lots = new Set([...lotScans].filter(([, key]) => key === scanKey).map(([lot]) => lot))
  for (const lot of lots) lotPhotos.set(lot, paths)
  for (const d of listings.drafts) if (d.scanKey === scanKey || (d.lotID && lots.has(d.lotID))) listings.update(d.id, { photoPaths: paths })
}

/** Photos are deleted from the server after 90 days; their links carry the day they were uploaded. */
export function stillHosted(url: string, today = Math.floor(Date.now() / 86400_000)): boolean {
  const day = /\/p\/(\d+)-[0-9a-f]{32}\.jpg$/.exec(url)?.[1]
  return day === undefined || today - parseInt(day, 10) < 85
}

/** Seconds to wait before each retry when the photo host refuses. */
export const UPLOAD_WAITS = [30, 90]

class ListingStore extends Observable {
  drafts: ListingDraft[] = this.read()
  options: EbayOptions = loadEbayOptions()
  exporting = false
  progress = ''

  private read(): ListingDraft[] {
    try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') } catch { return [] }
  }

  private save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.drafts)) } catch {}
    this.changed()
  }

  setOptions(change: Partial<EbayOptions>) {
    this.options = { ...this.options, ...change }
    saveEbayOptions(this.options)
    this.changed()
  }


  addLot(lot: Lot, quote?: TCGPrice) {
    const existing = this.drafts.find((d) => d.lotID === lot.id)
    if (existing?.exportedAt) this.drafts = this.drafts.filter((d) => d !== existing) // listing it again
    else if (existing) {
      const paths = lotPhotos.get(lot.id)
      if (!existing.photoPaths.length && paths.length) this.update(existing.id, { photoPaths: paths })
      return existing
    }
    const market = PortfolioMath.unitMarket(lot, quote)
    const draft: ListingDraft = {
      id: newID(), lotID: lot.id, cardID: lot.cardID, name: lot.name, set: lot.setName,
      number: lot.printedTotal && !lot.number.includes('/') ? `${lot.number}/${lot.printedTotal}` : lot.number,
      rarity: lot.rarity, year: '', japanese: isJapaneseProduct(lot.cardID, lot.setName), variant: lot.variant,
      price: audListPrice(lot.listPrice, market), quantity: lot.quantity,
      condition: lot.condition ? resolveCondition(lot.condition) : this.options.defaultCondition,
      photoPaths: lotPhotos.get(lot.id), photoURLs: lot.photos ?? [], image: lot.imageSmall, sku: lotSKU(lot)
    }
    this.drafts = [...this.drafts, draft]
    this.save()
    return draft
  }

  addCard(card: RemoteCard, options: { variant?: string; condition?: string; photoPaths?: string[]; quantity?: number; scanKey?: string } = {}) {
    const prices = priceMap(card)
    const variant = options.variant && prices[options.variant] ? options.variant : VariantName.defaultFor(card)
    const market = bestPrice(prices[variant])
    const draft: ListingDraft = {
      id: newID(), cardID: card.id, name: card.name, set: card.set.name,
      number: card.set.printedTotal && card.number && !card.number.includes('/') ? `${card.number}/${card.set.printedTotal}` : card.number ?? '',
      rarity: card.rarity ?? '', year: (card.set.releaseDate ?? '').slice(0, 4), japanese: isJapanese(card), variant,
      price: audListPrice(undefined, market), quantity: options.quantity ?? 1,
      condition: options.condition ?? this.options.defaultCondition, photoPaths: options.photoPaths ?? [], scanKey: options.scanKey, photoURLs: [], image: card.images?.small
    }
    this.drafts = [...this.drafts, draft]
    this.save()
    return draft
  }

  /** Cards from this list still to be exported. */
  get waiting() { return this.drafts.filter((d) => !d.exportedAt) }
  get exported() { return this.drafts.filter((d) => d.exportedAt) }

  /** Puts inventory cards on the list and says what happened. Slabs are left out: the CSV only describes ungraded cards. */
  listLots(lots: Lot[], price: (lot: Lot) => TCGPrice | undefined): string {
    const had = new Set(this.waiting.map((d) => d.lotID))
    const slabs = lots.filter((l) => resolveGrade(l.grade) !== 'Raw')
    const raw = lots.filter((l) => resolveGrade(l.grade) === 'Raw')
    const fresh = raw.filter((l) => !had.has(l.id))
    for (const lot of raw) this.addLot(lot, price(lot))
    const relisted = fresh.filter((l) => l.listedAt).length
    const count = (n: number) => `${n} ${n === 1 ? 'card' : 'cards'}`
    const parts = [fresh.length ? `Added ${count(fresh.length)} to the eBay list.` : raw.length ? 'Already on the eBay list.' : '']
    if (fresh.length && raw.length > fresh.length) parts.push(`${raw.length - fresh.length} already on it.`)
    if (relisted) parts.push(`${relisted} already marked listed, so check for double listings.`)
    if (slabs.length) parts.push(`${count(slabs.length)} left out: graded slabs need listing on eBay by hand.`)
    return parts.filter(Boolean).join(' ')
  }

  /** Changes the condition of inventory cards, and of their listings still waiting to be exported. Returns how many changed. */
  changeCondition(ids: string[], condition: CardCondition): number {
    const before = new Map(library.lots.map((l) => [l.id, audListPrice(l.listPrice, PortfolioMath.unitMarket(l, session.price(l)))]))
    const changed = library.setConditions(ids, condition)
    for (const d of this.waiting) if (d.lotID && changed.includes(d.lotID)) {
      this.update(d.id, { condition })
      const automatic = d.price === before.get(d.lotID) // a price typed for the listing stays
      if (automatic) this.repriceDraft(d.id, d.lotID)
    }
    return changed.length
  }

  private async repriceDraft(id: string, lotID: string) {
    const cardID = library.lots.find((l) => l.id === lotID)?.cardID
    if (!cardID) return
    await session.ensureCard(cardID)
    const lot = library.lots.find((l) => l.id === lotID)
    const price = lot && audListPrice(lot.listPrice, PortfolioMath.unitMarket(lot, session.price(lot)))
    if (price !== undefined) this.update(id, { price })
  }

  /** Marks inventory cards listed or not, keeping this list in step. */
  markListed(ids: string[], listed: boolean): number {
    const lots = new Set(ids)
    const now = new Date().toISOString()
    this.drafts = listed
      ? this.drafts.map((d) => (d.lotID && lots.has(d.lotID) && !d.exportedAt ? { ...d, exportedAt: now } : d))
      : this.drafts.filter((d) => !(d.lotID && lots.has(d.lotID) && d.exportedAt))
    this.save()
    return library.setListed(ids, listed)
  }

  /** An exported card eBay didn't take: back to waiting for the next CSV. */
  exportAgain(id: string) {
    const draft = this.drafts.find((d) => d.id === id)
    if (!draft) return
    this.update(id, { exportedAt: undefined })
    if (draft.lotID) library.setListed([draft.lotID], false)
  }

  /** Exported before their photos made it online, so eBay will have turned them down. */
  get withoutPhotos() {
    const known = hosted.all()
    return this.exported.filter((d) => d.photoPaths.length && !d.photoURLs.length && !d.photoPaths.some((p) => known[p]))
  }

  putBack(ids: string[]) {
    const back = new Set(ids)
    const lots = this.drafts.flatMap((d) => (back.has(d.id) && d.lotID ? [d.lotID] : []))
    this.drafts = this.drafts.map((d) => (back.has(d.id) ? { ...d, exportedAt: undefined } : d))
    this.save()
    library.setListed(lots, false)
  }

  clearExported() {
    this.drafts = this.waiting
    this.save()
  }

  /** Puts right cards already on the list: their language, and photos that were saved after they were listed. */
  async refresh() {
    await cardIndex.load().catch(() => undefined)
    let changed = false
    this.drafts = this.drafts.map((d) => {
      const japanese = d.japanese || isJapaneseProduct(d.cardID, d.set)
      const saved = d.lotID && !d.photoPaths.length && !d.photoURLs.length ? lotPhotos.get(d.lotID) : []
      if (japanese === d.japanese && !saved.length) return d
      changed = true
      return { ...d, japanese, photoPaths: saved.length ? saved : d.photoPaths }
    })
    if (changed) this.save()
  }

  /** A scanned card was corrected in Photo ID (a different card, or its edition) while on the list. */
  changeScan(scanKey: string, was: string, card: RemoteCard, variant: string) {
    const prices = priceMap(card)
    for (const d of this.drafts) if (d.scanKey === scanKey && d.cardID === was && !d.lotID) this.update(d.id, {
      cardID: card.id, name: card.name, set: card.set.name,
      number: card.set.printedTotal && card.number && !card.number.includes('/') ? `${card.number}/${card.set.printedTotal}` : card.number ?? '',
      rarity: card.rarity ?? '', year: (card.set.releaseDate ?? '').slice(0, 4), japanese: isJapanese(card), variant,
      price: audListPrice(undefined, bestPrice(prices[variant])), image: card.images?.small
    })
  }

  /** The lot turned out to be a different card: correct its listing too. Photos, condition and SKU stay. */
  changeCard(lot: Lot, quote: TCGPrice | undefined) {
    for (const d of this.drafts) if (d.lotID === lot.id) this.update(d.id, {
      cardID: lot.cardID, name: lot.name, set: lot.setName,
      number: lot.printedTotal && !lot.number.includes('/') ? `${lot.number}/${lot.printedTotal}` : lot.number,
      rarity: lot.rarity, year: '', japanese: isJapaneseProduct(lot.cardID, lot.setName), variant: lot.variant,
      price: audListPrice(lot.listPrice, PortfolioMath.unitMarket(lot, quote)), image: lot.imageSmall
    })
  }

  update(id: string, change: Partial<ListingDraft>) {
    this.drafts = this.drafts.map((d) => (d.id === id ? { ...d, ...change } : d))
    this.save()
  }

  remove(id: string) {
    this.drafts = this.drafts.filter((d) => d.id !== id)
    this.save()
  }

  clear() {
    this.drafts = []
    this.save()
  }

  /** Uploads photos that aren't hosted yet, then saves the CSV. Returns a summary, or undefined if cancelled. */
  async export(): Promise<string | undefined> {
    if (!this.waiting.length) return undefined
    this.exporting = true
    this.changed()
    const problems: string[] = []
    try {
      await this.refresh()
      const inventory = new Set(library.lots.map((l) => l.id))
      const drafts = this.waiting.filter((d) => {
        if (!d.lotID || inventory.has(d.lotID)) return true
        problems.push(`${d.name}: no longer in inventory, left out`)
        return false
      })
      const included: ListingDraft[] = []
      const items: ListingItem[] = []
      const known = hosted.all()
      const urls = new Map<string, string>()
      // Every photo eBay needs has to be on the web: upload the ones that aren't yet.
      const wanted = [...new Set(drafts.flatMap((d) => d.photoPaths))]
      const paths: string[] = []
      for (const p of wanted) {
        if (await bridge.fileExists(p)) paths.push(p)
        else if (known[p] && stillHosted(known[p])) urls.set(p, known[p])
        else problems.push(`${p.split(/[\\/]/).pop()}: the photo file is gone`)
      }
      if (paths.length && !this.options.uploadPhotos) problems.push(`${paths.length} ${paths.length === 1 ? 'photo wasn’t' : 'photos weren’t'} uploaded (photo upload is off), so eBay can’t use them`)
      const queue = this.options.uploadPhotos ? [...paths] : []
      const count = queue.length
      const host = sync.photoHost
      if (count && !host) return 'Photos are hosted on your Cloudflare server. Turn on sync in Settings (server address and sync key), then export again.'
      // One at a time, and no hammering: when the photo host stops accepting, wait, try twice more, then stop.
      let uploaded = 0
      let stopped = ''
      while (queue.length && !stopped) {
        const path = queue[0]
        for (let attempt = 0; ; attempt++) {
          this.progress = `Uploading photo ${count - queue.length + 1} of ${count}…`
          this.changed()
          try {
            const url = await bridge.uploadPhoto(path, host!)
            if (!/^https:\/\//.test(url)) throw new Error('the upload didn’t return a link')
            urls.set(path, url)
            hosted.set(path, url)
            uploaded++
            break
          } catch (error: any) {
            const why = String(error?.message ?? error).replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '')
            if (/couldn['’]t open/i.test(why)) { problems.push(`${path.split(/[\\/]/).pop()}: ${why}`); break } // this picture, not the host
            if (attempt >= UPLOAD_WAITS.length || why.startsWith('stop: ')) { stopped = why.replace(/^stop: /, ''); break }
            for (let left = UPLOAD_WAITS[attempt]; left > 0; left--) {
              this.progress = `The photo server isn’t answering, trying again in ${left}s…`
              this.changed()
              await sleep(1000)
            }
          }
        }
        if (!stopped) queue.shift()
      }
      const unsent = new Set(this.options.uploadPhotos ? paths.filter((p) => !urls.has(p)) : [])
      let held = 0
      const replaced = new Set(hosted.old())
      for (const d of drafts) {
        const photos = [...new Set([...d.photoPaths.map((p) => urls.get(p)).filter((u): u is string => !!u), ...d.photoURLs.filter((u) => !replaced.has(u) && stillHosted(u))])].slice(0, 24)
        // Never send a card without its photos: it waits here for the next export.
        if (d.photoPaths.some((p) => unsent.has(p))) { held++; continue }
        if (!photos.length && this.options.uploadPhotos) { problems.push(`${d.name}: no photos, left out (eBay needs at least one)`); continue }
        if (d.price === undefined) { problems.push(`${d.name}: no price, left out`); continue }
        included.push(d)
        items.push({ name: d.name, set: d.set, number: d.number, rarity: d.rarity, year: d.year, japanese: d.japanese, variant: d.variant, price: d.price, quantity: d.quantity, condition: d.condition, photos, sku: d.lotID ? lotSKU({ id: d.lotID }) : undefined })
        // Keep hosted photo URLs with the lot so every device (and the next export) has them.
        if (d.lotID && photos.length) {
          library.setPhotos(d.lotID, photos)
        }
      }
      this.progress = ''
      if (held) problems.unshift(`${held} ${held === 1 ? 'card is' : 'cards are'} still waiting because their photos aren’t uploaded.${stopped ? ` Uploading stopped after ${uploaded}: ${stopped}.` : ''} Export again later: it carries on from there.`)
      if (!items.length) return problems.join('\n') || 'Nothing to export.'
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
      const saved = await bridge.saveText(`eBay listings ${stamp}.csv`, buildCSV(items, this.options))
      if (!saved) return undefined
      this.setOptions({ skuStart: this.options.skuStart + items.filter((i) => !i.sku).length })
      const sent = new Set(included.map((d) => d.id))
      const now = new Date().toISOString()
      this.drafts = this.drafts.map((d) => (sent.has(d.id) ? { ...d, exportedAt: now } : d))
      this.save()
      library.setListed(included.flatMap((d) => (d.lotID ? [d.lotID] : [])), true)
      return `Saved ${items.length} ${items.length === 1 ? 'listing' : 'listings'}. Upload the file in eBay Seller Hub → Reports → Uploads. They’re now marked Listed.` + (problems.length ? `\n${problems.join('\n')}` : '')
    } finally {
      this.exporting = false
      this.progress = ''
      this.changed()
    }
  }
}

export const listings = new ListingStore()
