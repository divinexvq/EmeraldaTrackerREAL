import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Info, LineChart, Plus, Layers, Printer, RefreshCw, ShoppingBag, Replace } from 'lucide-react'
import { ChangeLotCard } from './ChangeCard'
import { lotFields, lotSKU } from '../engine/labelstore'
import { listings } from '../engine/listings'
import { PriceLabelSheet } from './Labels'
import { AuctionSale, ebaySignIn, ebaySolds, emptyReport, keyword, loadPreview, PreviewQuery, PreviewReport, SLAB_FILTERS, SlabFilter } from '../engine/feeds'
import { bestSeries, CardHistory, conditionsFor, HISTORY_RANGES, HistoryPoint, HistoryRange, HistorySeries, priceHistory, variants } from '../engine/history'
import { library } from '../engine/library'
import { ListPrice, PortfolioMath } from '../engine/math'
import { bridge } from '../engine/bridge'
import { CardCondition, cardSubtitle, conditionShort, isJapanese, lotNumberLabel, NEAR_MINT, priceMap, RemoteCard, resolveCondition, resolveGrade, SaleRecord, saleProfit, saleRevenue, SLAB_GRADES, SlabGrade, VariantName } from '../engine/models'
import { session } from '../engine/session'
import { Money, settings, tone } from '../engine/settings'
import { sound } from '../engine/sound'
import { shortDate, shortDateTime } from '../engine/util'
import { HistoryChart, VolumeStrip } from './charts'
import { ChangeBadge, CloseGlyph, ConditionChooser, CountBadge, Eyebrow, GainText, HoloArt, Modal, MoneyField, PriceTable, RollingMoney, Select, Skeleton, SlidingPills, Spinner, Stepper, Toggle, useStores } from './common'

export function Inspector({ floating = false }: { floating?: boolean }) {
  useStores(library, session)
  let body = <div className="small faint" style={{ padding: 40 }}>Select a card</div>
  if (session.section === 'inventory' && session.selectedLotID && library.lots.some((l) => l.id === session.selectedLotID)) body = <LotInspector key={session.selectedLotID} lotID={session.selectedLotID} />
  else if (session.section === 'research' && session.selectedCard) body = <CardInspector key={session.selectedCard.id} card={session.selectedCard} />
  else if (session.section === 'sold' && session.selectedSaleID) {
    const sale = library.sales.find((s) => s.id === session.selectedSaleID)
    if (sale) body = <SaleInspector key={sale.id} sale={sale} />
  }
  return <aside className={`inspector ${floating ? 'floating' : ''}`}>{body}</aside>
}

function useEscape(action: () => void) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.overlay')) action() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
}

// MARK: Lot

