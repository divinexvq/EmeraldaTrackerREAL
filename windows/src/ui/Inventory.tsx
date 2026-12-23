import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, CheckCircle2, Circle, FolderPlus, MoreHorizontal, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { priceHistory, sparkline, traceable } from '../engine/history'
import { conditionLabel, library } from '../engine/library'
import { allocate, ListPrice, percentOf, PortfolioMath } from '../engine/math'
import { CardCondition, INVENTORY_SORTS, resolveCondition, resolveGrade, InventorySort, Lot, lotNumberLabel, VariantName } from '../engine/models'
import { session } from '../engine/session'
import { Money, settings } from '../engine/settings'
import { sound } from '../engine/sound'
import { plural } from '../engine/util'
import { CardThumb, ConditionChooser, EmptyState, GainText, Menu, Modal, Select, SlidingPills, Sparkline, Stepper, useStores } from './common'
import { ChangeLotCard } from './ChangeCard'
import { SellBundleSheet } from './Sheets'
import { PriceLabelSheet } from './Labels'
import { lotFields, lotSKU } from '../engine/labelstore'
import { listings } from '../engine/listings'

export function Inventory() {
  useStores(library, session, settings, priceHistory, listings)
  const [listing, setListing] = useState<'all' | 'unlisted' | 'listed'>('all')
  const [askedBefore, setAskedBefore] = useState(localStorage.getItem('Emeralda.listedAsked') === '1')
  const [selecting, setSelecting] = useState(false)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [sellingBundle, setSellingBundle] = useState(false)
  const [labelLots, setLabelLots] = useState<Lot[] | null>(null)
  const [removingChosen, setRemovingChosen] = useState(false)
  const [managing, setManaging] = useState(false)
  const [moving, setMoving] = useState<string[] | null>(null)
  const [changing, setChanging] = useState<Lot | null>(null)
  const [conditioning, setConditioning] = useState(false)
  const [paying, setPaying] = useState<string[] | null>(null)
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
  if (listing !== 'all') rows = rows.filter((l) => !!l.listedAt === (listing === 'listed'))
  if (query) rows = rows.filter((l) => [l.name, l.setName, l.number, VariantName.display(l.variant), library.collectionName(l.collectionID), lotSKU(l)].some((t) => t.toLowerCase().includes(query)))
  rows = PortfolioMath.sorted(rows, session.inventorySort, session.price)
  const units = rows.reduce((s, l) => s + l.quantity, 0)
  const visible = new Set(rows.map((r) => r.id))
  const unlisted = rows.filter((l) => !l.listedAt)
  const chosenListed = chosen.size > 0 && library.lots.every((l) => !chosen.has(l.id) || !!l.listedAt)
  const onList = new Set(listings.waiting.map((d) => d.lotID))
  // Before statuses existed, only an eBay export put photo links on a card.
  const exportedBefore = askedBefore ? [] : library.lots.filter((l) => !l.listedAt && l.photos?.length)
  const answered = () => { localStorage.setItem('Emeralda.listedAsked', '1'); setAskedBefore(true) }
  const allSelected = visible.size > 0 && [...visible].every((id) => chosen.has(id))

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
                <button className="btn small no-drag" disabled={!unlisted.length} title="Every card shown here that isn’t on eBay yet" onClick={() => { sound.play('select'); setChosen(new Set(unlisted.map((l) => l.id))) }}>Select unlisted ({unlisted.length})</button>
                <button className="btn small no-drag" onClick={() => { setSelecting(false); setChosen(new Set()) }}>Cancel</button>
                <button className="btn small no-drag" disabled={!chosen.size} onClick={() => setLabelLots(library.lots.filter((l) => chosen.has(l.id)))}>Labels</button>
                <button className="btn small no-drag" disabled={!chosen.size} onClick={() => {
                  session.showBanner(listings.listLots(library.lots.filter((l) => chosen.has(l.id)), session.price), false, 'coin')
                }}>List on eBay</button>
                <button className="btn small no-drag" disabled={!chosen.size} onClick={() => setMoving([...chosen])}>Move to…</button>
                <button className="btn small no-drag" disabled={!chosen.size} onClick={() => setPaying([...chosen])}>Price paid…</button>
                <button className="btn small no-drag" disabled={!chosen.size} onClick={() => setConditioning(true)}>Condition…</button>
                <button className="btn small no-drag" disabled={!chosen.size} title="Only changes the status here, not eBay itself" onClick={() => {
                  const changed = listings.markListed([...chosen], !chosenListed)
                  session.showBanner(`${changed} marked ${chosenListed ? 'unlisted' : 'listed'}.`, false, 'success')
                }}>Mark {chosenListed ? 'unlisted' : 'listed'}</button>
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
          <Select value={listing} onChange={setListing} title="eBay status" options={[{ id: 'all', title: 'Listed & unlisted' }, { id: 'unlisted', title: 'Unlisted' }, { id: 'listed', title: 'Listed' }]} />
          <select className="select no-drag" value={session.inventorySort} onChange={(e) => { sound.play('select'); session.set('inventorySort', e.target.value as InventorySort) }}>
            {INVENTORY_SORTS.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
          <span title="Listing prices start this far above the market price, in the currency you are viewing. At $5 and under they step up to $1, $1.50, $2.50, $3.50, $4.50, or $5. Up to $50 they round to the nearest dollar. Over $50 they round to the nearest $5. A price you type on a card replaces it.">
            <Stepper value={settings.listMarkup} min={0} max={100} step={5} onChange={(v) => settings.setPercent('listMarkup', v)} label={<span className="small" style={{ fontWeight: 600 }}>List +{Math.round(settings.listMarkup)}%</span>} />
          </span>
          <button className="btn no-drag" onClick={() => { sound.play('tap'); setManaging(true) }}><FolderPlus size={14} /> Collections</button>
        </div>
        {exportedBefore.length > 0 && !session.tradeOpen && (
          <div className="card row wrap" style={{ gap: 10, padding: '10px 14px' }}>
            <span className="small grow">{exportedBefore.length} {plural(exportedBefore.length, 'card was', 'cards were')} in an eBay CSV you exported earlier. Mark {exportedBefore.length === 1 ? 'it' : 'them'} as listed, so {exportedBefore.length === 1 ? 'it isn’t' : 'they aren’t'} listed twice?</span>
            <button className="btn small no-drag" onClick={answered}>No, leave unlisted</button>
            <button className="btn small gold no-drag" onClick={() => { listings.markListed(exportedBefore.map((l) => l.id), true); sound.play('success'); answered() }}>Mark {exportedBefore.length} listed</button>
          </div>
        )}
        {session.tradeOpen && <div className="caption">Click a card to give it in this trade. Click it again to take it off. Switch to Research and choose Take this for the cards you are receiving.</div>}
        {selecting && !session.tradeOpen && <div className="caption">Select cards to label, list, move or remove. Sell as bundle: each card’s sale price is its share of the TCGPlayer market value, multiplied by what you sold the bundle for.</div>}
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
                      <div className="row" style={{ gap: 7, minWidth: 0 }}>
                        <span className="ellipsis" style={{ fontWeight: 600 }}>{lot.name}</span>
                        <span className={`tag ${lot.listedAt ? 'gold' : ''}`} style={{ flex: 'none' }} title={lot.listedAt ? `Listed ${new Date(lot.listedAt).toLocaleDateString()}` : onList.has(lot.id) ? 'On the eBay list, waiting to be exported' : 'Not on eBay yet'}>{lot.listedAt ? 'Listed' : onList.has(lot.id) ? 'Waiting to export' : 'Unlisted'}</span>
                      </div>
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
                            <button onClick={() => { close(); setChanging(lot) }}>Change card…</button>
                            <button onClick={() => { close(); setMoving([lot.id]) }}>Move to collection…</button>
                            <button onClick={() => { close(); setPaying([lot.id]) }}>Change price paid…</button>
                            {library.bundleMates(lot.id).length > 1 && <button onClick={() => { close(); setSelecting(true); setChosen(new Set(library.bundleMates(lot.id).map((l) => l.id))) }}>Select its whole bundle ({library.bundleMates(lot.id).length})</button>}
                            <button onClick={() => { close(); setLabelLots([lot]) }}>Print label (price / SKU)…</button>
                            <button onClick={() => { close(); session.showBanner(listings.listLots([lot], session.price), false, 'coin') }}>List on eBay</button>
                            <button onClick={() => { close(); listings.markListed([lot.id], !lot.listedAt); sound.play('select') }}>Mark as {lot.listedAt ? 'unlisted' : 'listed'}</button>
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

      {managing && <CollectionsSheet onClose={() => {
        setManaging(false)
        // Whatever was deleted can't stay selected.
        const left = new Set(library.lots.map((l) => l.id))
        setChosen(new Set([...chosen].filter((id) => left.has(id))))
      }} />}
      {moving && <MoveSheet lotIDs={moving} onClose={() => setMoving(null)} onDone={() => { setMoving(null); setChosen(new Set()); setSelecting(false) }} />}
      {conditioning && <ConditionSheet lotIDs={[...chosen]} onClose={() => setConditioning(false)} onDone={() => { setConditioning(false); setChosen(new Set()); setSelecting(false) }} />}
      {paying && <PaidSheet lotIDs={paying} onClose={() => setPaying(null)} onDone={() => { setPaying(null); setChosen(new Set()); setSelecting(false) }} />}
      {changing && <ChangeLotCard lot={changing} onClose={() => setChanging(null)} />}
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

/** Moves cards to another collection, or a new one. */
function MoveSheet({ lotIDs, onClose, onDone }: { lotIDs: string[]; onClose: () => void; onDone: () => void }) {
  useStores(library)
  const lots = library.lots.filter((l) => lotIDs.includes(l.id))
  const units = lots.reduce((n, l) => n + l.quantity, 0)
  const from = new Set(lots.map((l) => l.collectionID))
  // Somewhere they aren't all in already.
  const places = library.collections.filter((c) => from.size > 1 || !from.has(c.id))
  const [target, setTarget] = useState(places[0]?.id ?? '')
  const [name, setName] = useState('')
  const move = () => {
    const id = name.trim() ? library.createCollection(name) : target
    const message = id ? library.moveLots(lotIDs, id) : undefined
    if (!message) return
    sound.play('success')
    session.showBanner(message, false, 'success')
    onDone()
  }
  return (
    <Modal onClose={onClose}>
      <h2>Move {units} {plural(units, 'card', 'cards')}</h2>
      <div className="caption">Now in {[...from].map((id) => library.collectionName(id)).join(', ')}. Only the collection changes: SKUs, costs, photos and prices stay. Past sales keep the collection they were sold from.</div>
      {places.length > 0 && <div className="form-row"><label>Move to</label><Select value={target} onChange={setTarget} options={places.map((c) => ({ id: c.id, title: c.name }))} /></div>}
      <div className="field"><input autoFocus={!places.length} placeholder={places.length ? 'Or type a new collection' : 'New collection'} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && move()} /></div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn gold" disabled={!name.trim() && !target} onClick={move}>Move</button>
      </div>
    </Modal>
  )
}

/** Make, rename and delete collections. */
function CollectionsSheet({ onClose }: { onClose: () => void }) {
  useStores(library, session)
  const [name, setName] = useState('')
  const [renaming, setRenaming] = useState<{ id: string; name: string }>()
  const [deleting, setDeleting] = useState<string>()
  const [target, setTarget] = useState('')
  const count = (id: string) => library.lots.filter((l) => l.collectionID === id).reduce((n, l) => n + l.quantity, 0)
  const create = () => { if (library.createCollection(name)) { setName(''); sound.play('success') } }
  const rename = () => { if (renaming?.name.trim()) { library.renameCollection(renaming.id, renaming.name); setRenaming(undefined); sound.play('success') } }
  const doomed = library.collections.find((c) => c.id === deleting)

  if (doomed) {
    const cards = count(doomed.id)
    const finish = (moveTo?: string) => {
      library.deleteCollection(doomed.id, moveTo)
      session.update((s) => {
        if (s.collectionFilter === doomed.id) s.collectionFilter = 'all'
        if (s.selectedLotID && !library.lots.some((l) => l.id === s.selectedLotID)) s.selectedLotID = undefined
      })
      sound.play('whoosh')
      setDeleting(undefined)
    }
    return (
      <Modal onClose={() => setDeleting(undefined)}>
        <h2>Delete {doomed.name}?</h2>
        {cards ? (
          <>
            <div className="caption">It has {cards} {plural(cards, 'card', 'cards')} in it. Move them to another collection, or remove them from inventory as well. Removing is not a sale and can’t be undone.</div>
            <div className="form-row"><label>Move the cards to</label><Select value={target} onChange={setTarget} options={library.collections.filter((c) => c.id !== doomed.id).map((c) => ({ id: c.id, title: c.name }))} /></div>
          </>
        ) : <div className="caption">It’s empty, so no cards are affected.</div>}
        <div className="row spread wrap">
          <button className="btn" onClick={() => setDeleting(undefined)}>Cancel</button>
          <div className="row">
            {cards > 0 && <button className="btn danger" onClick={() => finish()}>Remove the {cards} {plural(cards, 'card', 'cards')} too</button>}
            <button className="btn gold" onClick={() => finish(target)}>{cards ? 'Move cards and delete' : 'Delete collection'}</button>
          </div>
        </div>
      </Modal>
    )
  }

  return (
    <Modal onClose={onClose}>
      <h2>Collections</h2>
      <div className="col" style={{ gap: 6, maxHeight: '50vh', overflow: 'auto' }}>
        {library.collections.map((c) => (
          <div key={c.id} className="row spread" style={{ gap: 8, minHeight: 34 }}>
            {renaming?.id === c.id ? (
              <>
                <div className="field grow"><input autoFocus value={renaming.name} onChange={(e) => setRenaming({ id: c.id, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && rename()} /></div>
                <button className="btn small" onClick={() => setRenaming(undefined)}>Cancel</button>
                <button className="btn small gold" disabled={!renaming.name.trim()} onClick={rename}>Save</button>
              </>
            ) : (
              <>
                <span className="ellipsis grow" style={{ fontWeight: 600 }}>{c.name}</span>
                <span className="small faint num">{count(c.id)} {plural(count(c.id), 'card', 'cards')}</span>
                <button className="icon-btn" title={`Rename ${c.name}`} onClick={() => setRenaming({ id: c.id, name: c.name })}><Pencil size={13} /></button>
                <button className="icon-btn" disabled={library.collections.length < 2} title={library.collections.length < 2 ? 'You need at least one collection' : `Delete ${c.name}`} onClick={() => { setTarget(library.collections.find((o) => o.id !== c.id)!.id); setDeleting(c.id) }}><Trash2 size={13} /></button>
              </>
            )}
          </div>
        ))}
      </div>
      <div className="row">
        <div className="field grow"><input placeholder="New collection" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} /></div>
        <button className="btn gold" disabled={!name.trim()} onClick={create}><Plus size={14} /> Create</button>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Done</button></div>
    </Modal>
  )
}

/** Corrects what cards cost: the same price each, one total split between them, or a percent of market. */
function PaidSheet({ lotIDs, onClose, onDone }: { lotIDs: string[]; onClose: () => void; onDone: () => void }) {
  useStores(library, session, settings)
  const lots = library.lots.filter((l) => lotIDs.includes(l.id))
  const units = lots.reduce((n, l) => n + l.quantity, 0)
  const before = lots.reduce((n, l) => n + l.averageCost * l.quantity, 0)
  const [mode, setMode] = useState<'each' | 'total' | 'percent'>('each')
  const [text, setText] = useState(lots.length === 1 && lots[0].averageCost > 0 ? settings.fromUSD(lots[0].averageCost).toFixed(2) : '')
  const market = (l: Lot) => PortfolioMath.unitMarket(l, session.price(l)) ?? 0
  const unpriced = lots.filter((l) => market(l) <= 0).length
  const amount = parseFloat(text.replace(/[^0-9.]/g, ''))
  const costs = (() => {
    if (!Number.isFinite(amount) || amount < 0) return undefined
    if (mode === 'each') return lots.map((l) => ({ id: l.id, unitCost: settings.toUSD(amount) }))
    if (unpriced) return undefined
    if (mode === 'percent') return lots.map((l) => ({ id: l.id, unitCost: percentOf(market(l), amount) }))
    return allocate(lots.map((l) => ({ id: l.id, quantity: l.quantity, marketEach: market(l) })), settings.toUSD(amount))
  })()
  const after = costs?.reduce((n, c) => n + c.unitCost * lots.find((l) => l.id === c.id)!.quantity, 0)
  const save = () => {
    if (!costs) return
    const changed = library.setCosts(costs)
    sound.play('success')
    session.showBanner(changed ? `Changed the price paid for ${units} ${plural(units, 'card', 'cards')}.` : 'That’s already what they cost.', false, 'success')
    onDone()
  }
  return (
    <Modal onClose={onClose}>
      <h2>Price paid</h2>
      <div className="caption">{lots.length === 1 ? `${lots[0].name}${units > 1 ? ` × ${units}` : ''}` : `${units} ${plural(units, 'card', 'cards')} selected`}. Copies you’ve already sold keep the cost they were sold with.</div>
      <SlidingPills<'each' | 'total' | 'percent'> items={[{ id: 'each', title: units > 1 ? 'Same price each' : 'Price' }, ...(units > 1 ? [{ id: 'total' as const, title: 'Total, split by market' }] : []), { id: 'percent', title: '% of market' }]} value={mode} onChange={(m) => { setMode(m); setText('') }} />
      <div className="form-row"><label>{mode === 'each' ? 'Paid each' : mode === 'total' ? `Paid for all ${units}` : 'Percent of market'}</label>
        <input autoFocus key={mode} className="money-input" inputMode="decimal" placeholder={mode === 'percent' ? '80%' : `${Money.symbol()}0.00`} value={text} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      </div>
      {mode !== 'each' && unpriced > 0 && <div className="small down">{unpriced} {plural(unpriced, 'card has', 'cards have')} no market price, so this can’t be worked out. Use “{units > 1 ? 'Same price each' : 'Price'}”.</div>}
      <div className="stat"><span>Total cost</span><span className="num">{Money.usd(before)}{after !== undefined && <> → <b>{Money.usd(after)}</b></>}</span></div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn gold" disabled={!costs} onClick={save}>Save</button>
      </div>
    </Modal>
  )
}

/** One condition for several cards. Slabs are graded, so they're left alone. */
function ConditionSheet({ lotIDs, onClose, onDone }: { lotIDs: string[]; onClose: () => void; onDone: () => void }) {
  useStores(library)
  const lots = library.lots.filter((l) => lotIDs.includes(l.id))
  const raw = lots.filter((l) => resolveGrade(l.grade) === 'Raw')
  const slabs = lots.length - raw.length
  const now = [...new Set(raw.map((l) => resolveCondition(l.condition)))]
  const [condition, setCondition] = useState<CardCondition | undefined>(now.length === 1 ? now[0] : undefined)
  const units = raw.reduce((n, l) => n + l.quantity, 0)
  const changes = raw.some((l) => resolveCondition(l.condition) !== condition)
  return (
    <Modal onClose={onClose}>
      <h2>Condition of {units} {plural(units, 'card', 'cards')}</h2>
      {now.length > 0 && <div className="caption">Now {now.join(', ')}. The market price is looked up again for the new condition. Listings waiting to be exported change too, but not ones already on eBay.</div>}
      {slabs > 0 && <div className="small faint">{slabs} graded {plural(slabs, 'slab', 'slabs')} left alone.</div>}
      {raw.length > 0 && <ConditionChooser value={condition as CardCondition} onChange={setCondition} />}
      {condition && <div className="small">{condition}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn gold" disabled={!condition || !changes} onClick={() => {
          const changed = listings.changeCondition(lotIDs, condition!)
          sound.play('success')
          session.showBanner(`${changed} ${plural(changed, 'lot', 'lots')} changed to ${condition}.`, false, 'success')
          onDone()
        }}>Change</button>
      </div>
    </Modal>
  )
}
