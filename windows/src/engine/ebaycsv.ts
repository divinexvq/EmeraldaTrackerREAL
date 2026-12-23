// eBay File Exchange CSV for eBay AU Trading Card Singles, ported from the Card Identifier's ebay.py.
// Same 4 header lines and 81 columns, so Seller Hub (Reports → Uploads) accepts it as-is.

export const HEADER_LINES = [
  '#INFO,Created={created},,,,, Indicates missing required fields,,,,, Indicates missing field that will be required soon,' + ','.repeat(68),
  '#INFO,Version=1.0,,Template=fx_category_template_EBAY_AU,,, Indicates missing recommended field,,,,, Indicates field does not apply to this item/category' + ','.repeat(69),
  '#INFO' + ','.repeat(80)
]

export const COLUMNS = [
  '*Action(SiteID=Australia|Country=AU|Currency=AUD|Version=1193)', 'Custom label (SKU)', 'Category ID', 'Category name',
  'Title', 'Relationship', 'Relationship details', 'Schedule Time', 'P:UPC', 'P:EPID', 'Start price', 'Quantity',
  'Item photo URL', 'VideoID', 'Condition ID', 'CD:Professional Grader - (ID: 27501)', 'CD:Grade - (ID: 27502)',
  'CDA:Certification Number - (ID: 27503)', 'CD:Card Condition - (ID: 40001)', 'Description', 'Format', 'Duration',
  'Buy It Now price', 'Best Offer Enabled', 'Best Offer Auto Accept Price', 'Minimum Best Offer Price',
  'Immediate pay required', 'Location', 'Shipping service 1 option', 'Shipping service 1 cost',
  'Shipping service 1 priority', 'Shipping service 2 option', 'Shipping service 2 cost', 'Shipping service 2 priority',
  'Max dispatch time', 'Returns accepted option', 'Returns within option', 'Refund option',
  'Return shipping cost paid by', 'Shipping profile name', 'Return profile name', 'Payment profile name',
  'C:Franchise', 'C:Set', 'C:Manufacturer', 'C:Autographed', 'C:Autograph Authentication', 'C:Year Manufactured',
  'C:Character', 'C:Features', 'C:Parallel/Variety', 'C:Featured Person/Artist', 'C:Type', 'C:Card Number',
  'C:Card Name', 'Product Safety Pictograms', 'Product Safety Statements', 'Product Safety Component',
  'Regulatory Document Ids', 'Manufacturer Name', 'Manufacturer AddressLine1', 'Manufacturer AddressLine2',
  'Manufacturer City', 'Manufacturer Country', 'Manufacturer PostalCode', 'Manufacturer StateOrProvince',
  'Manufacturer Phone', 'Manufacturer Email', 'Manufacturer ContactURL', 'Responsible Person 1',
  'Responsible Person 1 Type', 'Responsible Person 1 AddressLine1', 'Responsible Person 1 AddressLine2',
  'Responsible Person 1 City', 'Responsible Person 1 Country', 'Responsible Person 1 PostalCode',
  'Responsible Person 1 StateOrProvince', 'Responsible Person 1 Phone', 'Responsible Person 1 Email',
  'Responsible Person 1 ContactURL', 'StoreCategory'
]

export interface EbayOptions {
  skuPrefix: string
  skuStart: number
  location: string
  ship1: string
  ship1Cost: string
  ship2: string
  ship2Cost: string
  dispatch: string
  bestOffer: boolean
  storeCategory: string
  intro: string
  defaultCondition: string
  uploadPhotos: boolean
}

export const DEFAULT_EBAY: EbayOptions = {
  skuPrefix: 'B11-', skuStart: 1, location: 'Sydney, NSW',
  ship1: 'AU_AusPostStandardLetter', ship1Cost: '2',
  ship2: 'AU_AusPostStandardLetterWithTracking', ship2Cost: '3.5',
  dispatch: '1', bestOffer: true, storeCategory: '45033304011',
  intro: "Thanks for viewing my listing! We're pokemon fans dedicated to providing affordable cards and hope to see you again in the future.<br><br>All cards will be sent with proper care and protection, sleeve and top loader.",
  defaultCondition: 'Lightly Played', uploadPhotos: true
}

export const EBAY_CONDITIONS: Record<string, string> = {
  'Near Mint': 'Near mint or better - (ID: 400010)',
  'Lightly Played': 'Excellent - (ID: 400011)',
  'Moderately Played': 'Very good - (ID: 400012)',
  'Heavily Played': 'Poor - (ID: 400013)',
  Damaged: 'Poor - (ID: 400013)'
}