function LotInspector({ lotID }: { lotID: string }) {
  useStores(library, session, settings)
  const lot = library.lots.find((l) => l.id === lotID)!
  const [notes, setNotes] = useState(lot.notes)
  const [addOpen, setAddOpen] = useState(false)
  const [addQuantity, setAddQuantity] = useState(1)
  const [addCost, setAddCost] = useState(lot.averageCost)
  const [priceMessage, setPriceMessage] = useState<string>()
  const [label, setLabel] = useState(false)
  const [changing, setChanging] = useState(false)
  const notesTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEscape(() => session.set('selectedLotID', undefined))

  const graded = resolveGrade(lot.grade) !== 'Raw'
  const condition = resolveCondition(lot.condition)
  useEffect(() => {
    setPriceMessage(undefined)
    if (graded || (lot.marketPrice ?? 0) > 0) return
    session.ensureCard(lot.cardID).then(() => {
      const stored = library.lots.find((l) => l.id === lotID)?.marketPrice ?? 0
      if (stored <= 0 && !session.detailCache.has(lot.cardID)) setPriceMessage('The price could not be loaded. Use Refresh this price to try again.')
    })
  }, [lot.cardID, lot.condition, lot.grade, lot.marketPrice === undefined])

  const quote = session.price(lot)
  const market = PortfolioMath.unitMarket(lot, quote)
  const remote = session.detailCache.get(lot.cardID)
  const markup = settings.listMarkup
  const suggested = ListPrice.displayAmount(undefined, market, markup)
  const asking = ListPrice.storedUSD(lot.listPrice, market, markup) ?? 0
  const marketLabel = graded ? `Market · ${lot.grade}` : condition === NEAR_MINT ? 'Market' : `Market · ${conditionShort(condition)}`
  const link = remote?.tcgplayer?.url ?? lot.tcgplayerURL

  return (
    <div className="inspector-body">
      <div className="row" style={{ justifyContent: 'flex-end' }}><CloseGlyph onClick={() => session.set('selectedLotID', undefined)} /></div>
      <HoloArt src={lot.imageLarge || lot.imageSmall} grade={lot.grade} />
      <div className="col" style={{ gap: 6 }}>
        <div style={{ font: '700 22px var(--display)' }} className="selectable">{lot.name}</div>
        <div className="small muted">{lot.setName} · {lotNumberLabel(lot)} · {lot.rarity || VariantName.display(lot.variant)}</div>
        <div className="row">
          <RollingMoney value={PortfolioMath.value(lot, quote)} size={20} />
          {PortfolioMath.gainAmount(lot, quote) !== undefined && <ChangeBadge amount={PortfolioMath.gainAmount(lot, quote)!} ratio={PortfolioMath.gainRatio(lot, quote)} compact />}
          <div style={{ flex: 1 }} />
          {lot.quantity > 1 && <span className="tag gold">×{lot.quantity}</span>}
        </div>
      </div>

      {/^\d+$/.test(lot.cardID) && <PriceHistoryPanel cardID={lot.cardID} variantKey={lot.variant} condition={condition} currentPrice={!graded && lot.priceOverride === undefined ? market : undefined} />}

      <div className="card col" style={{ gap: 10 }}>
        <div className="form-row"><label>Collection</label>
          <Select value={lot.collectionID} onChange={(id) => library.move(lot.id, id)} options={library.collections.map((c) => ({ id: c.id, title: c.name }))} />
        </div>
        <div className="form-row"><label>On eBay</label>
          <Select value={lot.listedAt ? 'listed' : 'unlisted'} onChange={(v) => listings.markListed([lot.id], v === 'listed')} options={[{ id: 'unlisted', title: 'Unlisted' }, { id: 'listed', title: lot.listedAt ? `Listed ${new Date(lot.listedAt).toLocaleDateString()}` : 'Listed' }]} />
        </div>
        <div className="form-row"><label>Grade</label>
          <Select value={resolveGrade(lot.grade)} onChange={(g) => library.setGrade(lot.id, g as SlabGrade)} options={SLAB_GRADES.map((g) => ({ id: g, title: g }))} />
        </div>
        {!graded && <ConditionChooser value={condition} onChange={(c) => { listings.changeCondition([lot.id], c); session.ensureConditions(lot.cardID, session.listingLanguage(lot.cardID), lot.variant) }} />}
        <div className="stat"><span>On hand</span><span className="num">{lot.quantity}</span></div>
        <div className="stat"><span>Paid each</span><MoneyField usd={lot.averageCost} onChange={(v) => library.setCost(lot.id, v)} /></div>
        {!graded ? (
          <>
            <div className="stat"><span>{marketLabel}</span><span className="num">{market !== undefined ? Money.usd(market) : 'Not loaded'}</span></div>
            {condition !== NEAR_MINT && <div className="caption">{session.conditionListing(lot.cardID, condition, lot.variant) !== undefined || (lot.marketPrice ?? 0) > 0 ? `${conditionShort(condition)} market is the lowest TCGPlayer listing for that condition. Shipping is separate.` : `Loading the ${conditionShort(condition)} price from TCGPlayer.`}</div>}
          </>
        ) : (
          <>
            <div className="stat"><span>{marketLabel}</span><MoneyField usd={lot.priceOverride ?? lot.marketPrice ?? 0} onChange={(v) => library.setManualMarket(lot.id, v)} /></div>
            <div className="caption">Type the current market for this slab. TCGPlayer does not price PSA grades, so this stays until you change it.</div>
          </>
        )}
        <div className="stat"><span>Listing price</span>
          <MoneyField plain usd={asking} onChange={(usd) => {
            const shown = ListPrice.roundList(settings.fromUSD(usd))
            if (suggested !== undefined && Math.abs(shown - suggested) < 0.5) library.setListPrice(lot.id, undefined)
            else if (shown > 0) library.setListPrice(lot.id, settings.toUSD(shown))
          }} />
        </div>
        {lot.listPrice !== undefined ? (
          <button className="link gold" style={{ alignSelf: 'flex-start' }} onClick={() => library.setListPrice(lot.id, undefined)}>Use market + {ListPrice.markupLabel(markup)}</button>
        ) : suggested !== undefined ? (
          <div className="caption">Asking market + {ListPrice.markupLabel(markup)}. At $5 and under that steps up to $1, $1.50, $2.50, $3.50, $4.50, or $5. Up to $50 it rounds to the nearest dollar, and past $50 to the nearest $5. Type a price to set this card on its own. Portfolio value stays on the market price.</div>
        ) : <div className="caption">No TCGPlayer market yet. Type the price you want to ask.</div>}
        <div className="stat"><span>Lot value</span><span className="num" style={{ fontWeight: 600 }}>{Money.usd(PortfolioMath.value(lot, quote))}</span></div>
        <div className="stat"><span>Gain</span><GainText amount={PortfolioMath.gainAmount(lot, quote)} ratio={PortfolioMath.gainRatio(lot, quote)} /></div>
        {!remote && !graded && <div className="caption">Market price loads from TCGPlayer when this card is fetched.</div>}
      </div>

      <div className="row small"><span className="faint">SKU</span><span className="num selectable">{lotSKU(lot)}</span></div>
      <div className="row wrap">
        <button className="btn gold no-drag" onClick={() => session.set('sellLotID', lot.id)}>Mark sold</button>
        <button className="btn no-drag" onClick={() => session.set('removeLotID', lot.id)}>Remove without selling</button>
        <button className="btn no-drag" title="Wrong card? Pick the right one. The SKU stays the same." onClick={() => setChanging(true)}><Replace size={13} /> Change card</button>
        <button className="btn no-drag" onClick={() => setLabel(true)} title={`SKU ${lotSKU(lot)}`}><Printer size={13} /> Label (price / SKU)</button>
        <button className="btn no-drag" onClick={() => { session.showBanner(listings.listLots([lot], session.price), false, 'coin') }}><ShoppingBag size={13} /> List on eBay</button>
        {!graded && <button className="btn no-drag" disabled={session.isRefreshing} onClick={() => session.refreshCard(lot.cardID)}><RefreshCw size={13} /> Refresh this price</button>}
      </div>
      {changing && <ChangeLotCard lot={lot} onClose={() => setChanging(false)} />}
      {label && <PriceLabelSheet allowSku items={[{ title: `${lot.name} · ${lot.setName}`, fields: lotFields(lot, session.price(lot)), copies: lot.quantity }]} onClose={() => setLabel(false)} />}

      {!graded && (
        <div className="card col" style={{ gap: 10 }}>
          <div className="form-row">
            <label>Use my price instead of market</label>
            <Toggle on={lot.priceOverride !== undefined} onChange={(on) => library.setOverride(lot.id, on ? (quote?.market ?? lot.averageCost) : undefined)} />
          </div>
          {lot.priceOverride !== undefined && <div className="form-row"><label>Your price</label><MoneyField usd={lot.priceOverride} onChange={(v) => library.setOverride(lot.id, v)} /></div>}
        </div>
      )}

      <div className="card col" style={{ gap: 10 }}>
        <button className="plain-button row" onClick={() => { sound.play('tap'); setAddOpen(!addOpen) }}>
          <Plus size={14} className="gold" /><span style={{ fontWeight: 600 }}>Add copies to this lot</span>
        </button>
        {addOpen && (
          <>
            <Stepper value={addQuantity} onChange={setAddQuantity} label={<span className="small">Quantity {addQuantity}</span>} />
            <div className="form-row"><label>Price paid each</label><MoneyField usd={addCost} onChange={setAddCost} /></div>
            <button className="btn gold" style={{ alignSelf: 'flex-start' }} onClick={() => {
              const message = library.addCopies(lot.id, addQuantity, addCost)
              if (message) { session.showBanner(message, false, 'coin'); setAddOpen(false) }
            }}>Add copies</button>
          </>
        )}
      </div>

      {remote ? (
        Object.keys(priceMap(remote)).length ? (
          <div className="card col">
            <Eyebrow>TCGPlayer</Eyebrow>
            <PriceTable prices={priceMap(remote)} highlight={lot.variant} />
          </div>
        ) : <div className="caption">No TCGPlayer price is published for this card.</div>
      ) : graded ? null : <div className="caption">{priceMessage ?? 'Fetching the current TCGPlayer price…'}</div>}

      <div className="col" style={{ gap: 6 }}>
        <Eyebrow>Notes</Eyebrow>
        <div className="field area">
          <textarea placeholder="Condition, grade, where you bought it" value={notes} onChange={(e) => {
            const value = e.target.value
            setNotes(value)
            clearTimeout(notesTimer.current)
            notesTimer.current = setTimeout(() => library.updateNotes(lot.id, value), 400)
          }} />
        </div>
      </div>

      {link && <button className="btn no-drag" style={{ alignSelf: 'flex-start' }} onClick={() => bridge.openExternal(link)}><ExternalLink size={13} /> Open TCGPlayer</button>}

      <CardPreviewSection query={{ productID: lot.cardID, name: lot.name, setName: lot.setName, number: lot.number, language: session.listingLanguage(lot.cardID) }} />
      <div className="tiny faint">Held since {shortDate(lot.acquiredAt)}</div>
    </div>
  )
}

