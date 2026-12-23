import { useEffect, useState } from 'react'
import { library } from '../engine/library'
import { bundleCosts, percentOf } from '../engine/math'
import { cardSubtitle, conditionPrice, priceMap, resolveCondition, resolveGrade, SLAB_GRADES, SlabGrade, VariantName, CardCondition, NEAR_MINT, storedCondition } from '../engine/models'
import { BundleLine, publishedMarket, session, TradeLine, TradeOffer } from '../engine/session'
import { cardFields, labels, lotFields } from '../engine/labelstore'
import { ChangeLineCard } from './ChangeCard'
import { linkScan } from '../engine/listings'
import { Money, settings } from '../engine/settings'
import { sound } from '../engine/sound'
import { isoDate } from '../engine/util'
import { CardThumb, ConditionChooser, MoneyField, Select, Stepper, Toggle, useStores } from './common'
import { Printer } from 'lucide-react'

function printingLabel(key: string, card: TradeLine['card']) {
  const market = priceMap(card)[key]?.market
  return market && market > 0 ? `${VariantName.display(key)} · ${Money.usd(market)}` : VariantName.display(key)
}

function dateInput(value: string, onChange: (iso: string) => void) {
  const local = value.slice(0, 10)
  return <input type="date" className="money-input" style={{ width: 150, textAlign: 'left' }} value={local} onChange={(e) => e.target.value && onChange(isoDate(new Date(`${e.target.value}T12:00:00`)))} />
}

function Destination({ collectionID, setCollectionID, newName, setNewName, acquiredAt, setAcquiredAt, label = 'Acquired' }: any) {
  useStores(library)
  return (
    <div className="card col" style={{ gap: 10 }}>
      <div className="form-row"><label>Collection</label>
        <Select value={collectionID} onChange={setCollectionID} options={library.collections.map((c) => ({ id: c.id, title: c.name }))} />
      </div>
      <div className="field"><input placeholder="Or create a collection" value={newName} onChange={(e) => setNewName(e.target.value)} /></div>
      <div className="form-row"><label>{label}</label>{dateInput(acquiredAt, setAcquiredAt)}</div>
    </div>
  )
}

// MARK: Trade

