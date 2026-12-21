import { describe, expect, it } from 'vitest'
import { COLUMNS, DEFAULT_EBAY, HEADER_LINES, listingRow } from '../src/engine/ebaycsv'
import ref from './ebay.json'

describe('eBay CSV matches the Card Identifier', () => {
  it('has the same template', () => {
    expect(COLUMNS).toEqual(ref.columns)
    expect(HEADER_LINES).toEqual(ref.headers)
  })
  for (const r of ref.items as any[]) {
    it(r.card.name, () => {
      const c = r.card
      const number = c.printedTotal && !String(c.number).includes('/') ? `${c.number}/${c.printedTotal}` : c.number
      const row = listingRow({ name: c.name, set: c.set, number, rarity: c.rarity, year: c.release.slice(0, 4), japanese: c.lang === 'JP', variant: r.variant, price: r.price, quantity: r.qty, condition: r.condition ?? undefined, photos: ['https://files.catbox.moe/a.jpg', 'https://files.catbox.moe/b.jpg'] }, DEFAULT_EBAY, 'B11-0001')
      expect(row).toEqual(r.row)
    })
  }
})