// MARK: Research card

function CardInspector({ card }: { card: RemoteCard }) {
  useStores(library, session, settings)
  useEscape(() => session.selectCard(undefined))
  const owned = library.lots.filter((l) => l.cardID === card.id)
  const copies = owned.reduce((s, l) => s + l.quantity, 0)
  const prices = priceMap(card)
  const variant = VariantName.preferred(prices, card.rarity)
  return (
    <div className="inspector-body">
      <div className="row" style={{ justifyContent: 'flex-end' }}><CloseGlyph onClick={() => session.selectCard(undefined)} /></div>
      <HoloArt src={card.images?.large ?? card.images?.small} />
      <div>
        <div style={{ font: '700 22px var(--display)' }} className="selectable">{card.name}</div>
        <div className="small muted" style={{ marginTop: 4 }}>{cardSubtitle(card)}</div>
      </div>
      {/^\d+$/.test(card.id) && <PriceHistoryPanel cardID={card.id} variantKey={variant} condition={NEAR_MINT} japanese={isJapanese(card)} currentPrice={variant ? prices[variant]?.market ?? prices[variant]?.mid : undefined} />}
      {copies > 0 && <div className="caption">{copies} already in inventory across {owned.length} {owned.length === 1 ? 'lot' : 'lots'}. Adding makes a new lot.</div>}
      <div className="row">
        <button className="btn gold no-drag" onClick={() => { sound.play('press'); session.beginAdd(card) }}><Plus size={14} /> Add to collection</button>
        <button className="btn no-drag" onClick={() => { sound.play('coin'); session.addToBundle(card) }}><Layers size={14} /> Bundle</button>
      </div>
      {!Object.keys(prices).length ? (
        <div className="caption">No TCGPlayer price is published for this card yet. You can still add it and type what you paid.</div>
      ) : (
        <div className="card col"><Eyebrow>TCGPlayer</Eyebrow><PriceTable prices={prices} highlight={variant} /></div>
      )}
      {card.tcgplayer?.url && <button className="btn no-drag" style={{ alignSelf: 'flex-start' }} onClick={() => bridge.openExternal(card.tcgplayer!.url!)}><ExternalLink size={13} /> Open TCGPlayer</button>}
      <CardPreviewSection query={{ productID: card.id, name: card.name, setName: card.set.name, number: card.number ?? '', language: isJapanese(card) ? 'Japanese' : 'English' }} />
    </div>
  )
}

