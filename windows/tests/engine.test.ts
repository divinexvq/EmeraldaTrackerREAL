import { beforeEach, describe, expect, it, vi } from 'vitest'

// A minimal browser-ish environment for the engine.
const store = new Map<string, string>()
;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }
;(globalThis as any).window = globalThis

const { bridge } = await import('../src/engine/bridge')
const { Library } = await import('../src/engine/library')
const { allocate, bundleCosts, ListPrice, PortfolioMath, percentOf, ShowMath } = await import('../src/engine/math')
const { parseSearch, productToCard, productIDIn } = await import('../src/engine/tcgplayer')
const { SetIndex } = await import('../src/engine/catalog')
const { canonical } = await import('../src/engine/sync')
const { isoDate, newID } = await import('../src/engine/util')
const { classify, ebaySale } = await import('../src/engine/feeds')
const { scoreMatch } = await import('../src/engine/photoid')
const { bestSeries, priceOn } = await import('../src/engine/history')

const card = (overrides: any = {}) => productToCard({ productId: 42, productName: 'Charizard', setName: 'Base Set', setId: 604, rarityName: 'Holo Rare', productLineName: 'Pokemon', marketPrice: 400, lowestPrice: 350, medianPrice: 410, foilOnly: true, customAttributes: { number: '4/102', releaseDate: '1999-01-09T00:00:00' }, ...overrides })

async function freshLibrary() {
  vi.spyOn(bridge, 'readData').mockResolvedValue(null)
  vi.spyOn(bridge, 'writeData').mockResolvedValue(undefined)
  const lib = new Library()
  await lib.load()
  return lib
}

describe('ids and dates match Swift', () => {
  it('writes upper-case UUIDs', () => expect(newID()).toMatch(/^[0-9A-F-]{36}$/))
  it('writes ISO dates without fractional seconds', () => expect(isoDate(new Date('2026-12-19T12:34:56.789Z'))).toBe('2026-12-19T12:34:56Z'))
})

describe('TCGplayer products', () => {
  it('splits the collector number and builds the price map', () => {
    const c = card()
    expect(c.number).toBe('4')
    expect(c.set.printedTotal).toBe(102)
    expect(c.tcgplayer?.prices?.holofoil?.market).toBe(400)
    expect(c.images?.small).toContain('42_200w.jpg')
  })
  it('reads product links', () => expect(productIDIn('https://www.tcgplayer.com/product/12345/pokemon')).toBe('12345'))
})

describe('search parsing', () => {
  it('reads rarity words and numbers', () => {
    const p = parseSearch('bulbasaur 151 166/165 art rare')
    expect(p.rarities).toEqual(['Art Rare'])
    expect(p.number).toEqual([166, 165])
    expect(p.nameTokens).toEqual(['bulbasaur', '151'])
  })
  it('matches set codes and names like the Mac', () => {
    const index = new SetIndex([
      { name: 'Base Set', abbreviation: 'BS', japanese: false },
      { name: 'SV: Scarlet & Violet 151', abbreviation: 'MEW', japanese: false },
      { name: 'SV2a: Pokemon Card 151', abbreviation: 'SV2a', japanese: true },
      { name: 'SWSH07: Evolving Skies', abbreviation: 'EVS', japanese: false }
    ])
    const pokemon = new Set(['charizard', 'bulbasaur', 'umbreon', 'mew'])
    expect(index.match(['charizard', 'base', 'set'], 'charizard base set', 'all', pokemon).sets.map((s) => s.name)).toEqual(['Base Set'])
    expect(index.match(['evs', 'umbreon'], 'evs umbreon', 'all', pokemon).sets.map((s) => s.name)).toEqual(['SWSH07: Evolving Skies'])
    expect(index.match(['bulbasaur', '151'], 'bulbasaur 151', 'japanese', pokemon).sets.map((s) => s.name)).toEqual(['SV2a: Pokemon Card 151'])
    expect(index.match(['mew'], 'mew', 'all', pokemon).sets).toEqual([])
    expect(index.match(['mew'], 'MEW', 'all', pokemon).sets.map((s) => s.name)).toEqual(['SV: Scarlet & Violet 151'])
  })
})

