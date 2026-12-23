import { beforeEach, expect, test } from 'vitest'
const store = new Map<string, string>()
;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }
const { bridge } = await import('../src/engine/bridge')
const { library } = await import('../src/engine/library')
const { listings, linkScan, stillHosted, UPLOAD_WAITS } = await import('../src/engine/listings')
const sessionModule = await import('../src/engine/session')
const { sync } = await import('../src/engine/sync')
const b = bridge as any
const lot = (id: string, more = {}) => ({ id, collectionID: 'm', cardID: id, name: id, setName: 'Set', setID: 's', number: '1', rarity: '', imageSmall: '', imageLarge: '', variant: 'normal', quantity: 1, averageCost: 1, acquiredAt: '', notes: '', marketPrice: 5, ...more }) as any
const price = (l: any) => ({ market: l.marketPrice })
const status = () => Object.fromEntries(library.lots.map((l) => [l.id[0], !!l.listedAt]))
let csv = ''
const [A, B, C, S] = ['a', 'b', 'c', 's'].map((x) => `${x}0000000-0000-4000-8000-000000000000`)
beforeEach(() => {
  b.saveText = async (_: string, text: string) => { csv = text; return true }
  b.getSecret = async () => null
  library.collections = [{ id: 'm', name: 'Main', createdAt: '', sortIndex: 0 }]
  library.lots = [lot(A), lot(B), lot(C), lot(S, { grade: 'PSA 10', priceOverride: 9 })]
  listings.drafts = []
  listings.options = { ...listings.options, uploadPhotos: false }
})

test('export marks exactly the exported cards listed, and never exports them twice', async () => {
  expect(listings.listLots([library.lots[0], library.lots[3]], price)).toContain('1 card left out')
  await listings.export()
  expect(status()).toEqual({ a: true, b: false, c: false, s: false })
  listings.listLots([library.lots[1]], price)
  await listings.export()
  expect(csv.trim().split('\r\n').length).toBe(5) // 4 header rows and only the new card
  expect(status()).toEqual({ a: true, b: true, c: false, s: false })
  expect(await listings.export()).toBeUndefined()
})

test('a cancelled save, a missing price or a sold card does not become listed', async () => {
  b.saveText = async () => false
  listings.listLots([library.lots[0]], price)
  await listings.export()
  expect(status().a).toBe(false)
  b.saveText = async () => true
  listings.listLots([library.lots[1], library.lots[2]], price)
  listings.update(listings.drafts[1].id, { price: undefined })
  library.lots = library.lots.filter((l) => l.id !== C)
  expect(await listings.export()).toContain('no longer in inventory')
  expect(status()).toEqual({ a: true, b: false, s: false })
})

test('export again and marking by hand keep the list in step', async () => {
  listings.listLots([library.lots[0]], price); await listings.export()
  listings.exportAgain(listings.drafts[0].id)
  expect([status().a, listings.waiting.length]).toEqual([false, 1])
  listings.markListed([A], true)
  expect([status().a, listings.waiting.length]).toEqual([true, 0])
  listings.markListed([A], false)
  expect([status().a, listings.drafts.length]).toEqual([false, 0])
})

test('listed from Photo ID, then added to inventory: one listing, not two', async () => {
  const d = listings.addCard({ id: '1', name: 'x', set: { id: 's', name: 'S' }, tcgplayer: { prices: { normal: { market: 5 } } } } as any, { scanKey: 'p:0' })
  linkScan(B, 'p:0', [])
  listings.listLots([library.lots[1]], price)
  expect(listings.drafts.map((x) => [x.id, x.lotID])).toEqual([[d.id, B]])
})

test('the photo host gives out partway: only cards with all their photos go, the rest carry on next time', async () => {
  UPLOAD_WAITS.splice(0, 2, 0, 0)
  listings.options = { ...listings.options, uploadPhotos: true }
  b.fileExists = async () => true
  listings.listLots([library.lots[0]], price)
  listings.update(listings.drafts[0].id, { photoPaths: ['a1'] })
  expect(await listings.export()).toContain('Turn on sync')
  expect(status().a).toBe(false)
  await sync.configure('https://me.workers.dev', 'k')
  listings.drafts = []
  let accepts = 3
  const sent: string[] = []
  b.uploadPhoto = async (p: string) => { if (accepts-- <= 0) throw new Error("Error invoking remote method 'uploadPhoto': Error: server said: 429"); sent.push(p); return `https://x/${p}` }
  listings.listLots(library.lots.slice(0, 3), price)
  for (const d of listings.drafts) listings.update(d.id, { photoPaths: [d.name[0] + '1', d.name[0] + '2'] })
  const message = await listings.export()
  expect(message).toContain('Saved 1 listing.')
  expect(message).toContain('2 cards are still waiting')
  expect(message).toContain('after 3: server said: 429')
  expect(status()).toEqual({ a: true, b: false, c: false, s: false })
  accepts = 99
  await listings.export()
  expect(status()).toEqual({ a: true, b: true, c: true, s: false })
  expect(csv).toContain('https://x/b1|https://x/b2')
  expect(csv).not.toContain('https://x/a1')
})

test('cards that already went out without photos can be put back', () => {
  listings.listLots([library.lots[0], library.lots[1]], price)
  listings.update(listings.drafts[0].id, { photoPaths: ['never1', 'never2'] })
  listings.update(listings.drafts[1].id, { photoPaths: ['a1', 'never3'] }) // one photo made it: eBay may have taken it
  listings.markListed([A, B], true)
  expect(listings.withoutPhotos.map((d) => d.lotID)).toEqual([A])
  listings.putBack(listings.withoutPhotos.map((d) => d.id))
  expect(status()).toEqual({ a: false, b: true, c: false, s: false })
  expect(listings.waiting).toHaveLength(1)
})

test('one condition for several cards: slabs keep their grade, waiting listings follow, typed prices stay', () => {
  const { session } = sessionModule
  session.ensureCard = async () => { library.lots = library.lots.map((l) => (l.marketPrice === undefined ? { ...l, marketPrice: 2 } : l)) }
  listings.listLots([library.lots[0], library.lots[1]], price)
  listings.update(listings.drafts[1].id, { price: 99 })
  expect(listings.changeCondition([A, B, S], 'Lightly Played')).toBe(2)
  expect(library.lots.map((l) => l.condition)).toEqual(['Lightly Played', 'Lightly Played', undefined, undefined])
  expect(library.lots.find((l) => l.id === S)!.priceOverride).toBe(9)
  expect(listings.drafts.map((d) => d.condition)).toEqual(['Lightly Played', 'Lightly Played'])
  expect(listings.drafts[1].price).toBe(99)
  expect(listings.changeCondition([A], 'Lightly Played')).toBe(0)
  expect(listings.changeCondition([A, B], 'Near Mint')).toBe(2)
  expect(library.lots[0].condition).toBeUndefined()
})

test('links to photos the server has deleted are not reused', () => {
  const url = (day: number) => `https://me.workers.dev/p/${day}-${'a'.repeat(32)}.jpg`
  expect([stillHosted(url(100), 150), stillHosted(url(100), 190), stillHosted('https://files.catbox.moe/a.jpg')]).toEqual([true, false, true])
})
