import { HistorySeries, priceHistory } from './history'
import { isJapanese, NEAR_MINT, priceMap, RemoteCard, TCGPrice, VariantName } from './models'

// 1st Edition or not. TCGplayer's product price mixes a card's printings together, so the price of a
// 1st Edition (or Unlimited) copy comes from that printing's own sales.

export type Edition = '1st' | 'unlimited'

const FIRST = ['1stEditionHolofoil', '1stEditionNormal']
const UNLIMITED = ['unlimitedHolofoil', 'unlimited']

/** Printings that must never be given another printing's price. */
export const isEditionVariant = (variant?: string) => !!variant && [...FIRST, ...UNLIMITED].includes(variant)
export const isFirstEdition = (variant?: string) => !!variant && FIRST.includes(variant)

/** Whether 1st Edition copies can exist: English ended with Neo Destiny (2002), Japanese with the XY sets (2016). */
export function couldBeFirstEdition(card: RemoteCard): boolean {
  if (FIRST.some((k) => priceMap(card)[k]?.market)) return true
  const released = card.set.releaseDate
  if (!released) return true
  return released < (isJapanese(card) ? '2016-12-01' : '2002-05-01')
}

/** The printing key for an edition, following whether the card is a holo. */
export function editionVariant(card: RemoteCard, edition: Edition): string {
  const prices = priceMap(card)
  const base = Object.keys(prices).find((k) => !isEditionVariant(k)) ?? VariantName.defaultFor(card)
  const holo = /holo/i.test(base) && !/reverse/i.test(base)
  const keys = edition === '1st' ? FIRST : UNLIMITED
  const priced = keys.filter((k) => prices[k]?.market)
  if (priced.length === 1) return priced[0]
  const wanted = holo ? keys[0] : keys[1]
  // "Not 1st Edition" only becomes "Unlimited" when TCGplayer sells it as that; otherwise it's just the normal card.
  return edition === '1st' || prices[wanted] ? wanted : base
}

const fold = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Adds each edition's own Near Mint price to the card, from its latest sales. */
export async function withEditions(card: RemoteCard, force = false): Promise<RemoteCard> {
  const language = isJapanese(card) ? 'Japanese' : 'English'
  const latest = (series: HistorySeries[] | undefined, key: string): TCGPrice | undefined => {
    const row = series?.find((s) => s.condition === NEAR_MINT && s.language === language && fold(s.variant) === fold(VariantName.display(key)) && s.points.length)
    return row ? { market: row.points[row.points.length - 1].market } : undefined
  }
  const prices = { ...priceMap(card) }
  let series = (await priceHistory.load(card.id, 'month', force))?.series
  // Old cards can go months without a sale.
  if (!FIRST.some((k) => latest(series, k))) series = [...(series ?? []), ...((await priceHistory.load(card.id, 'annual'))?.series ?? [])]
  for (const key of [...FIRST, ...UNLIMITED]) {
    const quote = latest(series, key)
    if (quote) prices[key] = quote
  }
  return { ...card, tcgplayer: { ...card.tcgplayer, prices } }
}

/** The card with room for an edition's price before it has loaded, so it never borrows another printing's. */
export function withEditionKey(card: RemoteCard, variant: string): RemoteCard {
  const prices = priceMap(card)
  return prices[variant] ? card : { ...card, tcgplayer: { ...card.tcgplayer, prices: { ...prices, [variant]: {} } } }
}