const RARITY_TEXT: Record<string, string> = {
  'Rare Holo': 'Holo Rare', 'Rare Ultra': 'Ultra Rare Full Art', 'Rare Secret': 'Secret Rare',
  'Rare Rainbow': 'Rainbow Rare', 'Rare Holo GX': 'Ultra Rare', 'Rare Holo V': 'Ultra Rare',
  'Rare Holo VMAX': 'Ultra Rare', 'Rare Holo VSTAR': 'Ultra Rare', 'Holo Rare V': 'Ultra Rare',
  'Holo Rare VMAX': 'Ultra Rare', 'Holo Rare VSTAR': 'Ultra Rare', 'Rare Holo ex': 'Rare Holo EX',
  'Rare Shiny': 'Shiny Rare', 'Rare Shiny GX': 'Shiny Ultra Rare', 'Rare Prism Star': 'Prism Star Rare',
  'Rare Holo Star': 'Gold Star', 'Rare Prime': 'Prime Rare', 'Rare Shining': 'Shining Rare',
  'Rare ACE': 'ACE SPEC Rare', MEGA_ATTACK_RARE: 'Mega Attack Rare', LEGEND: 'Legend Rare'
}
const PROMO_PREFIX: Record<string, string> = { SM: 'Sun & Moon', SWSH: 'Sword & Shield', DP: 'Diamond & Pearl', BW: 'Black & White', HGSS: 'HeartGold SoulSilver', Wizards: 'Wizards', Nintendo: 'Nintendo', XY: 'XY' }
const WOTC_SETS = /^(Base$|Base Set|Base Set 2|Jungle|Fossil|Team Rocket|Gym Heroes|Gym Challenge|Neo |Legendary Collection|Expedition|Aquapolis|Skyridge|Southern Islands)/

/** One card to list. variant is a TCGplayer printing key such as "holofoil" or "reverseHolofoil". */
export interface ListingItem {
  name: string
  set: string
  number: string
  rarity: string
  year: string
  japanese: boolean
  variant?: string
  price: number // AUD
  quantity: number
  condition?: string
  photos: string[] // https URLs
  supertype?: string
  /** The card's own SKU (cards from the collection); others are numbered from the SKU prefix. */
  sku?: string
}

export function asciiText(text: unknown): string {
  const s = String(text ?? '').replace(/◇/g, ' Prism Star').replace(/δ/g, ' Delta').replace(/★/g, ' Star').replace(/’/g, "'")
  return s.normalize('NFKD').replace(/[^\x00-\x7f]/g, '').replace(/\s+/g, ' ').trim()
}

export const cardName = (name: string) => asciiText(String(name ?? '').replace(/-(GX|EX|V|VMAX|VSTAR|ex)\b/g, ' $1'))

function character(item: ListingItem) {
  if (item.supertype === 'Energy' || item.name.endsWith('Energy')) return 'Energy'
  return cardName(item.name)
    .replace(/^(M|Mega)\s+/, '')
    .replace(/\s+(GX|EX|ex|V|VMAX|VSTAR|BREAK|LV\.X|Prime|Prism Star|Star|Delta|LEGEND)$/, '')
    .replace(/\s+(GX|EX|ex|V|VMAX|VSTAR)$/, '')
}

export function setName(set: string) {
  if (set === 'Base') return 'Base Set'
  const m = /^(\S+) Black Star Promos$/.exec(set)
  if (m) return `${PROMO_PREFIX[m[1]] ?? m[1]} Black Star Promo`
  // TCGplayer prefixes set names with codes ("SV03: Obsidian Flames", "SWSH09: Brilliant Stars")
  return asciiText(set.replace(/^(SV|SWSH|SM|XY|BW|DP|ME)\d+[a-z]?:\s*/i, '').replace(/^SV:\s*/, ''))
}

const isAltArt = (item: ListingItem) => /\d[a-z]$/i.test(item.number)

function parallel(item: ListingItem) {
  let v = item.variant ?? ''
  const out: string[] = []
  if (v.includes('|')) { out.push(v.split('|')[0]); v = v.split('|')[1] }
  if (v.startsWith('1stEdition')) out.push('1st Edition')
  else if (v.startsWith('unlimited') || (WOTC_SETS.test(item.set) && (item.year || '9999') <= '2003')) out.push('Unlimited')
  if (v === 'reverseHolofoil') out.push('Reverse Holo')
  if (isAltArt(item)) out.push('Alternate Art')
  return [...new Set(out)].join(' ')
}

function features(item: ListingItem) {
  const r = item.rarity || ''
  const v = (item.variant ?? '').split('|').pop() ?? ''
  let f: string
  if (r === 'Promo') f = v.includes('olofoil') || /(GX|EX|V)\b/.test(item.name) ? 'Holo Promo' : 'Promo'
  else if (r === 'Rare' && ['holofoil', 'unlimitedHolofoil', '1stEditionHolofoil'].includes(v)) f = 'Holo Rare'
  else f = RARITY_TEXT[r] ?? asciiText(r)
  return f + (isAltArt(item) ? ' Alternate Art' : '')
}

