import { bridge } from './bridge'
import { buildCSV, EbayOptions, ListingItem, loadEbayOptions, saveEbayOptions } from './ebaycsv'
import { audListPrice, lotSKU } from './labelstore'
import { library } from './library'
import { PortfolioMath } from './math'
import { bestPrice, isJapanese, Lot, priceMap, RemoteCard, resolveCondition, TCGPrice, VariantName } from './models'
import { newID, Observable } from './util'

// The eBay list: cards waiting to be listed, with their price, condition and photos.
// Export uploads the photos (catbox.moe, like the Card Identifier) and writes the File Exchange CSV.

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
}

const KEY = 'Emeralda.ebayDrafts'
const PHOTO_KEY = 'Emeralda.lotPhotos'
const USERHASH = 'catbox-userhash'
const HOSTED_KEY = 'Emeralda.hostedPhotos'

/** Photo files already uploaded, and their links, so a photo is only uploaded once. */
const hosted = {
  all(): Record<string, string> {
    try { return JSON.parse(localStorage.getItem(HOSTED_KEY) ?? '{}') } catch { return {} }
  },
  set(path: string, url: string) {
    const all = hosted.all()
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

  async userhash() { return (await bridge.getSecret(USERHASH)) ?? '' }
  async setUserhash(value: string) { await bridge.setSecret(USERHASH, value.trim() || null) }

  addLot(lot: Lot, quote?: TCGPrice) {
    const existing = this.drafts.find((d) => d.lotID === lot.id)
    if (existing) return existing
    const market = PortfolioMath.unitMarket(lot, quote)
    const draft: ListingDraft = {
      id: newID(), lotID: lot.id, cardID: lot.cardID, name: lot.name, set: lot.setName,
      number: lot.printedTotal && !lot.number.includes('/') ? `${lot.number}/${lot.printedTotal}` : lot.number,
      rarity: lot.rarity, year: '', japanese: /japan/i.test(lot.setName), variant: lot.variant,
      price: audListPrice(lot.listPrice, market), quantity: lot.quantity,
      condition: lot.condition ? resolveCondition(lot.condition) : this.options.defaultCondition,
      photoPaths: lotPhotos.get(lot.id), photoURLs: lot.photos ?? [], image: lot.imageSmall, sku: lotSKU(lot)
    }
    this.drafts = [...this.drafts, draft]
    this.save()
    return draft
  }

  addCard(card: RemoteCard, options: { variant?: string; condition?: string; photoPaths?: string[]; quantity?: number } = {}) {
    const prices = priceMap(card)
    const variant = options.variant && prices[options.variant] ? options.variant : VariantName.defaultFor(card)
    const market = bestPrice(prices[variant])
    const draft: ListingDraft = {
      id: newID(), cardID: card.id, name: card.name, set: card.set.name,
      number: card.set.printedTotal && card.number && !card.number.includes('/') ? `${card.number}/${card.set.printedTotal}` : card.number ?? '',
      rarity: card.rarity ?? '', year: (card.set.releaseDate ?? '').slice(0, 4), japanese: isJapanese(card), variant,
      price: audListPrice(undefined, market), quantity: options.quantity ?? 1,
      condition: options.condition ?? this.options.defaultCondition, photoPaths: options.photoPaths ?? [], photoURLs: [], image: card.images?.small
    }
    this.drafts = [...this.drafts, draft]
    this.save()
    return draft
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
    if (!this.drafts.length) return undefined
    this.exporting = true
    this.changed()
    const problems: string[] = []
    try {
      const hash = await this.userhash()
      const items: ListingItem[] = []
      const urls = new Map<string, string>(Object.entries(hosted.all()))
      // Every photo eBay needs has to be on the web: upload the ones that aren't yet.
      const wanted = [...new Set(this.drafts.flatMap((d) => d.photoPaths))].filter((p) => !urls.has(p))
      const paths: string[] = []
      for (const p of wanted) {
        if (await bridge.fileExists(p)) paths.push(p)
        else problems.push(`${p.split(/[\\/]/).pop()}: the photo file is gone`)
      }
      if (paths.length && !this.options.uploadPhotos) problems.push(`${paths.length} ${paths.length === 1 ? 'photo wasn’t' : 'photos weren’t'} uploaded (photo upload is off), so eBay can’t use them`)
      const queue = this.options.uploadPhotos ? [...paths] : []
      const count = queue.length
      let done = 0
      const worker = async () => {
        for (let path = queue.shift(); path; path = queue.shift()) {
          this.progress = `Uploading photos ${done + 1} of ${count}…`
          this.changed()
          try {
            const url = await bridge.uploadPhoto(path, hash)
            if (!/^https:\/\//.test(url)) throw new Error('the upload didn’t return a link')
            urls.set(path, url)
            hosted.set(path, url)
          } catch (error: any) { problems.push(`${path.split(/[\\/]/).pop()}: ${error?.message ?? error}`) }
          done++
        }
      }
      await Promise.all([worker(), worker(), worker()])
      for (const d of this.drafts) {
        const photos = [...new Set([...d.photoPaths.map((p) => urls.get(p)).filter((u): u is string => !!u), ...d.photoURLs])].slice(0, 24)
        if (d.price === undefined) { problems.push(`${d.name}: no price, left out`); continue }
        items.push({ name: d.name, set: d.set, number: d.number, rarity: d.rarity, year: d.year, japanese: d.japanese, variant: d.variant, price: d.price, quantity: d.quantity, condition: d.condition, photos, sku: d.lotID ? lotSKU({ id: d.lotID }) : undefined })
        // Keep hosted photo URLs with the lot so every device (and the next export) has them.
        if (d.lotID && photos.length) {
          library.setPhotos(d.lotID, photos)
        }
      }
      this.progress = ''
      if (!items.length) return problems.join('\n') || 'Nothing to export.'
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
      const saved = await bridge.saveText(`eBay listings ${stamp}.csv`, buildCSV(items, this.options))
      if (!saved) return undefined
      this.setOptions({ skuStart: this.options.skuStart + items.filter((i) => !i.sku).length })
      return `Saved ${items.length} ${items.length === 1 ? 'listing' : 'listings'}. Upload the file in eBay Seller Hub → Reports → Uploads.` + (problems.length ? `\n${problems.join('\n')}` : '')
    } finally {
      this.exporting = false
      this.progress = ''
      this.changed()
    }
  }
}

export const listings = new ListingStore()