// MARK: Sale

function SaleInspector({ sale }: { sale: SaleRecord }) {
  useStores(settings)
  const [confirm, setConfirm] = useState(false)
  useEscape(() => session.set('selectedSaleID', undefined))
  const parts = [sale.setName, lotNumberLabel(sale), VariantName.display(sale.variant)]
  if (sale.grade) parts.push(sale.grade)
  return (
    <div className="inspector-body">
      <div className="row" style={{ justifyContent: 'flex-end' }}><CloseGlyph onClick={() => session.set('selectedSaleID', undefined)} /></div>
      <HoloArt src={sale.imageSmall} grade={sale.grade} width={240} />
      <div>
        <div style={{ font: '700 22px var(--display)' }}>{sale.name}</div>
        <div className="small muted">{parts.join(' · ')}</div>
        <div className="small faint" style={{ marginTop: 4 }}>{shortDateTime(sale.soldAt)}</div>
      </div>
      <div className="card col" style={{ gap: 8 }}>
        <div className="stat"><span>Quantity</span><span className="num">{sale.quantity}</span></div>
        <div className="stat"><span>Sold each</span><span className="num">{Money.usd(sale.unitPrice)}</span></div>
        <div className="stat"><span>Cost each</span><span className="num">{Money.usd(sale.unitCost)}</span></div>
        <div className="stat"><span>Proceeds</span><span className="num" style={{ fontWeight: 600 }}>{Money.usd(saleRevenue(sale))}</span></div>
        <div className="stat"><span>Profit</span><span className={`num ${tone(saleProfit(sale))}`} style={{ fontWeight: 600 }}>{Money.signed(saleProfit(sale))}</span></div>
        {sale.collectionName && <div className="stat"><span>Collection</span><span>{sale.collectionName}</span></div>}
      </div>
      {sale.notes && <div className="small muted selectable">{sale.notes}</div>}
      <div className="row">
        <button className="btn no-drag" onClick={() => { session.queryChanged(sale.name); session.go('research') }}>Look up current market</button>
        <button className="btn danger no-drag" onClick={() => setConfirm(true)}>Undo sale</button>
      </div>
      {confirm && (
        <Modal onClose={() => setConfirm(false)}>
          <h2>Undo this sale?</h2>
          <div className="caption">The copies go back on the shelf at the original cost, and this sale is removed from history.</div>
          <div className="row spread">
            <button className="btn" onClick={() => setConfirm(false)}>Cancel</button>
            <button className="btn gold" onClick={() => {
              const message = library.undoSale(sale.id)
              if (message) { session.set('selectedSaleID', undefined); session.showBanner(message, false, 'whoosh') }
              setConfirm(false)
            }}>Return to inventory</button>
          </div>
        </Modal>
      )}
    </div>
  )
}