/** TCGplayer tells some cards apart by number, "Cyndaquil (56)"; the number has its own place. */
const plainName = (item: ListingItem): ListingItem => {
  const tail = /^(.+?)\s*\((\d+)\)$/.exec(item.name)
  return tail && parseInt(tail[2], 10) === parseInt(item.number, 10) ? { ...item, name: tail[1] } : item
}

export function listingTitle(raw: ListingItem) {
  const item = plainName(raw)
  // TCGplayer puts the number in some names ("Dewgong - 097/094"): say it once, as printed on the card.
  const inName = /^(.*?)\s+-\s+([A-Za-z]*\d\w*\/\w+)(\s*\(.*\))?$/.exec(item.name)
  const name = inName ? inName[1] + (inName[3] ?? '') : item.name
  const parts = ['Pokemon', cardName(name), inName ? inName[2] : item.number, setName(item.set), item.japanese ? 'Japanese' : 'English', parallel(item).replace('Alternate Art', '').trim(), features(item)]
  let t = parts.filter(Boolean).join(' ')
  if (t.length > 80) for (const drop of [5, 6, 4]) {
    if (t.length > 80 && parts[drop]) { parts[drop] = ''; t = parts.filter(Boolean).join(' ') }
  }
  return t.slice(0, 80).trim()
}

export const priceText = (v: number) => v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')

export function listingRow(raw: ListingItem, opts: EbayOptions, sku: string): string[] {
  const item = plainName(raw)
  const cond = item.condition || opts.defaultCondition
  const v: Record<string, string> = Object.fromEntries(COLUMNS.map((c) => [c, '']))
  Object.assign(v, {
    [COLUMNS[0]]: 'Add', 'Custom label (SKU)': sku, 'Category ID': '183050',
    'Category name': '/Collectables/Non-Sport Trading Cards/Trading Card Singles',
    Title: listingTitle(item), 'Start price': priceText(item.price), Quantity: String(Math.max(1, Math.floor(item.quantity || 1))),
    'Item photo URL': item.photos.join('|'), 'Condition ID': '4000-Ungraded',
    'CD:Card Condition - (ID: 40001)': EBAY_CONDITIONS[cond] ?? EBAY_CONDITIONS['Lightly Played'],
    Description: `${opts.intro}<br><br>Condition: ${cond} (based off TCGPlayer Condition Guidelines)`,
    Format: 'FixedPrice', Duration: 'GTC', 'Best Offer Enabled': opts.bestOffer ? '1' : '0', Location: opts.location,
    'Shipping service 1 option': opts.ship1, 'Shipping service 1 cost': opts.ship1Cost, 'Shipping service 1 priority': opts.ship1 ? '1' : '',
    'Shipping service 2 option': opts.ship2, 'Shipping service 2 cost': opts.ship2 ? opts.ship2Cost : '', 'Shipping service 2 priority': opts.ship2 ? '2' : '',
    'Max dispatch time': String(opts.dispatch), 'Returns accepted option': 'ReturnsAccepted', 'Returns within option': 'Days_30',
    'Refund option': 'MoneyBack', 'Return shipping cost paid by': 'Buyer',
    'C:Franchise': 'Pokemon', 'C:Set': setName(item.set), 'C:Manufacturer': 'The Pokemon Company', 'C:Autographed': 'No',
    'C:Year Manufactured': (item.year || '').slice(0, 4), 'C:Character': character(item), 'C:Features': features(item),
    'C:Parallel/Variety': parallel(item), 'C:Type': 'Non-Sport Trading Card', 'C:Card Number': item.number, 'C:Card Name': cardName(item.name),
    StoreCategory: opts.storeCategory
  })
  return COLUMNS.map((c) => asciiText(v[c]))
}

function csvCell(text: string) {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** The whole file, as eBay's template: 4 header lines, CRLF line endings, no byte-order mark. */
export function buildCSV(items: ListingItem[], opts: EbayOptions, now = Date.now()): string {
  const lines = [...HEADER_LINES.map((l) => l.replace('{created}', String(now))), COLUMNS.map(csvCell).join(',')]
  let next = opts.skuStart
  for (const item of items) {
    const sku = item.sku || `${opts.skuPrefix}${String(next++).padStart(4, '0')}`
    lines.push(listingRow(item, opts, sku).map(csvCell).join(','))
  }
  return lines.join('\r\n') + '\r\n'
}

/** FINAL AUD price, as the Card Identifier sets it: market in AUD plus the markup, to the dollar, at least A$1. */
export function finalPrice(marketAUD: number | undefined, markupPercent: number): number | undefined {
  if (marketAUD === undefined || !Number.isFinite(marketAUD)) return undefined
  return Math.max(1, Math.round(marketAUD * (1 + markupPercent / 100)))
}

const KEY = 'Emeralda.ebayListing'

export function loadEbayOptions(): EbayOptions {
  try { return { ...DEFAULT_EBAY, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return { ...DEFAULT_EBAY } }
}

export function saveEbayOptions(opts: EbayOptions) {
  try { localStorage.setItem(KEY, JSON.stringify(opts)) } catch {}
}