export function TradeColumn() {
  useStores(library, session, settings)
  const [collectionID, setCollectionID] = useState(() => library.defaultCollectionID(session.collectionFilter))
  const [newName, setNewName] = useState('')
  const [acquiredAt, setAcquiredAt] = useState(isoDate())
  const percent = settings.tradePercent

  useEffect(() => {
    for (const l of session.tradeLines) session.ensureConditions(l.card.id, session.listingLanguage(l.card.id), l.variant)
  }, [session.tradeLines.map((l) => l.card.id + l.variant).join('|')])

  const offerBasis = (offer: TradeOffer) => {
    if (offer.estimate && offer.estimate > 0) return offer.estimate
    const lot = library.lots.find((l) => l.id === offer.id)
    if (!lot) return undefined
    if (lot.priceOverride && lot.priceOverride > 0) return lot.priceOverride
    if (lot.marketPrice && lot.marketPrice > 0) return lot.marketPrice
    return session.price(lot)?.market
  }
  const offerValid = (offer: TradeOffer) => {
    const lot = library.lots.find((l) => l.id === offer.id)
    return !!lot && offer.quantity > 0 && offer.quantity <= lot.quantity
  }
  const basis = (line: TradeLine) => {
    if (line.estimate && line.estimate > 0) return line.estimate
    const condition = resolveCondition(line.condition)
    return conditionPrice(publishedMarket(line.card, line.variant), condition, session.conditionListing(line.card.id, condition, line.variant))
  }
  const playedMarket = (line: TradeLine) => {
    const condition = resolveCondition(line.condition)
    if (condition === NEAR_MINT) return undefined
    if (line.estimate && line.estimate > 0) return line.estimate
    return session.conditionListing(line.card.id, condition, line.variant)
  }

  const incomingReady = session.tradeLines.length > 0 && session.tradeLines.every((l) => basis(l) !== undefined)
  const outgoingReady = session.tradeOffers.length > 0 && session.tradeOffers.every((o) => offerBasis(o) !== undefined && offerValid(o))
  const incomingTotal = session.tradeLines.reduce((s, l) => { const m = basis(l); return m === undefined ? s : s + percentOf(m, percent) * l.quantity }, 0)
  const outgoingTotal = session.tradeOffers.reduce((s, o) => { const m = offerBasis(o); return m === undefined ? s : s + m * o.quantity }, 0)

  const save = () => {
    let destination = library.defaultCollectionID(collectionID) // it may have been deleted since
    if (newName.trim()) destination = library.createCollection(newName) ?? destination
    const lines = session.tradeLines.map((line) => ({ card: line.card, variant: line.variant, quantity: line.quantity, unitCost: percentOf(basis(line)!, percent), condition: line.condition, market: playedMarket(line) }))
    const outgoing = session.tradeOffers.map((o) => ({ id: o.id, quantity: o.quantity, unitPrice: offerBasis(o)! }))
    const message = library.addTrade(lines, outgoing, destination, acquiredAt, percent)
    if (!message) return
    session.closeTrade()
    session.go('inventory')
    session.showBanner(message, false, 'success')
  }

  return (
    <div className="column" style={{ display: 'flex', flexDirection: 'column' }}>
      <div className="col" style={{ padding: '42px 16px 16px', gap: 14, flex: 1, overflow: 'auto' }}>
        <div>
          <div style={{ font: '600 20px var(--display)' }}>Take trade</div>
          <div className="caption" style={{ marginTop: 4 }}>Select cards to give in Inventory and cards to take in Research. Each side is valued at your trade percentage of market. The cards you give leave inventory at that value, and their profit is what you make on them.</div>
        </div>
        <Stepper value={percent} min={0} max={150} step={5} onChange={(v) => settings.setPercent('tradePercent', v)} label={<span style={{ fontWeight: 600 }}>Take at {Math.round(percent)}%</span>} />
        <div className="card col" style={{ gap: 6 }}>
          <div className="stat"><span>Giving</span><span className="num" style={{ fontWeight: 600 }}>{session.tradeOffers.length ? Money.usd(outgoingTotal) : '—'}</span></div>
          <div className="stat"><span>Receiving</span><span className="num gold" style={{ fontWeight: 600 }}>{session.tradeLines.length ? Money.usd(incomingTotal) : '—'}</span></div>
        </div>
        <div className="eyebrow">From your collection</div>
        {!session.tradeOffers.length && <div className="caption">Select cards in Inventory. Choose Give this on a row.</div>}
        {session.tradeOffers.map((offer) => {
          const lot = library.lots.find((l) => l.id === offer.id)
          if (!lot) return null
          const automatic = lot.priceOverride ?? lot.marketPrice ?? session.price(lot)?.market
          const value = offerBasis(offer)
          return (
            <div key={offer.id} className="card col" style={{ gap: 8, padding: 12 }}>
              <div className="row top">
                <CardThumb src={lot.imageSmall} width={36} grade={lot.grade} />
                <div className="grow"><div style={{ fontWeight: 600 }} className="clamp2">{lot.name}</div><div className="tiny faint">Paid {Money.usd(lot.averageCost)} each · {lot.quantity} on hand</div></div>
                <button className="link" onClick={() => session.toggleTradeOffer(lot)}>Remove</button>
              </div>
              <div className="row spread">
                <Stepper value={offer.quantity} max={Math.max(lot.quantity, 1)} onChange={(q) => session.updateTradeOffer(offer.id, (o) => ({ ...o, quantity: Math.min(Math.max(q, 1), lot.quantity) }))} label={<span className="small">Qty {offer.quantity}</span>} />
                <span className="small num">{value !== undefined ? `Away at ${Money.usd(value * offer.quantity)}` : 'Away at —'}</span>
              </div>
              <div className="form-row"><label>{automatic === undefined ? 'Market' : 'Market override'}</label>
                <MoneyField usd={value ?? 0} onChange={(v) => session.updateTradeOffer(offer.id, (o) => ({ ...o, estimate: automatic !== undefined && Math.abs(v - automatic) < 0.02 ? undefined : v > 0 ? v : undefined }))} />
              </div>
            </div>
          )
        })}
        <div className="eyebrow">Receiving</div>
        {!session.tradeLines.length && <div className="caption">Select cards in Research. Choose Take this on a result.</div>}
        {session.tradeLines.map((line) => {
          const keys = VariantName.sorted(Object.keys(priceMap(line.card)))
          const choices = keys.length ? keys : ['normal']
          const market = basis(line)
          return (
            <div key={line.id} className="card col" style={{ gap: 8, padding: 12 }}>
              <div className="row top">
                <CardThumb src={line.card.images?.small} width={36} />
                <div className="grow"><div style={{ fontWeight: 600 }} className="clamp2">{line.card.name}</div><div className="tiny faint clamp2">{cardSubtitle(line.card)}</div></div>
                <button className="link" onClick={() => session.update((s) => { s.tradeLines = s.tradeLines.filter((l) => l.id !== line.id) })}>Remove</button>
              </div>
              {choices.length > 1 && <Select value={line.variant} onChange={(v) => session.updateTradeLine(line.id, (l) => ({ ...l, variant: v, estimate: (priceMap(l.card)[v]?.market ?? 0) > 0 ? undefined : l.estimate }))} options={choices.map((k) => ({ id: k, title: printingLabel(k, line.card) }))} />}
              <div className="row spread">
                <Stepper value={line.quantity} onChange={(q) => session.updateTradeLine(line.id, (l) => ({ ...l, quantity: q }))} label={<span className="small">Qty {line.quantity}</span>} />
                <div style={{ textAlign: 'right' }} className="small num">
                  <div className="faint">{market !== undefined ? `Market ${Money.usd(market)}` : 'No market'}</div>
                  <div className="gold" style={{ fontWeight: 600 }}>{market !== undefined ? `In at ${Money.usd(percentOf(market, percent) * line.quantity)}` : 'In at —'}</div>
                </div>
              </div>
              <ConditionChooser value={resolveCondition(line.condition)} onChange={(c) => session.updateTradeLine(line.id, (l) => ({ ...l, condition: storedCondition(c) }))} />
              <div className="form-row"><label>{publishedMarket(line.card, line.variant) === undefined ? 'Market' : 'Market override'}</label>
                <MoneyField usd={market ?? 0} onChange={(v) => session.updateTradeLine(line.id, (l) => {
                  const condition = resolveCondition(l.condition)
                  const automatic = conditionPrice(publishedMarket(l.card, l.variant), condition, session.conditionListing(l.card.id, condition, l.variant))
                  return { ...l, estimate: automatic !== undefined && Math.abs(v - automatic) < 0.02 ? undefined : v > 0 ? v : undefined }
                })} />
              </div>
            </div>
          )
        })}
        {(session.tradeLines.some((l) => basis(l) === undefined) || session.tradeOffers.some((o) => offerBasis(o) === undefined)) && <div className="small premium">Type a market value for every card that has no saved price.</div>}
        <Destination collectionID={collectionID} setCollectionID={setCollectionID} newName={newName} setNewName={setNewName} acquiredAt={acquiredAt} setAcquiredAt={setAcquiredAt} />
        {library.activeShow && <div className="small gold">This trade is logged on {library.activeShow.name}.</div>}
      </div>
      <div className="row spread" style={{ padding: 16, borderTop: '1px solid var(--line)' }}>
        <button className="btn" onClick={() => { sound.play('whoosh'); session.closeTrade() }}>Cancel</button>
        <button className="btn gold" disabled={!(incomingReady && outgoingReady)} onClick={save}>Save trade</button>
      </div>
    </div>
  )
}