// MARK: Price history

export function PriceHistoryPanel({ cardID, variantKey, condition = NEAR_MINT, japanese, currentPrice }: { cardID: string; variantKey?: string; condition?: CardCondition; japanese?: boolean; currentPrice?: number }) {
  useStores(priceHistory, settings)
  const range = settings.historyRange as HistoryRange
  const [pickedVariant, setPickedVariant] = useState<string>()
  const [pickedCondition, setPickedCondition] = useState<string>()
  const [hover, setHover] = useState<HistoryPoint | null>(null)
  useEffect(() => { priceHistory.load(cardID, range) }, [cardID, range])
  useEffect(() => { setPickedVariant(undefined); setPickedCondition(undefined); setHover(null) }, [cardID])

  const history = priceHistory.cached(cardID, range)
  const selected = (h?: CardHistory): HistorySeries | undefined => {
    if (!h) return undefined
    if (pickedVariant || pickedCondition) {
      const pool = h.series.filter((s) => (!pickedVariant || s.variant === pickedVariant) && s.points.length)
      const wanted = pickedCondition ?? condition
      const match = pool.find((s) => s.condition === wanted) ?? pool.find((s) => s.condition === NEAR_MINT) ?? pool[0]
      if (match) return match
    }
    return bestSeries(h, variantKey, condition, japanese)
  }
  const series = selected(history)
  const points = series?.points ?? []
  const sameCondition = series ? series.condition === (pickedCondition ?? condition) : true
  const latest = (sameCondition ? currentPrice : undefined) ?? points[points.length - 1]?.market
  const shown = hover?.market ?? latest
  const first = points[0]?.market
  const conditionOptions = history && series ? conditionsFor(history, series.variant, series.language) : []
  const loading = priceHistory.isLoading(cardID, range) || (!history && !priceHistory.didFail(cardID, range))

  return (
    <div className="card col" style={{ gap: 12, padding: 14 }}>
      <div className="row spread wrap" style={{ gap: 10 }}>
        <Eyebrow>Price history</Eyebrow>
        <SlidingPills items={HISTORY_RANGES} value={range} onChange={(r) => { settings.set('historyRange', r); setHover(null) }} />
      </div>
      <div className="col" style={{ gap: 6 }}>
        <div className="row base spread">
          {shown !== undefined ? <RollingMoney value={shown} size={24} /> : <span className="num faint" style={{ fontSize: 24, fontWeight: 700 }}>—</span>}
          <span className="tiny faint">{hover ? shortDate(new Date(hover.date)) : HISTORY_RANGES.find((r) => r.id === range)!.long.replace(/^./, (c) => c.toUpperCase())}</span>
        </div>
        {first !== undefined && shown !== undefined && first > 0 && <div><ChangeBadge amount={shown - first} ratio={(shown - first) / first} compact /></div>}
        {series && !sameCondition && (
          <div className="row tiny premium" style={{ alignItems: 'flex-start' }}><Info size={12} style={{ marginTop: 1, flex: 'none' }} /> No {conditionShort(resolveCondition(pickedCondition ?? condition))} sales in this range, so this shows {conditionShort(resolveCondition(series.condition))}.</div>
        )}
      </div>
      {points.length >= 2 ? (
        <HistoryChart points={points} hover={hover} onHover={setHover} />
      ) : loading ? <Skeleton height={170} radius={12} /> : (
        <div className="col" style={{ alignItems: 'center', justifyContent: 'center', minHeight: 170, gap: 6 }}>
          <LineChart size={22} className="faint" />
          <span className="small muted" style={{ textAlign: 'center' }}>{priceHistory.didFail(cardID, range) ? 'TCGplayer didn’t send a price history. Try again in a moment.' : 'No sales recorded in this range.'}</span>
        </div>
      )}
      {points.length >= 2 && <VolumeStrip points={points} hover={hover} />}
      {history && (variants(history).length > 1 || conditionOptions.length > 1) && (
        <div className="row spread">
          {variants(history).length > 1 ? (
            <select className="select" value={series?.variant ?? ''} onChange={(e) => { sound.play('select'); setPickedVariant(e.target.value); setPickedCondition(undefined) }}>
              {variants(history).map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          ) : <span />}
          {conditionOptions.length > 1 && (
            <div className="pills">
              {conditionOptions.map((name) => (
                <button key={name} className={`pill ${series?.condition === name ? 'on' : ''}`} style={series?.condition === name ? { background: 'var(--accent)' } : undefined} onClick={() => { sound.play('select'); setPickedCondition(name) }}>{conditionShort(resolveCondition(name))}</button>
              ))}
            </div>
          )}
        </div>
      )}
      {series && <div className="tiny faint">{series.points.reduce((s, p) => s + p.sold, 0)} sold on TCGplayer over the {HISTORY_RANGES.find((r) => r.id === range)!.long} · {series.variant} · {series.condition}{series.language === 'English' ? '' : ` · ${series.language}`}</div>}
    </div>
  )
}

// MARK: Condition listings and last solds

function CardPreviewSection({ query }: { query: PreviewQuery }) {
  useStores(settings)
  const [report, setReport] = useState<PreviewReport>(emptyReport)
  const [loading, setLoading] = useState(true)
  const [ebay, setEbay] = useState<AuctionSale[]>([])
  const [ebayLoading, setEbayLoading] = useState(true)
  const [needsSignIn, setNeedsSignIn] = useState(false)
  const [slab, setSlab] = useState<SlabFilter>('Raw')
  const [limit, setLimit] = useState(10)
  const [page, setPage] = useState(1)
  const [exhausted, setExhausted] = useState(false)
  const generation = useRef(0)
  const kw = keyword(query)

  useEffect(() => {
    let live = true
    setLoading(true)
    loadPreview(query).then((result) => {
      if (!live) return
      setReport(result)
      setLoading(false)
      session.conditionCache.set(query.productID, result.conditions)
      session.rememberInventoryQuotes(new Set([query.productID]))
      library.captureSnapshot()
    })
    return () => { live = false }
  }, [query.productID, query.language, kw])

  useEffect(() => {
    const token = ++generation.current
    setEbayLoading(true)
    setNeedsSignIn(false)
    setLimit(10)
    setPage(1)
    setExhausted(false)
    setEbay([])
    ebaySolds(kw, slab, 1).then((result) => {
      if (token !== generation.current) return
      setEbay(result.sales)
      setNeedsSignIn(result.needsSignIn)
      setEbayLoading(false)
    })
  }, [kw, slab])

  const filtered = (sales: AuctionSale[]) => sales.filter((s) => s.slab === slab)
  const visible = [...ebay, ...filtered(report.fanatics), ...filtered(report.goldin)]
  const shown = visible.slice(0, limit)

  const more = async () => {
    if (visible.length > limit) { setLimit(limit + 10); return }
    if (exhausted || ebayLoading || page >= 6) return
    const token = generation.current
    setEbayLoading(true)
    const result = await ebaySolds(kw, slab, page + 1)
    if (token !== generation.current) return
    const seen = new Set(ebay.map((s) => s.id))
    const fresh = result.sales.filter((s) => !seen.has(s.id))
    if (!fresh.length) setExhausted(true)
    else { setEbay([...ebay, ...fresh]); setLimit(limit + 10) }
    setPage(page + 1)
    setEbayLoading(false)
  }

  const caption = {
    Raw: 'Raw copies from recent Fanatics, Goldin, and eBay sales.',
    PSA: 'PSA slabs, including PSA 10s, from recent Fanatics, Goldin, and eBay sales.',
    CGC: 'CGC slabs from recent Fanatics, Goldin, and eBay sales.',
    Other: 'BGS, SGC, and other slabs from recent sales.'
  }[slab]

  const empty = needsSignIn
    ? 'eBay has sold listings for this card, including PSA 10s. Sign in once and they show up here.'
    : report.fanaticsNote && report.goldinNote && !ebay.length
      ? 'Fanatics, Goldin, and eBay are unavailable right now.'
      : report.fanatics.length || report.goldin.length || ebay.length
        ? `No ${slab} copies in these results. The other sales are graded.`
        : `No ${slab} sale matched ${query.name}.`

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="card col" style={{ gap: 8 }}>
        <Eyebrow>Condition listings</Eyebrow>
        {loading && !report.conditions.length ? <div className="row small faint"><Spinner size={12} /> Loading NM, LP, MP, HP, and Damaged…</div> : report.conditions.map((q) => (
          <div key={q.id} className="row base">
            <span className="num" style={{ width: 34, fontWeight: 700, color: 'var(--gold)' }}>{q.shortName}</span>
            <span className="grow small muted">{q.name}</span>
            <span className="num small">{q.price === undefined ? '—' : q.shipping && q.shipping > 0.004 ? `${Money.usd(q.price)} + ${Money.usd(q.shipping)} ship` : Money.usd(q.price)}</span>
          </div>
        ))}
        <div className="tiny faint">{report.conditionNote ?? 'Lowest live TCGPlayer listing. Shipping is separate from the card price.'}</div>
      </div>
      <div className="card col" style={{ gap: 8 }}>
        <Eyebrow>Slabs</Eyebrow>
        <div className="row">{SLAB_FILTERS.map((f) => <button key={f} className={`chip ${slab === f ? 'on' : ''}`} onClick={() => { sound.play('select'); setSlab(f) }}>{f}</button>)}</div>
        <div className="tiny faint">{caption}</div>
      </div>
      <div className="card col" style={{ gap: 8 }}>
        <Eyebrow>Last solds</Eyebrow>
        {needsSignIn && (
          <>
            <button className="btn gold" style={{ alignSelf: 'flex-start' }} onClick={async () => {
              const sales = await ebaySignIn(kw)
              setEbay(sales)
              setNeedsSignIn(!sales.length)
            }}>Sign in to eBay</button>
            <div className="caption">eBay asks you to sign in before it will show sold listings, including PSA 10s. A window opens so you can sign in once.</div>
          </>
        )}
        {!shown.length && (loading || ebayLoading) ? <div className="row small faint"><Spinner size={12} /> Loading sold listings…</div> : !shown.length ? (
          !needsSignIn && <div className="small muted">{empty}</div>
        ) : shown.map((sale) => <SoldRow key={sale.id} sale={sale} />)}
        {shown.length > 0 && (ebayLoading ? <div className="row small faint"><Spinner size={12} /> Loading more solds…</div> : (visible.length > limit || !exhausted) && <button className="link gold" style={{ alignSelf: 'flex-start' }} onClick={more}>Show more solds</button>)}
      </div>
    </div>
  )
}

function SoldRow({ sale }: { sale: AuctionSale }) {
  return (
    <button className="plain-button hover-row row" style={{ padding: 6 }} onClick={() => sale.url && bridge.openExternal(sale.url)} title={sale.title}>
      <div style={{ width: 40, height: 40, borderRadius: 6, overflow: 'hidden', flex: 'none', background: 'var(--surface2)' }}>{sale.imageURL && <img src={sale.imageURL} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}</div>
      <div className="grow">
        <div className="small clamp2" style={{ fontWeight: 500 }}>{sale.title}</div>
        <div className="tiny faint">{sale.source} · {sale.saleType}{sale.date ? ` · ${shortDate(new Date(sale.date))}` : ''}</div>
      </div>
      <div style={{ textAlign: 'right' }}>
        <div className="num" style={{ fontWeight: 700 }}>{sale.price > 0 ? Money.usd(sale.price) : '—'}</div>
        {sale.grade !== 'Raw' && <span className="tag premium">{sale.grade}</span>}
      </div>
    </button>
  )
}
