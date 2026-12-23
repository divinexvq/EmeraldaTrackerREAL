import { beforeEach, expect, test, vi } from 'vitest'
const store = new Map<string, string>()
;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }
const { priceHistory } = await import('../src/engine/history')
const { scans, scanPrice, scanVariant } = await import('../src/engine/photoid')
const { session } = await import('../src/engine/session')
const { listings } = await import('../src/engine/listings')
const { library } = await import('../src/engine/library')
const { productToCard } = await import('../src/engine/tcgplayer')
const s = scans as any
const product = (id: number, releaseDate: string, more = {}) => productToCard({ productId: id, productName: `Card ${id}`, setName: 'Jungle', setId: 1, rarityName: 'Holo Rare', productLineName: 'Pokemon', marketPrice: 50, foilOnly: true, customAttributes: { number: '1/64', releaseDate }, ...more } as any)
const series = (variant: string, market: number, condition = 'Near Mint') => ({ variant, condition, language: 'English', totalSold: 1, points: [{ date: 1, market: 1, sold: 1 }, { date: 2, market, sold: 1 }] })
const add = (id: string, card: any, variant?: string) => { s.photos = [...s.photos, { id: 'p' + id, name: '', status: { kind: 'done' }, cardIDs: [id], scan: { side: 'front' } }]; s.cards.set(id, { id, photoID: 'p' + id, read: { name: card.name, variant }, candidates: [card], chosenID: card.id, matching: false, actions: new Set(), photoPaths: [] }) }
const settled = (id: string) => vi.waitFor(() => expect(s.cards.get(id).pricing).toBeFalsy())
let rows: any[] = []
beforeEach(() => {
  s.cards.clear(); s.photos = []; session.bundleLines = []; listings.drafts = []
  rows = [series('1st Edition Holofoil', 400), series('1st Edition Holofoil', 200, 'Lightly Played'), series('Unlimited Holofoil', 90)]
  vi.spyOn(priceHistory, 'load').mockImplementation(async (id: string, range: any) => ({ cardID: id, range, fetchedAt: 0, series: rows }) as any)
})

test('one card: each edition has its own price, and what was already added follows', async () => {
  add('a', product(1, '1999-06-16'))
  expect(scanPrice(s.cards.get('a'))).toBe(50)
  session.addToBundle(product(1, '1999-06-16'), 'holofoil', undefined, { scanKey: 'pa:0' })
  listings.addCard(product(1, '1999-06-16'), { variant: 'holofoil', scanKey: 'pa:0' })
  scans.setEdition(['a'], '1st')
  expect(scanPrice(s.cards.get('a'))).toBeUndefined() // never the ordinary price while loading
  await settled('a')
  expect([scanVariant(s.cards.get('a')), scanPrice(s.cards.get('a'))]).toEqual(['1stEditionHolofoil', 400])
  expect(session.bundleLines[0].variant).toBe('1stEditionHolofoil')
  expect(listings.drafts[0].variant).toBe('1stEditionHolofoil')
  scans.setEdition(['a'], 'unlimited'); await settled('a')
  expect([scanVariant(s.cards.get('a')), scanPrice(s.cards.get('a'))]).toEqual(['unlimitedHolofoil', 90])
})

test('no 1st Edition sales: no price rather than a wrong one', async () => {
  rows = [series('Holofoil', 50)]
  add('a', product(1, '1999-06-16')); scans.setEdition(['a'], '1st'); await settled('a')
  expect([scanVariant(s.cards.get('a')), scanPrice(s.cards.get('a'))]).toEqual(['1stEditionHolofoil', undefined])
  scans.setEdition(['a'], 'unlimited'); await settled('a')
  expect([scanVariant(s.cards.get('a')), scanPrice(s.cards.get('a'))]).toEqual(['holofoil', 50])
})

test('all cards: modern ones are left alone, Claude’s reading counts', async () => {
  add('old', product(1, '1999-06-16')); add('new', product(2, '2025-11-14')); add('jp', product(3, '2013-01-01', { productLineName: 'Pokemon Japan' }))
  scans.setEdition(['old', 'new', 'jp'], '1st')
  await Promise.all(['old', 'new', 'jp'].map(settled))
  expect(['old', 'new', 'jp'].map((i) => scanVariant(s.cards.get(i)))).toEqual(['1stEditionHolofoil', 'holofoil', '1stEditionHolofoil'])
  add('c', product(4, '1999-06-16'), '1st edition holofoil')
  expect(scanVariant(s.cards.get('c'))).toBe('1stEditionHolofoil')
})

test('refreshing prices never gives a 1st Edition lot the ordinary price', () => {
  const lot = (id: string, variant: string) => ({ id, cardID: '1', variant, quantity: 1, averageCost: 0, collectionID: 'm', marketPrice: 400, notes: '', name: 'x' }) as any
  library.collections = [{ id: 'm', name: 'Main', createdAt: '', sortIndex: 0 }]
  library.lots = [lot('A', '1stEditionHolofoil'), lot('B', 'holofoil')]
  session.detailCache.set('1', product(1, '1999-06-16'))
  session.rememberInventoryQuotes()
  expect(library.lots.map((l) => l.marketPrice)).toEqual([400, 50])
})