// MARK: Bundle

export function BundleColumn() {
  const [changing, setChanging] = useState<BundleLine>()
  const [printAfter, setPrintAfter] = useState(localStorage.getItem('Emeralda.bundlePrintAfter') === '1')
  useStores(library, session, settings)
  const [collectionID, setCollectionID] = useState(() => library.defaultCollectionID(session.collectionFilter))
  const [newName, setNewName] = useState('')
  const [acquiredAt, setAcquiredAt] = useState(isoDate())
  const percent = settings.bundlePercent

  useEffect(() => {
    for (const l of session.bundleLines) session.ensureConditions(l.card.id, session.listingLanguage(l.card.id), l.variant)
  }, [session.bundleLines.map((l) => l.card.id + l.variant).join('|')])

  const basis = (line: BundleLine) => {
    if (resolveGrade(line.grade) !== 'Raw') return line.estimate && line.estimate > 0 ? line.estimate : undefined
    if (line.estimate && line.estimate > 0) return line.estimate
    const condition = resolveCondition(line.condition)
    return conditionPrice(publishedMarket(line.card, line.variant), condition, session.conditionListing(line.card.id, condition, line.variant))
  }
  const marketTotal = session.bundleLines.reduce((s, l) => s + (basis(l) ?? 0) * l.quantity, 0)
  const suggested = percentOf(marketTotal, percent)
  const costs = bundleCosts(session.bundleLines.map((l) => ({ id: l.id, quantity: l.quantity, marketEach: basis(l), paidEach: l.paidEach })), percent, session.bundlePaidCustom ? session.bundlePaid : undefined)
  const { paid, shares: allocation } = costs
  const anySet = session.bundleLines.some((l) => l.paidEach !== undefined)
  const slabsPriced = session.bundleLines.every((l) => resolveGrade(l.grade) === 'Raw' || basis(l) !== undefined)
  const ready = !!allocation && slabsPriced && session.bundleLines.length > 0

  const save = () => {
    if (!allocation) return
    let destination = library.defaultCollectionID(collectionID) // it may have been deleted since
    if (newName.trim()) destination = library.createCollection(newName) ?? destination
    const lines = session.bundleLines.map((line) => {
      const share = allocation.find((a) => a.id === line.id)!
      const graded = resolveGrade(line.grade) !== 'Raw'
      const condition = resolveCondition(line.condition)
      return {
        card: line.card,
        variant: line.variant,
        quantity: line.quantity,
        unitCost: share.unitCost,
        condition: line.condition,
        grade: line.grade,
        market: graded ? basis(line) : condition !== NEAR_MINT ? (line.estimate ?? session.conditionListing(line.card.id, condition, line.variant)) : undefined
      }
    })
    const before = new Set(library.lots.map((l) => l.id))
    const message = library.addBundle(lines, destination, acquiredAt)
    if (!message) return
    const added = library.lots.filter((l) => !before.has(l.id))
    // Lots are added in the bundle's order: keep each scanned card's photos with its lot for eBay.
    session.bundleLines.forEach((line, i) => { if (added[i]) linkScan(added[i].id, line.scanKey, line.photoPaths) })
    // No published price (a rare 1st Edition, say): the market typed in the bundle is the card's price.
    session.bundleLines.forEach((line, i) => {
      if (added[i] && line.estimate && resolveGrade(line.grade) === 'Raw' && added[i].marketPrice === undefined) library.setOverride(added[i].id, line.estimate)
    })
    session.closeBundle()
    session.showBanner(message, false, 'coin')
    // The new cards now have SKUs: open the print window straight away if asked.
    if (printAfter) labels.ask(added.map((l) => ({ title: `${l.name} · ${l.setName}`, fields: lotFields(l, session.price(l)), copies: l.quantity })), true)
  }

  return (
    <div className="column" style={{ display: 'flex', flexDirection: 'column' }}>
      <div className="col" style={{ padding: '42px 16px 16px', gap: 14, flex: 1, overflow: 'auto' }}>
        <div>
          <div style={{ font: '600 20px var(--display)' }}>Bundle</div>
          <div className="caption" style={{ marginTop: 4 }}>Each card’s cost is its share of the bundle’s market, times what you pay, unless you type what it cost. That pay amount follows a percent of market until you type a bundle price, which then overrides the percent. For a PSA card, type its current market. TCGPlayer does not price slabs.</div>
        </div>
        <Stepper value={percent} min={0} max={150} step={5} onChange={(v) => settings.setPercent('bundlePercent', v)} label={<span style={{ fontWeight: 600 }}>Pay at {Math.round(percent)}% of market</span>} />
        <div className="card col" style={{ gap: 8 }}>
          <div className="form-row"><label>You pay</label><MoneyField usd={paid} onChange={(v) => session.update((s) => { s.bundlePaid = v; s.bundlePaidCustom = true })} /></div>
          {session.bundlePaidCustom && (
            <div className="row spread small">
              <span className="faint">Custom price overrides {Math.round(percent)}% ({suggested > 0 ? Money.usd(suggested) : '—'}).</span>
              <button className="link gold" onClick={() => session.update((s) => { s.bundlePaidCustom = false })}>Use percent</button>
            </div>
          )}
          {costs.problem === 'over' ? <div className="small down">The prices you typed for single cards add up to more than this. Raise the bundle price or lower theirs.</div>
            : anySet && <div className="tiny faint">Includes the cards you typed a price for. The others share the rest by market.</div>}
          <div className="stat"><span>Market value</span><span className="num" style={{ fontWeight: 600 }}>{Money.usd(marketTotal)}</span></div>
        </div>
        {!session.bundleLines.length && <div className="caption">Search for a card, or identify photos, then choose Add to bundle.</div>}
        {session.bundleLines.map((line) => {
          const keys = VariantName.sorted(Object.keys(priceMap(line.card)))
          const choices = keys.length ? keys : ['normal']
          const graded = resolveGrade(line.grade) !== 'Raw'
          const share = allocation?.find((a) => a.id === line.id)
          const market = basis(line)
          return (
            <div key={line.id} className="card col" style={{ gap: 8, padding: 12 }}>
              <div className="row top">
                <CardThumb src={line.card.images?.small} width={36} grade={line.grade} />
                <div className="grow"><div style={{ fontWeight: 600 }} className="clamp2">{line.card.name}</div><div className="tiny faint clamp2">{cardSubtitle(line.card)}</div></div>
                <div className="col" style={{ gap: 4, alignItems: 'flex-end', flex: 'none' }}>
                  <button className="link gold" title="Wrong card? Pick the right one" onClick={() => setChanging(line)}>Change card</button>
                  <button className="link" onClick={() => session.update((s) => { s.bundleLines = s.bundleLines.filter((l) => l.id !== line.id) })}>Remove</button>
                </div>
              </div>
              {choices.length > 1 && <Select value={line.variant} onChange={(v) => session.updateBundleLine(line.id, (l) => ({ ...l, variant: v, estimate: !graded && (priceMap(l.card)[v]?.market ?? 0) > 0 ? undefined : l.estimate }))} options={choices.map((k) => ({ id: k, title: printingLabel(k, line.card) }))} />}
              <div className="row spread">
                <Stepper value={line.quantity} onChange={(q) => session.updateBundleLine(line.id, (l) => ({ ...l, quantity: q }))} label={<span className="small">Qty {line.quantity}</span>} />
                <div style={{ textAlign: 'right' }} className="small num">
                  <div className="faint">{market !== undefined ? `Market ${Money.usd(market * line.quantity)}` : 'No market'}</div>
                  <div className="gold" style={{ fontWeight: 600 }}>{share ? `Paid ${Money.usd(share.lineCost)}` : 'Paid —'}</div>
                </div>
              </div>
              <div className="form-row"><label>Grade</label><Select value={resolveGrade(line.grade)} onChange={(g) => session.updateBundleLine(line.id, (l) => ({ ...l, grade: g === 'Raw' ? undefined : g, estimate: undefined }))} options={SLAB_GRADES.map((g) => ({ id: g, title: g }))} /></div>
              {!graded && <ConditionChooser value={resolveCondition(line.condition)} onChange={(c: CardCondition) => session.updateBundleLine(line.id, (l) => ({ ...l, condition: storedCondition(c) }))} />}
              <div className="form-row"><label>{graded ? 'Slab market' : publishedMarket(line.card, line.variant) === undefined ? 'Market' : 'Market override'}</label>
                <MoneyField usd={market ?? 0} onChange={(v) => session.updateBundleLine(line.id, (l) => ({ ...l, estimate: v > 0 ? v : undefined }))} />
              </div>
              {graded && <div className="tiny faint">Type this slab’s current market. Paid is its share of the bundle price, unless you type it.</div>}
              <div className="form-row"><label title="Type what this card cost. The others share the rest of the bundle price.">Paid each</label>
                <div className="row" style={{ gap: 8 }}>
                  {line.paidEach !== undefined && <button className="link gold" title="Go back to its share of the bundle price" onClick={() => session.updateBundleLine(line.id, (l) => ({ ...l, paidEach: undefined }))}>Use share</button>}
                  <MoneyField usd={line.paidEach ?? share?.unitCost ?? 0} onChange={(v) => session.updateBundleLine(line.id, (l) => ({ ...l, paidEach: v }))} />
                </div>
              </div>
            </div>
          )
        })}
        <Destination collectionID={collectionID} setCollectionID={setCollectionID} newName={newName} setNewName={setNewName} acquiredAt={acquiredAt} setAcquiredAt={setAcquiredAt} />
        {changing && <ChangeLineCard line={changing} onClose={() => setChanging(undefined)} />}
        {library.activeShow && <div className="small gold">This buy is logged on {library.activeShow.name}.</div>}
      </div>
      <div className="row spread" style={{ padding: 16, borderTop: '1px solid var(--line)' }}>
        <button className="btn" onClick={() => { sound.play('whoosh'); session.closeBundle() }}>Cancel</button>
        <button className="btn" disabled={!session.bundleLines.length} title="Price labels for the cards in this bundle (SKU labels need the cards saved first)" onClick={() => labels.ask(session.bundleLines.map((l) => ({ title: `${l.card.name} · ${l.card.set.name}`, fields: cardFields(l.card, l.variant), copies: l.quantity })), false)}><Printer size={13} /> Labels</button>
        <button className="btn gold" disabled={!ready} onClick={save}>Save bundle</button>
      </div>
      <label className="row small" style={{ padding: '0 16px 14px', gap: 8 }}>
        <Toggle on={printAfter} onChange={(v) => { setPrintAfter(v); localStorage.setItem('Emeralda.bundlePrintAfter', v ? '1' : '0') }} />
        <span className="muted">Print labels (price or SKU) when saved</span>
      </label>
    </div>
  )
}

export type { SlabGrade }