describe('library rules', () => {
  beforeEach(() => store.clear())

  it('adds, sells, undoes and keeps totals like the Mac', async () => {
    const lib = await freshLibrary()
    const collection = lib.collections[0].id
    expect(lib.addLot({ card: card(), variant: 'holofoil', quantity: 2, unitCost: 300, collectionID: collection, acquiredAt: isoDate(), notes: '' })).toContain('Added 2')
    const lot = lib.lots[0]
    expect(lot.marketPrice).toBe(400)
    expect(lot.condition).toBeUndefined()
    const totals = PortfolioMath.totals(lib.lots, lib.sales, (l) => ({ market: l.marketPrice }))
    expect(totals.marketValue).toBe(800)
    expect(totals.unrealized).toBe(200)
    lib.sell(lot.id, 1, 450, isoDate(), 'eBay')
    expect(lib.lots[0].quantity).toBe(1)
    expect(lib.sales[0].unitCost).toBe(300)
    lib.undoSale(lib.sales[0].id)
    expect(lib.sales.length).toBe(0)
    expect(lib.lots.reduce((s, l) => s + l.quantity, 0)).toBe(2)
  })

  it('keeps a played condition’s own price and wipes prices on condition change', async () => {
    const lib = await freshLibrary()
    lib.addLot({ card: card(), variant: 'holofoil', quantity: 1, unitCost: 100, collectionID: lib.collections[0].id, acquiredAt: isoDate(), notes: '', condition: 'Lightly Played', market: 250 })
    expect(lib.lots[0].marketPrice).toBe(250)
    expect(lib.lots[0].lowPrice).toBeUndefined()
    lib.setCondition(lib.lots[0].id, 'Near Mint')
    expect(lib.lots[0].marketPrice).toBeUndefined()
    expect(lib.lots[0].condition).toBeUndefined()
  })

  it('records a trade as sales out and lots in, logged on a live show', async () => {
    const lib = await freshLibrary()
    const collection = lib.collections[0].id
    lib.addLot({ card: card(), variant: 'holofoil', quantity: 1, unitCost: 300, collectionID: collection, acquiredAt: isoDate(), notes: '' })
    lib.startShow('Melbourne Card Show', '')
    const incoming = card({ productId: 77, productName: 'Umbreon VMAX', marketPrice: 500 })
    const message = lib.addTrade([{ card: incoming, variant: 'holofoil', quantity: 1, unitCost: percentOf(500, 80) }], [{ id: lib.lots[0].id, quantity: 1, unitPrice: 400 }], collection, isoDate(), 80)
    expect(message).toContain('Traded away 1 card')
    expect(lib.lots.map((l) => l.name)).toEqual(['Umbreon VMAX'])
    expect(lib.lots[0].averageCost).toBe(400)
    expect(lib.sales[0].notes).toBe('Trade')
    expect(lib.events[0].kind).toBe('trade')
    expect(ShowMath.combined(lib.sales).saleCount).toBe(0)
  })

  it('merges synced records by id and handles deletes', async () => {
    const lib = await freshLibrary()
    lib.addLot({ card: card(), variant: 'holofoil', quantity: 1, unitCost: 300, collectionID: lib.collections[0].id, acquiredAt: isoDate(), notes: '' })
    const lot = { ...lib.lots[0], id: newID(), name: 'From Mac', quantity: 3 }
    lib.applySync({ collections: [], lots: [lot, { ...lot, quantity: 4 }], sales: [], snapshots: [], shows: [], events: [], deleted: {} }, false)
    expect(lib.lots.length).toBe(2)
    expect(lib.lots.find((l) => l.id === lot.id)?.quantity).toBe(4)
    lib.applySync({ collections: [], lots: [], sales: [], snapshots: [], shows: [], events: [], deleted: { lot: new Set([lot.id]) } }, false)
    expect(lib.lots.length).toBe(1)
  })

  it('adopts synced collections instead of its own blank Main on first sync', async () => {
    const lib = await freshLibrary()
    const mac = { id: newID(), name: 'Main', createdAt: '2026-01-01T00:00:00Z', sortIndex: 0 }
    lib.applySync({ collections: [mac], lots: [], sales: [], snapshots: [], shows: [], events: [], deleted: {} }, true)
    expect(lib.collections).toEqual([mac])
  })

  it('corrects which card a lot is without touching the lot itself', async () => {
    const { lotSKU } = await import('../src/engine/labelstore')
    const lib = await freshLibrary()
    lib.addLot({ card: card(), variant: 'holofoil', quantity: 2, unitCost: 300, collectionID: lib.collections[0].id, acquiredAt: isoDate(), notes: 'x' })
    const id = lib.lots[0].id
    lib.setListPrice(id, 999)
    lib.setPhotos(id, ['https://a/b.jpg'])
    const before = lib.lots[0]
    expect(lib.changeCard(id, card({ productId: 77, productName: 'Umbreon VMAX', marketPrice: 500 }), 'holofoil')).toContain('Umbreon VMAX')
    const after = lib.lots[0]
    expect(lotSKU(after)).toBe(lotSKU(before))
    expect(after).toMatchObject({ id, cardID: '77', name: 'Umbreon VMAX', marketPrice: 500, quantity: 2, averageCost: 300, notes: 'x', photos: ['https://a/b.jpg'], acquiredAt: before.acquiredAt })
    expect(after.listPrice).toBeUndefined()
  })

  it('moves a bundle to another collection and deletes collections without losing cards', async () => {
    const lib = await freshLibrary()
    const main = lib.collections[0].id
    const ars = lib.createCollection('ARS')!
    const line = { card: card(), variant: 'holofoil', quantity: 1, unitCost: 10 }
    lib.addLot({ card: card(), variant: 'holofoil', quantity: 1, unitCost: 1, collectionID: ars, acquiredAt: isoDate(), notes: '' })
    lib.addBundle([line, line], ars, '2026-12-20T01:02:03Z')
    const mates = lib.bundleMates(lib.lots[1].id)
    expect(mates).toHaveLength(2)
    expect(lib.moveLots(mates.map((l) => l.id), main)).toBe('Moved 2 cards to Main')
    expect(lib.lots.map((l) => l.collectionID)).toEqual([ars, main, main])
    lib.deleteCollection(ars, main)
    expect(lib.collections).toHaveLength(1)
    expect(lib.lots).toHaveLength(3)
    lib.deleteCollection(main)
    expect(lib.lots).toHaveLength(3)
  })

  it('reads a library.json written by the Mac app', async () => {
    const lib = await freshLibrary()
    const mac = JSON.stringify({
      version: 1,
      collections: [{ id: 'A1B2C3D4-0000-4000-8000-000000000001', name: 'Main', createdAt: '2026-10-01T10:00:00Z', sortIndex: 0 }],
      lots: [{ id: 'A1B2C3D4-0000-4000-8000-000000000002', collectionID: 'A1B2C3D4-0000-4000-8000-000000000001', cardID: '42', name: 'Gastly', setName: 'Fossil', setID: '630', number: '50', printedTotal: 62, rarity: 'Common', imageSmall: '', imageLarge: '', variant: 'normal', quantity: 1, averageCost: 1, acquiredAt: '2026-10-01T10:00:00Z', notes: '', marketPrice: 2.5, condition: 'Lightly Played' }],
      sales: [], snapshots: [], pricePoints: []
    })
    expect(lib.importDocument(mac)).toContain('Imported 1 lot')
    expect(lib.lots[0].condition).toBe('Lightly Played')
    expect(lib.shows).toEqual([])
  })

  it('writes lots without empty fields, as Swift’s encodeIfPresent does', async () => {
    const lib = await freshLibrary()
    lib.addLot({ card: card({ marketPrice: undefined, lowestPrice: undefined, medianPrice: undefined }), variant: 'holofoil', quantity: 1, unitCost: 5, collectionID: lib.collections[0].id, acquiredAt: isoDate(), notes: '' })
    const json = JSON.parse(JSON.stringify(lib.lots[0]))
    expect(Object.values(json).includes(null)).toBe(false)
    expect('marketPrice' in json).toBe(false)
    for (const key of ['id', 'collectionID', 'cardID', 'name', 'setName', 'setID', 'number', 'rarity', 'imageSmall', 'imageLarge', 'variant', 'quantity', 'averageCost', 'acquiredAt', 'notes']) expect(key in json).toBe(true)
  })
})

