import { bridge } from './bridge'
import { defaultLabelSettings, importDesigns, LabelDesign, LabelFields, LabelPrinter, LabelSettings, normaliseDesign, openSerialPrinter, renderLabel } from './labels'
import { ListPrice, PortfolioMath } from './math'
import { bestPrice, isJapanese, Lot, priceMap, RemoteCard, TCGPrice, VariantName } from './models'
import { settings } from './settings'
import { Observable } from './util'

// Label maker state: designs (kept on this PC), the printer connection and price-label printing.

const KEY = 'Emeralda.labels'

function audRate() {
  return settings.rates.AUD ?? 1.5
}

/** List price in AUD, the way Emeralda prices cards for sale: your list price, else market + markup, rounded like price tags. */
export function audListPrice(listPriceUSD: number | undefined, marketUSD: number | undefined): number | undefined {
  if (listPriceUSD !== undefined && listPriceUSD !== null && listPriceUSD >= 0) return ListPrice.roundList(listPriceUSD * audRate())
  if (marketUSD === undefined) return undefined
  return ListPrice.suggestion(marketUSD * audRate(), settings.listMarkup)
}

const money = (aud?: number) => (aud === undefined ? '' : `$${aud % 1 ? aud.toFixed(2) : aud.toFixed(0)}`)

/** Each card in the collection has its own 10-digit SKU, made from its record's ID, so it's the same on every
 *  device and never changes. Digits only, because Code 128 packs digits two to a bar pattern: the barcode stays
 *  short enough to print with wide, easy-to-scan bars on a 30 mm label. Scanning it into Inventory's search finds the card. */
export function lotSKU(lot: { id: string }): string {
  const hex = lot.id.replace(/-/g, '').slice(0, 12)
  return String(parseInt(hex, 16) % 10_000_000_000).padStart(10, '0')
}

/** TCGplayer names reprints "Torkoal - 172/167"; the number has its own place on the label. */
export function cleanName(name: string): string {
  return name.replace(/\s+-\s+[A-Za-z]*\d[\w]*(\/[\w]+)?(\s*\(.*\))?$/, (_m, _n, extra) => (extra ? ` ${extra.trim()}` : ''))
}

export function lotFields(lot: Lot, quote?: TCGPrice): LabelFields {
  const market = PortfolioMath.unitMarket(lot, quote)
  const price = audListPrice(lot.listPrice, market)
  const number = lot.printedTotal && !lot.number.includes('/') ? `${lot.number}/${lot.printedTotal}` : lot.number
  return {
    sku: lotSKU(lot),
    price: money(price), final: price === undefined ? '' : String(price), aud: market === undefined ? '' : (market * audRate()).toFixed(2),
    usd: market === undefined ? '' : market.toFixed(2), name: cleanName(lot.name), set: lot.setName, number, rarity: lot.rarity,
    printing: VariantName.display(lot.variant), lang: /japan/i.test(lot.setName) || lot.setID.startsWith('jp') ? 'Japanese' : 'English',
    id: lot.cardID, url: lot.tcgplayerURL ?? `https://www.tcgplayer.com/product/${lot.cardID}`
  }
}

export function cardFields(card: RemoteCard, variant?: string): LabelFields {
  const prices = priceMap(card)
  const key = variant && prices[variant] ? variant : VariantName.preferred(prices, card.rarity)
  const market = key ? bestPrice(prices[key]) : undefined
  const price = audListPrice(undefined, market)
  const number = card.set.printedTotal && card.number && !card.number.includes('/') ? `${card.number}/${card.set.printedTotal}` : card.number ?? ''
  return {
    sku: '',
    price: money(price), final: price === undefined ? '' : String(price), aud: market === undefined ? '' : (market * audRate()).toFixed(2),
    usd: market === undefined ? '' : market.toFixed(2), name: cleanName(card.name), set: card.set.name, number, rarity: card.rarity ?? '',
    printing: key ? VariantName.display(key) : '', lang: isJapanese(card) ? 'Japanese' : 'English', id: card.id,
    url: card.tcgplayer?.url ?? `https://www.tcgplayer.com/product/${card.id}`
  }
}

class LabelStore extends Observable {
  settings: LabelSettings = this.read()
  printer?: LabelPrinter
  connecting = false
  printing = false
  info = ''
  log: string[] = []
  queue: { fields: LabelFields; title: string }[] = []
  /** Labels waiting for the print window, opened from anywhere (Inventory, the bundle, Photo ID). */
  request: { items: { title: string; fields: LabelFields; copies?: number }[]; allowSku: boolean } | null = null

  ask(items: { title: string; fields: LabelFields; copies?: number }[], allowSku: boolean) {
    this.request = items.length ? { items, allowSku } : null
    this.changed()
  }

