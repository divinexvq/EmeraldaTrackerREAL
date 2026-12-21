import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, CheckCircle2, Circle, FolderPlus, MoreHorizontal, Plus, Search } from 'lucide-react'
import { priceHistory, sparkline, traceable } from '../engine/history'
import { conditionLabel, library } from '../engine/library'
import { ListPrice, PortfolioMath } from '../engine/math'
import { INVENTORY_SORTS, InventorySort, Lot, lotNumberLabel, VariantName } from '../engine/models'
import { session } from '../engine/session'
import { Money, settings } from '../engine/settings'
import { sound } from '../engine/sound'
import { plural } from '../engine/util'
import { CardThumb, EmptyState, GainText, Menu, Modal, Sparkline, Stepper, useStores } from './common'
import { SellBundleSheet } from './Sheets'
import { PriceLabelSheet } from './Labels'
import { lotFields, lotSKU } from '../engine/labelstore'
import { listings } from '../engine/listings'

export function Inventory() {
  useStores(library, session, settings, priceHistory)
  const [selecting, setSelecting] = useState(false)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [sellingBundle, setSellingBundle] = useState(false)
  const [labelLots, setLabelLots] = useState<Lot[] | null>(null)
  const [removingChosen, setRemovingChosen] = useState(false)
  const [dialog, setDialog] = useState<'create' | 'rename' | 'delete' | null>(null)
  const [name, setName] = useState('')
  const [width, setWidth] = useState(1200)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!ref.current) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])

  const cardKey = [...new Set(library.lots.map((l) => l.cardID))].sort().join(',')
  useEffect(() => {
    priceHistory.loadMany(library.lots.filter(traceable).map((l) => l.cardID), 'month', 3)
  }, [cardKey])
  const conditionKey = library.lots.map((l) => `${l.id}:${l.condition ?? 'NM'}`).join('|')
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const pending = [...new Set(library.lots.filter((l) => (l.marketPrice ?? 0) <= 0).map((l) => l.cardID))]
      for (const id of pending) {
        if (cancelled) return
        await session.ensureCard(id)
        await new Promise((r) => setTimeout(r, 80))
      }
      if (pending.length) library.captureSnapshot()
    })()
    return () => { cancelled = true }
  }, [conditionKey])

  const showsTrend = width >= 1010
  const showsList = width >= 1010
  const showsPaid = width >= 850
  const showsGain = width >= 720

  const query = session.inventoryQuery.trim().toLowerCase()
  let rows = library.lots
  if (session.collectionFilter !== 'all') rows = rows.filter((l) => l.collectionID === session.collectionFilter)
  if (query) rows = rows.filter((l) => [l.name, l.setName, l.number, VariantName.display(l.variant), library.collectionName(l.collectionID), lotSKU(l)].some((t) => t.toLowerCase().includes(query)))
  rows = PortfolioMath.sorted(rows, session.inventorySort, session.price)
  const units = rows.reduce((s, l) => s + l.quantity, 0)
  const visible = new Set(rows.map((r) => r.id))
  const allSelected = visible.size > 0 && [...visible].every((id) => chosen.has(id))
  const selected = library.collections.find((c) => c.id === session.collectionFilter)

  const subtitle = (lot: Lot) => {
    const parts = [lot.setName, lotNumberLabel(lot), VariantName.display(lot.variant)]
    if (library.collections.length > 1) parts.unshift(library.collectionName(lot.collectionID))
    if (lot.grade) parts.push(lot.grade)
    else if (lot.priceOverride !== undefined) parts.push('Manual price')
    const label = !lot.grade ? conditionLabel(lot) : undefined
    if (label) parts.push(label)
    return parts.join(' · ')
  }

  return (
    <div className="screen" ref={ref} style={{ display: 'flex', flexDirection: 'column' }}>
      <div className="col" style={{ padding: '44px 28px 12px', gap: 14 }}>
        <div className="row base spread wrap">
          <div>
            <h1 className="h1">Inventory</h1>
            <div className="sub num">{units} on hand · {rows.length} {plural(rows.length, 'lot', 'lots')} · {Money.usd(rows.reduce((s, l) => s + PortfolioMath.value(l, session.price(l)), 0))}</div>
          </div>
          <div className="row wrap">
            {session.tradeOpen ? (
              <button className="btn gold no-drag" onClick={() => session.go('research')}>Choose cards to take</button>
            ) : selecting ? (
              <>
                <span className="small muted">{chosen.size} selected</span>
                <button className="btn small no-drag" disabled={!rows.length} onClick={() => setChosen(allSelected ? new Set([...chosen].filter((id) => !visible.has(id))) : new Set([...chosen, ...visible]))}>{allSelected ? 'Deselect' : 'Select all'}</button>
                <button className="btn small no-drag" onClick={() => { setSelecting(false); setChosen(new Set()) }}>Cancel</button>
                <button className="btn small no-drag" disabled={!chosen.size} onClick={() => setLabelLots(library.lots.filter((l) => chosen.has(l.id)))}>Labels</button>
                <button className="btn small no-drag" disabled={!chosen.size} onClick={() => {
                  const lots = library.lots.filter((l) => chosen.has(l.id))
                  for (const lot of lots) listings.addLot(lot, session.price(lot))
                  sound.play('coin')
                  session.showBanner(`Added ${lots.length} ${plural(lots.length, 'card', 'cards')} to the eBay list.`, false, 'coin')
                }}>List on eBay</button>
                <button className="btn small danger no-drag" disabled={!chosen.size} onClick={() => setRemovingChosen(true)}>Remove</button>
                <button className="btn small gold no-drag" disabled={chosen.size < 2} onClick={() => setSellingBundle(true)}>Sell as bundle</button>
              </>
            ) : (
              <>
                <button className="btn no-drag" onClick={() => { sound.play('tap'); setSelecting(true) }}>Select</button>
                <button className="btn no-drag" onClick={() => { sound.play('whoosh'); session.openTrade() }}><ArrowLeftRight size={14} /> Take trade</button>
                <button className="btn gold no-drag" onClick={() => session.go('research')}><Plus size={14} /> Add cards</button>
              </>
            )}
          </div>
        </div>
        <div className="row wrap" style={{ gap: 10 }}>
          <div className="field grow" style={{ minWidth: 220 }}>
            <Search size={14} className="faint" />
            <input placeholder="Filter inventory" value={session.inventoryQuery} onChange={(e) => session.set('inventoryQuery', e.target.value)} />
          </div>
          <select className="select no-drag" value={session.collectionFilter} onChange={(e) => { sound.play('select'); session.set('collectionFilter', e.target.value) }}>
            <option value="all">All collections</option>
            {library.collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select className="select no-drag" value={session.inventorySort} onChange={(e) => { sound.play('select'); session.set('inventorySort', e.target.value as InventorySort) }}>
            {INVENTORY_SORTS.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
          <span title="Listing prices start this far above the market price, in the currency you are viewing. At $5 and under they step up to $1, $1.50, $2.50, $3.50, $4.50, or $5. Up to $50 they round to the nearest dollar. Over $50 they round to the nearest $5. A price you type on a card replaces it.">
            <Stepper value={settings.listMarkup} min={0} max={100} step={5} onChange={(v) => settings.setPercent('listMarkup', v)} label={<span className="small" style={{ fontWeight: 600 }}>List +{Math.round(settings.listMarkup)}%</span>} />
          </span>
          <Menu trigger={<FolderPlus size={15} />} title="Collections">
            {(close) => (
              <>
                <button onClick={() => { close(); setName(''); setDialog('create') }}>New collection…</button>
                {selected && <button onClick={() => { close(); setName(selected.name); setDialog('rename') }}>Rename {selected.name}…</button>}
                {selected && library.collections.length > 1 && <button className="danger" onClick={() => { close(); setDialog('delete') }}>Delete {selected.name}</button>}
              </>
            )}
          </Menu>
        </div>
        {session.tradeOpen && <div className="caption">Click a card to give it in this trade. Click it again to take it off. Switch to Research and choose Take this for the cards you are receiving.</div>}
        {selecting && !session.tradeOpen && <div className="caption">Select the cards in the bundle. Each card’s sale price is its share of the TCGPlayer market value, multiplied by what you sold the bundle for.</div>}
      </div>

      {!library.lots.length ? (
        <EmptyState title="No cards yet" message="Research a card and add it to a collection. Each purchase stays as its own lot, so a sale uses the cost of that lot." button="Research cards" onClick={() => session.go('research')} />
      ) : !rows.length ? (
        <div className="small faint" style={{ padding: '30px 28px' }}>Nothing in inventory matches this filter.</div>
      ) : (
        <>
          <div className="list-head">
            <span className="grow">Card</span>
            <span style={{ width: 40, textAlign: 'right' }}>Qty</span>
            {showsPaid && <span style={{ width: 84, textAlign: 'right' }}>Paid</span>}
            <span style={{ width: 84, textAlign: 'right' }}>Market</span>
            {showsTrend && <span style={{ width: 64, textAlign: 'center' }}>30D</span>}
            {showsList && <span style={{ width: 76, textAlign: 'right' }}>List</span>}
            <span style={{ width: 92, textAlign: 'right' }}>Value</span>
            {showsGain && <span style={{ width: 92, textAlign: 'right' }}>Gain</span>}
            <span style={{ width: 84 }} />
          </div>
          <div style={{ paddingBottom: 24 }}>
            {rows.map((lot) => {
              const q = session.price(lot)
              const market = PortfolioMath.unitMarket(lot, q)
              const giving = session.tradeOffers.some((o) => o.id === lot.id)
              const isChosen = chosen.has(lot.id)
              const on = session.tradeOpen ? giving : session.selectedLotID === lot.id
              const list = ListPrice.displayAmount(lot.listPrice, market)
              return (
                <div
                  key={lot.id}
                  className={`lot-row ${on ? 'on' : ''} ${isChosen ? 'chosen' : ''}`}
                  onClick={() => {
                    if (session.tradeOpen) { sound.play('select'); session.toggleTradeOffer(lot); return }
                    if (selecting) { const next = new Set(chosen); next.has(lot.id) ? next.delete(lot.id) : next.add(lot.id); setChosen(next); sound.play('tap'); return }
                    if (session.selectedLotID !== lot.id) sound.play('select')
                    session.set('selectedLotID', session.selectedLotID === lot.id ? undefined : lot.id)
                  }}
                >
                  <div className="row grow" style={{ gap: 10 }}>
                    {(session.tradeOpen || selecting) && ((session.tradeOpen ? giving : isChosen) ? <CheckCircle2 size={17} color="var(--gold)" /> : <Circle size={17} className="faint" />)}
                    <CardThumb src={lot.imageSmall} width={36} grade={lot.grade} />
                    <div className="grow">
                      <div className="ellipsis" style={{ fontWeight: 600 }}>{lot.name}</div>
                      <div className="tiny faint ellipsis">{subtitle(lot)}</div>
                    </div>
                  </div>
                  <span className="r" style={{ width: 40 }}>{lot.quantity}</span>
                  {showsPaid && <span className="r muted" style={{ width: 84 }}>{Money.usd(lot.averageCost)}</span>}
                  <span className="r" style={{ width: 84 }}>{market !== undefined ? Money.usd(market) : '—'}</span>
                  {showsTrend && <span style={{ width: 64, display: 'flex', justifyContent: 'center' }}><Sparkline values={sparkline(lot, priceHistory.cached(lot.cardID, 'month'))} /></span>}
                  {showsList && <span className="r gold" style={{ width: 76 }}>{list !== undefined ? ListPrice.format(list) : '—'}</span>}
                  <span className="r" style={{ width: 92, fontWeight: 600 }}>{Money.usd(PortfolioMath.value(lot, q))}</span>
                  {showsGain && <span className="r" style={{ width: 92 }}><GainText amount={PortfolioMath.gainAmount(lot, q)} ratio={PortfolioMath.gainRatio(lot, q)} /></span>}
                  {session.tradeOpen ? (
                    <span className="row-actions small" style={{ color: giving ? 'var(--gold)' : 'var(--muted)', fontWeight: 600 }}>{giving ? 'Giving' : 'Give this'}</span>
                  ) : (
                    <div className="row-actions" onClick={(e) => e.stopPropagation()}>
                      <button className="sell-btn no-drag" onClick={() => { sound.play('press'); session.set('sellLotID', lot.id) }}>Sell</button>
                      <Menu trigger={<MoreHorizontal size={15} />} title="More. Remove without selling does not count as a sale.">
                        {(close) => (
                          <>
                            <button onClick={() => { close(); session.set('sellLotID', lot.id) }}>Sell…</button>
                            <button onClick={() => { close(); setLabelLots([lot]) }}>Print label (price / SKU)…</button>
                            <button onClick={() => { close(); listings.addLot(lot, session.price(lot)); sound.play('coin'); session.showBanner('Added to the eBay list.', false, 'coin') }}>List on eBay</button>
                            <button className="danger" onClick={() => { close(); session.set('removeLotID', lot.id) }}>Remove without selling</button>
                          </>
                        )}
                      </Menu>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}

      {(dialog === 'create' || dialog === 'rename') && (
        <Modal onClose={() => setDialog(null)}>
          <h2>{dialog === 'create' ? 'New collection' : 'Rename collection'}</h2>
          {dialog === 'rename' && <div className="caption">Lots in this collection keep their place.</div>}
          <div className="field"><input autoFocus placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (document.getElementById('collection-ok') as HTMLButtonElement)?.click()} /></div>
          <div className="row spread">
            <button className="btn" onClick={() => setDialog(null)}>Cancel</button>
            <button id="collection-ok" className="btn gold" disabled={!name.trim()} onClick={() => {
              if (dialog === 'create') {
                const id = library.createCollection(name)
                if (id) session.set('collectionFilter', id)
              } else if (selected) library.renameCollection(selected.id, name)
              sound.play('success')
              setDialog(null)
            }}>{dialog === 'create' ? 'Create' : 'Rename'}</button>
          </div>
        </Modal>
      )}
      {dialog === 'delete' && selected && (
        <Modal onClose={() => setDialog(null)}>
          <h2>Delete {selected.name}?</h2>
          <div className="caption">Cards in this collection are removed from inventory. This is not a sale. Sales history stays as it is.</div>
          <div className="row spread">
            <button className="btn" onClick={() => setDialog(null)}>Cancel</button>
            <button className="btn danger" onClick={() => {
              library.deleteCollection(selected.id)
              session.update((s) => {
                s.collectionFilter = 'all'
                if (s.selectedLotID && !library.lots.some((l) => l.id === s.selectedLotID)) s.selectedLotID = undefined
              })
              setChosen(new Set([...chosen].filter((id) => library.lots.some((l) => l.id === id))))
              setDialog(null)
            }}>Delete collection</button>
          </div>
        </Modal>
      )}
      {removingChosen && (() => {
        const lots = library.lots.filter((l) => chosen.has(l.id))
        const units = lots.reduce((n, l) => n + l.quantity, 0)
        return (
          <Modal onClose={() => setRemovingChosen(false)}>
            <h2>Remove {units} {plural(units, 'card', 'cards')} without selling?</h2>
            <div className="caption">{lots.length} {plural(lots.length, 'lot', 'lots')} will be taken out of your inventory. No sales are recorded, so they won’t count towards revenue or profit. Use this for cards that were lost, given away or added by mistake.</div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setRemovingChosen(false)}>Cancel</button>
              <button className="btn danger" onClick={() => {
                const message = library.removeLots([...chosen])
                setRemovingChosen(false)
                setChosen(new Set())
                setSelecting(false)
                if (message) { sound.play('whoosh'); session.showBanner(message) }
              }}>Remove {units}</button>
            </div>
          </Modal>
        )
      })()}
      {labelLots && <PriceLabelSheet allowSku items={labelLots.map((l) => ({ title: `${l.name} · ${l.setName}`, fields: lotFields(l, session.price(l)), copies: 1 }))} onClose={() => setLabelLots(null)} />}
      {sellingBundle && <SellBundleSheet lotIDs={[...chosen]} onClose={() => setSellingBundle(false)} onDone={() => { setChosen(new Set()); setSelecting(false); setSellingBundle(false) }} />}
    </div>
  )
}