describe('money rules', () => {
  it('rounds list prices like the Mac', () => {
    expect([0.3, 0.9, 1.7, 2.2, 3.9, 4.6, 12.4, 12.6, 52, 58].map(ListPrice.roundList)).toEqual([1, 1.5, 2.5, 3.5, 4.5, 5, 12, 13, 50, 60])
  })
  it('splits a bundle to the cent', () => {
    const result = allocate([{ id: 'a', quantity: 1, marketEach: 10 }, { id: 'b', quantity: 2, marketEach: 5 }, { id: 'c', quantity: 1, marketEach: 3.33 }], 20)!
    expect(result.reduce((s, r) => s + Math.round(r.lineCost * 100), 0)).toBe(2000)
    expect(result[0].lineCost).toBeCloseTo(8.57, 2)
  })
})

describe('sold listings and Photo ID matching', () => {
  it('classifies slabs from titles', () => {
    expect(classify('', 'Charizard Base Set PSA10 Gem Mint')).toEqual({ slab: 'PSA', label: 'PSA 10' })
    expect(classify('', 'Charizard 4/102 holo')).toEqual({ slab: 'Raw', label: 'Raw' })
  })
  it('reads an eBay result card', () => {
    const sale = ebaySale('123', 'Sold Dec 3, 2026\nCharizard 4/102 Base Set Holo PSA 9\n$1,250.00\nBuy It Now', '')!
    expect(sale.price).toBe(1250)
    expect(sale.slab).toBe('PSA')
    expect(sale.saleType).toBe('Fixed Price')
  })
  it('scores the right printing highest', () => {
    const read = { name: 'Charizard', number: '4/102', set_name: 'Base Set', confidence: 'high' }
    const right = card()
    const wrong = card({ productId: 9, setName: 'Base Set 2', customAttributes: { number: '5/130' } })
    expect(scoreMatch(right, read)).toBeGreaterThan(scoreMatch(wrong, read))
  })
})