  private read(): LabelSettings {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null')
      if (!raw) return defaultLabelSettings()
      const base = defaultLabelSettings()
      return {
        ...base, ...raw,
        priceTemplate: normaliseDesign(raw.priceTemplate) ?? base.priceTemplate,
        skuTemplate: normaliseDesign(raw.skuTemplate) ?? base.skuTemplate,
        current: normaliseDesign(raw.current) ?? base.current,
        designs: Object.fromEntries(Object.entries(raw.designs ?? {}).flatMap(([k, v]) => { const d = normaliseDesign(v); return d ? [[k, d]] : [] }))
      }
    } catch {
      return defaultLabelSettings()
    }
  }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.settings)) } catch {}
    this.changed()
  }

  update(change: (s: LabelSettings) => void) {
    change(this.settings)
    this.save()
  }

  note(text: string) {
    this.log = [...this.log.slice(-60), `${new Date().toLocaleTimeString()}  ${text}`]
    this.changed()
  }

  /** Reads designs from the Card Identifier's data/settings.json (or one exported design). */
  async importFile(): Promise<string | undefined> {
    const text = await bridge.readTextFile()
    if (!text) return undefined
    const got = importDesigns(text)
    this.update((s) => {
      Object.assign(s.designs, got.designs)
      if (got.priceTemplate) s.priceTemplate = got.priceTemplate
      if (got.current) s.current = got.current
      if (got.feedAdjMm !== undefined) s.feedAdjMm = got.feedAdjMm
      if (got.realign !== undefined) s.realign = got.realign
    })
    const n = Object.keys(got.designs).length
    return `Imported ${n} ${n === 1 ? 'design' : 'designs'}${got.priceTemplate ? ' and the price label template' : ''}.`
  }

  get connected() { return !!this.printer }

  ports: { path: string; description: string }[] = []
  private watching = false

  /** COM ports, like the Card Identifier's list (the printer is usually “Standard Serial over Bluetooth link”). */
  async refreshPorts() {
    try { this.ports = await bridge.serialPorts() } catch { this.ports = [] }
    if (!this.settings.port || !this.ports.some((p) => p.path === this.settings.port)) {
      const pick = this.ports.find((p) => /bluetooth/i.test(p.description)) ?? this.ports[0]
      if (pick && !this.settings.port) this.update((s) => { s.port = pick.path })
    }
    this.changed()
  }

  async connect(portName?: string) {
    if (this.connecting) return
    this.connecting = true
    this.changed()
    try {
      await this.disconnect()
      const path = (portName ?? this.settings.port).trim()
      if (!path) throw new Error('Choose the printer’s COM port first. Pair the printer in Windows Bluetooth settings if it isn’t listed.')
      const transport = await openSerialPrinter(path)
      if (!this.watching) {
        this.watching = true
        bridge.onSerialClosed(() => { if (this.printer) { this.printer = undefined; this.info = ''; this.note('The printer disconnected.'); this.changed() } })
      }
      this.printer = new LabelPrinter(transport, (t) => this.note(t), (t) => { this.info = t; this.changed() })
      await this.printer.hello()
      this.note('Connected to the label printer.')
    } catch (error: any) {
      this.printer = undefined
      const message = error?.message ?? String(error)
      this.note(message)
      throw new Error(message)
    } finally {
      this.connecting = false
      this.changed()
    }
  }

  async disconnect() {
    const p = this.printer
    this.printer = undefined
    this.info = ''
    if (p) await p.close().catch(() => undefined)
    this.changed()
  }

  async print(design: LabelDesign, fieldsList: (LabelFields | null)[], copies = 1) {
    if (!this.printer) await this.connect(this.settings.port)
    const printer = this.printer!
    this.printing = true
    this.changed()
    try {
      let first = true
      for (const fields of fieldsList) {
        const rendered = await renderLabel(design, fields)
        for (let c = 0; c < copies; c++) {
          await printer.printLabel(rendered, design, { first, prefeed: this.settings.prefeed, realign: this.settings.realign, feedAdjMm: this.settings.feedAdjMm })
          first = false
        }
      }
    } finally {
      this.printing = false
      this.changed()
    }
  }

  /** Price labels, SKU labels, or both (each card's price label followed by its SKU label), one set per copy. */
  async printPriceLabels(items: { fields: LabelFields; copies?: number }[], kind: 'price' | 'sku' | 'both' = 'price') {
    if (!this.printer) await this.connect(this.settings.port)
    const printer = this.printer!
    const designs = kind === 'both' ? [this.settings.priceTemplate, this.settings.skuTemplate] : [kind === 'sku' ? this.settings.skuTemplate : this.settings.priceTemplate]
    this.printing = true
    this.changed()
    let count = 0
    try {
      for (const item of items) {
        const rendered = await Promise.all(designs.map((d) => renderLabel(d, item.fields)))
        for (let c = 0; c < Math.max(0, item.copies ?? 1); c++) {
          for (let k = 0; k < designs.length; k++) {
            await printer.printLabel(rendered[k], designs[k], { first: count === 0, prefeed: this.settings.prefeed, realign: this.settings.realign, feedAdjMm: this.settings.feedAdjMm })
            count++
          }
        }
      }
    } finally {
      this.printing = false
      this.changed()
    }
    this.note(`Printed ${count} ${count === 1 ? 'label' : 'labels'}.`)
    return count
  }

  async feed() { if (!this.printer) await this.connect(this.settings.port); await this.printer!.feed() }
  async calibrate(paper: string) { if (!this.printer) await this.connect(this.settings.port); await this.printer!.calibrate(paper) }
}

export const labels = new LabelStore()
