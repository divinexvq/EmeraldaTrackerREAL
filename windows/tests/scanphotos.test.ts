import { beforeEach, expect, test, vi } from 'vitest'
const store = new Map<string, string>()
;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }
const { bridge } = await import('../src/engine/bridge')
const { scans } = await import('../src/engine/photoid')
const { session } = await import('../src/engine/session')
const { listings, sharePhotos, linkScan, lotPhotos, isJapaneseProduct } = await import('../src/engine/listings')
const { listingTitle } = await import('../src/engine/ebaycsv')

const s = scans as any
const remote = (id: string, name: string) => ({ id, name, number: '097', rarity: 'Illustration Rare', set: { id: 'x', name: 'ME02: Phantasmal Flames', printedTotal: 94 }, images: {}, tcgplayer: { prices: { holofoil: { market: 5 } } } }) as any
const page = (id: string, side: string, more = {}) => ({ id, name: `Scan ${id}`, source: `src-${id}`, preview: '', width: 1, height: 1, tokens: 0, status: { kind: 'done' }, cardIDs: [], full: `data:image/jpeg;base64,${id}`, scan: { seq: 1, dir: 'D', borderMm: 0, dpi: 300, side, path: '' }, ...more })
const card = (id: string, photoID: string, name: string) => { const c = { id, photoID, read: { name, number: '097/094' }, candidates: [remote(id, name)], chosenID: id, matching: false, photoPaths: [] }; s.cards.set(id, c); return c }
const settle = async (id: string) => vi.waitFor(() => expect(s.photos.find((p: any) => p.id === id).status.kind).toBe('done'))

beforeEach(() => {
  s.cards.clear(); session.bundleLines = []; listings.drafts = []
  ;(bridge as any).saveImageTo = async (_: string, dir: string, stem: string) => `${dir}/${stem}.jpg`
  ;(bridge as any).savePhoto = async (_: string, stem: string) => `app/${stem}.jpg`
  ;(bridge as any).deleteOwnFiles = async () => undefined
})

test('added before its photo was saved: front and back still reach the bundle, inventory and eBay list', async () => {
  const c = card('c1', 'f', 'Dewgong')
  s.photos = [page('b', 'back'), page('f', 'front', { cardIDs: ['c1'] })]
  session.addToBundle(remote('c1', 'Dewgong'), undefined, undefined, { photoPaths: c.photoPaths, scanKey: scans.keyOf(c as any) })
  linkScan('lot1', scans.keyOf(c as any), [])
  listings.addCard(remote('c1', 'Dewgong'), { scanKey: scans.keyOf(c as any), photoPaths: [] })
  await s.saveCardPhotos('f')
  expect(session.bundleLines[0].photoPaths).toHaveLength(1)
  s.pairBacks(s.photos[0]); await settle('b')
  await vi.waitFor(() => expect(session.bundleLines[0].photoPaths).toHaveLength(2))
  expect(lotPhotos.get('lot1')).toHaveLength(2)
  expect(listings.drafts[0].photoPaths).toHaveLength(2)
  // Read again: a new card record, the same page. The back stays.
  s.cards.delete('c1'); card('c2', 'f', 'Dewgong'); s.patch('f', { cardIDs: ['c2'] })
  await s.saveCardPhotos('f')
  expect(s.cards.get('c2').photoPaths).toHaveLength(2)
  expect(s.cards.get('c2').backCrop).toBe('src-b')
})

test('two scanned copies stay separate even before their photos are saved', () => {
  s.photos = [page('f', 'front')]
  for (const k of ['a:0', 'b:0']) session.addToBundle(remote('c1', 'Dewgong'), undefined, undefined, { photoPaths: [], scanKey: k })
  expect(session.bundleLines).toHaveLength(2)
})

test('a locked drive: tries again, then uses the app folder', async () => {
  card('c1', 'f', 'Dewgong'); s.photos = [page('f', 'front', { cardIDs: ['c1'] })]
  let n = 0
  ;(bridge as any).saveImageTo = async () => { if (++n < 3) throw new Error('EBUSY'); return 'D/ok.jpg' }
  await s.saveCardPhotos('f')
  expect(s.cards.get('c1').photoPaths).toEqual(['D/ok.jpg'])
  ;(bridge as any).saveImageTo = async () => { throw new Error('ENOENT') }
  await s.saveCardPhotos('f')
  expect(s.cards.get('c1').photoPaths[0]).toMatch(/^app\//)
})

test('a back whose front could not be read never goes to an earlier card', async () => {
  card('c1', 'old', 'Aurorus')
  s.photos = [page('b', 'back'), page('bad', 'front', { status: { kind: 'failed' } }), page('old', 'front', { cardIDs: ['c1'] })]
  expect(s.pairBacks(s.photos[0])).toBe(true); await settle('b')
  expect(s.cards.get('c1').backCrop).toBeUndefined()
  // The front is read later: it gets its back.
  card('c9', 'bad', 'Froslass'); s.patch('bad', { cardIDs: ['c9'] })
  await vi.waitFor(() => expect(s.photos.find((p: any) => p.id === 'bad').pairedWith).toBe('b'))
  await s.saveCardPhotos('bad')
  expect(s.cards.get('c9').photoPaths).toHaveLength(2)
})

test('titles say the number once; Japanese sets are Japanese', () => {
  const t = listingTitle({ name: 'Dewgong - 097/094', set: 'ME02: Phantasmal Flames', number: '097/94', rarity: 'Illustration Rare', year: '', japanese: false, price: 7, quantity: 1, photos: [] })
  expect(t).toBe('Pokemon Dewgong 097/094 Phantasmal Flames English Illustration Rare')
  for (const x of ['SV11W: White Flare', 'M4: Ninja Spinner', 'S12a: VSTAR Universe']) expect(isJapaneseProduct('?', x)).toBe(true)
  for (const x of ['SV: White Flare', 'ME05: Pitch Black', 'ME: Ascended Heroes', 'SV08: Surging Sparks', 'SWSH09: Brilliant Stars', 'SM - Burning Shadows']) expect(isJapaneseProduct('?', x)).toBe(false)
})

test('cancelling a bundle, or removing a line, lets its scanned cards be added again; saved cards stay skipped', async () => {
  const { library } = await import('../src/engine/library')
  const names = () => scans.toBundle.map((c) => c.id)
  s.photos = ['c1', 'c2', 'c3'].map((c) => page('p' + c, 'front', { cardIDs: [c] }))
  for (const c of ['c1', 'c2', 'c3']) card(c, 'p' + c, c)
  const put = (id: string) => session.addToBundle(remote(id, id), undefined, undefined, { scanKey: scans.keyOf(s.cards.get(id)) })
  for (const c of ['c1', 'c2', 'c3']) put(c)
  expect(names()).toEqual([])
  session.closeBundle()
  expect(names()).toEqual(['c1', 'c2', 'c3'])
  put('c1'); put('c2')
  session.bundleLines = session.bundleLines.slice(1)
  expect(names()).toEqual(['c1', 'c3'])
  session.closeBundle()
  library.lots = [{ id: 'L1' } as any]; library.sales = []
  linkScan('L1', scans.keyOf(s.cards.get('c1')), [])
  expect(names()).toEqual(['c2', 'c3'])
  library.lots = [] // removed from inventory, not sold
  expect(names()).toEqual(['c1', 'c2', 'c3'])
})