describe('price history', () => {
  it('picks the lot’s condition and reads the price on a day', () => {
    const history = { cardID: '1', range: 'month' as const, fetchedAt: 0, series: [
      { variant: 'Holofoil', language: 'English', condition: 'Near Mint', totalSold: 10, points: [{ date: 1, market: 10, sold: 1 }, { date: 5, market: 12, sold: 1 }] },
      { variant: 'Holofoil', language: 'English', condition: 'Lightly Played', totalSold: 4, points: [{ date: 1, market: 8, sold: 1 }] }
    ] }
    expect(bestSeries(history, 'holofoil', 'Lightly Played')?.condition).toBe('Lightly Played')
    expect(priceOn(history.series[0], 4)).toBe(10)
    expect(priceOn(history.series[0], 6)).toBe(12)
  })
})

describe('sync encoding', () => {
  it('hashes records the same whatever the key order', () => {
    expect(canonical({ b: 1, a: { d: 2, c: [1, 2] }, e: undefined })).toBe('{"a":{"c":[1,2],"d":2},"b":1}')
  })
})

describe('what each card in a bundle cost', () => {
  const lines = [{ id: 'a', quantity: 1, marketEach: 10 }, { id: 'b', quantity: 2, marketEach: 5 }, { id: 'c', quantity: 1, marketEach: 20 }]
  const cost = (r: ReturnType<typeof bundleCosts>) => Object.fromEntries((r.shares ?? []).map((s) => [s.id, s.unitCost]))
  it('shares by market when nothing is typed', () => {
    expect(cost(bundleCosts(lines, 80))).toEqual({ a: 8, b: 4, c: 16 })
  })
  it('keeps a typed price and shares the rest of a bundle price', () => {
    const typed = lines.map((l) => (l.id === 'c' ? { ...l, paidEach: 5 } : l))
    expect(cost(bundleCosts(typed, 80, 25))).toEqual({ a: 10, b: 5, c: 5 })
    const percent = bundleCosts(typed, 80)
    expect(percent.paid).toBe(21)
    expect(cost(percent)).toEqual({ a: 8, b: 4, c: 5 })
  })
  it('refuses typed prices above the bundle price, and adds up when every card is typed', () => {
    expect(bundleCosts(lines.map((l) => (l.id === 'c' ? { ...l, paidEach: 30 } : l)), 80, 25)).toEqual({ paid: 25, problem: 'over' })
    expect(bundleCosts(lines.map((l) => ({ ...l, paidEach: 1 })), 80, 25).paid).toBe(4)
  })
  it('a typed price is enough for a card with no market', () => {
    expect(cost(bundleCosts([{ id: 'x', quantity: 1, paidEach: 0 }, lines[0]], 50))).toEqual({ x: 0, a: 5 })
    expect(bundleCosts([{ id: 'x', quantity: 1 }], 50).shares).toBeUndefined()
  })
})
