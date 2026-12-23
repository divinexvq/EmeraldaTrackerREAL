import { useEffect, useState } from 'react'
import { bridge } from '../engine/bridge'
import { linkScan } from '../engine/listings'
import { library } from '../engine/library'
import { allocate, ListPrice, PortfolioMath, Share } from '../engine/math'
import { bestPrice, CardCondition, conditionPrice, conditionShort, isJapanese, NEAR_MINT, priceMap, resolveGrade, SLAB_GRADES, SlabGrade, TCGPrice, VariantName, lotNumberLabel } from '../engine/models'
import { cardIndex } from '../engine/recognizer'
import { claude, MODELS } from '../engine/photoid'
import { session } from '../engine/session'
import { CURRENCIES, Money, settings } from '../engine/settings'
import { EFFECTS, sound } from '../engine/sound'
import { sync, SyncEngine } from '../engine/sync'
import { updates } from '../engine/updates'
import { isoDate } from '../engine/util'
import { CardThumb, ConditionChooser, Eyebrow, Modal, MoneyField, Select, Spinner, Stepper, Toggle, useStores } from './common'

function DateField({ value, onChange }: { value: string; onChange: (iso: string) => void }) {
  return <input type="date" className="money-input" style={{ width: 150, textAlign: 'left' }} value={value.slice(0, 10)} onChange={(e) => e.target.value && onChange(isoDate(new Date(`${e.target.value}T12:00:00`)))} />
}

// MARK: Add to inventory

export function AddLotSheet() {
  useStores(library, session, settings)
  const request = session.addRequest!
  const card = request.card
  const prices = priceMap(card)
  const variants = VariantName.sorted(Object.keys(prices)).length ? VariantName.sorted(Object.keys(prices)) : ['normal']
  const [variant, setVariant] = useState(request.variant)
  const [grade, setGrade] = useState<SlabGrade>(request.grade)
  const [condition, setCondition] = useState<CardCondition>(request.condition)
  const [collectionID, setCollectionID] = useState(() => library.defaultCollectionID(session.collectionFilter))
  const [newName, setNewName] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [acquiredAt, setAcquiredAt] = useState(isoDate())
  const [notes, setNotes] = useState('')
  const [marketInput, setMarketInput] = useState(0)
  const close = () => session.set('addRequest', undefined)

  const shownMarket = (quote: TCGPrice | undefined, c: CardCondition = condition, v = variant) => conditionPrice(quote?.market ?? bestPrice(quote), c, session.conditionListing(card.id, c, v))
  const [unitCost, setUnitCost] = useState(() => grade === 'Raw' ? shownMarket(prices[request.variant]) ?? 0 : 0)

  useEffect(() => {
    if (grade !== 'Raw') return
    session.ensureConditions(card.id, isJapanese(card) ? 'Japanese' : 'English', variant).then(() => {
      const nm = prices[variant]?.market ?? bestPrice(prices[variant])
      const next = shownMarket(prices[variant])
      setUnitCost((current) => (current === 0 || (nm !== undefined && Math.abs(current - nm) < 0.001)) && next !== undefined ? next : current)
    })
  }, [card.id, condition, grade, variant])

  const changeVariant = (next: string) => {
    if (grade === 'Raw') {
      const previous = shownMarket(prices[variant])
      if (unitCost === 0 || (previous !== undefined && Math.abs(unitCost - previous) < 0.001)) setUnitCost(shownMarket(prices[next], condition, next) ?? unitCost)
    }
    setVariant(next)
  }
  const changeCondition = (next: CardCondition) => {
    if (grade === 'Raw') {
      const previous = shownMarket(prices[variant], condition)
      if (unitCost === 0 || (previous !== undefined && Math.abs(unitCost - previous) < 0.001)) setUnitCost(shownMarket(prices[variant], next) ?? unitCost)
    }
    setCondition(next)
  }
  const changeGrade = (next: SlabGrade) => {
    setGrade(next)
    setMarketInput(0)
    setUnitCost(next === 'Raw' ? shownMarket(prices[variant]) ?? 0 : 0)
  }

  const market = shownMarket(prices[variant])
  const playedMarket = condition === NEAR_MINT ? undefined : session.conditionListing(card.id, condition, variant)
  const commit = () => {
    let destination = collectionID
    if (newName.trim()) destination = library.createCollection(newName) ?? destination
    const before = new Set(library.lots.map((l) => l.id))
    const message = library.addLot({ card, variant, quantity, unitCost, collectionID: destination, acquiredAt, notes, condition, grade, market: grade === 'Raw' ? playedMarket : marketInput })
    if (message) {
      const added = library.lots.find((l) => !before.has(l.id))
      if (added && request.scan) linkScan(added.id, request.scan.key, request.scan.photoPaths)
      session.showBanner(message, false, 'coin')
      close()
    }
  }

  return (
    <Modal onClose={close}>
      <div className="row top">
        <CardThumb src={card.images?.small} width={56} grade={grade === 'Raw' ? undefined : grade} />
        <div className="grow">
          <h2>Add to inventory</h2>
          <div style={{ fontWeight: 600, marginTop: 4 }}>{card.name}</div>
          <div className="tiny faint">{card.set.name} · {card.number}</div>
        </div>
      </div>
      <div className="form-row"><label>Printing</label><Select value={variant} onChange={changeVariant} options={variants.map((k) => ({ id: k, title: prices[k] && bestPrice(prices[k]) !== undefined ? `${VariantName.display(k)} · ${Money.usd(bestPrice(prices[k])!)}` : VariantName.display(k) }))} /></div>
      <div className="form-row"><label>Grade</label><Select value={grade} onChange={(g) => changeGrade(g as SlabGrade)} options={SLAB_GRADES.map((g) => ({ id: g, title: g }))} /></div>
      {grade === 'Raw' && <ConditionChooser value={condition} onChange={changeCondition} />}
      <div className="form-row"><label>Collection</label><Select value={collectionID} onChange={setCollectionID} options={library.collections.map((c) => ({ id: c.id, title: c.name }))} /></div>
      <div className="field"><input placeholder="Or create a collection" value={newName} onChange={(e) => setNewName(e.target.value)} /></div>
      <Stepper value={quantity} onChange={setQuantity} label={<span>Quantity {quantity}</span>} />
      {grade !== 'Raw' && <div className="caption">PSA prices are not on TCGPlayer. Type the current market and what you paid.</div>}
      <div className="form-row"><label>Acquired</label><DateField value={acquiredAt} onChange={setAcquiredAt} /></div>
      <div className="field"><input placeholder="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <div className="col" style={{ gap: 4 }}>
        <div className="form-row"><label>You paid (each)</label><MoneyField usd={unitCost} onChange={setUnitCost} /></div>
        {grade === 'Raw' && <div className="tiny faint">{market !== undefined ? `${condition === NEAR_MINT ? 'Market' : conditionShort(condition)} is ${Money.usd(market)}. Change this to what you actually paid.` : 'Type what you paid. This card has no market price yet.'}</div>}
      </div>
      {grade !== 'Raw' && <div className="form-row"><label>Market value</label><MoneyField usd={marketInput} onChange={setMarketInput} /></div>}
      {library.activeShow && <div className="small gold">This buy is logged on {library.activeShow.name}.</div>}
      <div className="row spread">
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn gold" disabled={quantity < 1 || unitCost < 0 || (grade !== 'Raw' && marketInput <= 0)} onClick={commit}>Add to inventory</button>
      </div>
    </Modal>
  )
}

// MARK: Sell

export function SellSheet() {
  useStores(library, session, settings)
  const lot = library.lots.find((l) => l.id === session.sellLotID)
  const close = () => session.set('sellLotID', undefined)
  const market = lot ? PortfolioMath.unitMarket(lot, session.price(lot)) : undefined
  const [quantity, setQuantity] = useState(1)
  const [price, setPrice] = useState(() => (lot ? ListPrice.storedUSD(lot.listPrice, market) ?? lot.averageCost : 0))
  const [soldAt, setSoldAt] = useState(isoDate())
  const [notes, setNotes] = useState('')
  if (!lot) return <Modal onClose={close}><div>That lot is no longer in inventory.</div><button className="btn" onClick={close}>Close</button></Modal>
  return (
    <Modal onClose={close}>
      <div className="row top">
        <CardThumb src={lot.imageSmall} width={48} grade={lot.grade} />
        <div><h2>Mark sold</h2><div style={{ fontWeight: 600, marginTop: 4 }}>{lot.name}</div><div className="tiny faint">{lot.quantity} on hand · paid {Money.usd(lot.averageCost)} each</div></div>
      </div>
      <Stepper value={quantity} max={Math.max(lot.quantity, 1)} onChange={setQuantity} label={<span>Sell {quantity}</span>} />
      <div className="form-row"><label>Sold each</label><MoneyField usd={price} onChange={setPrice} /></div>
      <div className="caption">Starts at the listing price, which is a bit over market unless you set this card yourself.{market !== undefined ? ` Latest TCGPlayer market is ${Money.usd(market)}.` : ''}</div>
      <div className="form-row"><label>Sold</label><DateField value={soldAt} onChange={setSoldAt} /></div>
      <div className="field"><input placeholder="Notes (buyer, platform…)" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <div className="stat"><span>Proceeds</span><span className="num" style={{ fontWeight: 700 }}>{Money.usd(price * quantity)}</span></div>
      <div className="stat"><span>Profit</span><span className={`num ${price - lot.averageCost >= 0 ? 'up' : 'down'}`} style={{ fontWeight: 700 }}>{Money.signed((price - lot.averageCost) * quantity)}</span></div>
      <div className="caption">These copies leave inventory and the sale is added to Sold.{library.activeShow ? ` This sale counts toward ${library.activeShow.name}.` : ''}</div>
      <div className="row spread">
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn gold" onClick={() => {
          const message = library.sell(lot.id, quantity, price, soldAt, notes)
          if (message) {
            session.update((s) => { if (s.selectedLotID === lot.id && !library.lots.some((l) => l.id === lot.id)) s.selectedLotID = undefined; s.sellLotID = undefined })
            session.showBanner(message, false, 'sale')
          }
        }}>Record sale</button>
      </div>
    </Modal>
  )
}

export function RemoveSheet() {
  useStores(library, session)
  const lot = library.lots.find((l) => l.id === session.removeLotID)
  const close = () => session.set('removeLotID', undefined)
  const [quantity, setQuantity] = useState(1)
  if (!lot) return null
  return (
    <Modal onClose={close}>
      <h2>Remove without selling</h2>
      <div className="small muted">{lot.name} · {lot.quantity} on hand</div>
      <Stepper value={quantity} max={Math.max(lot.quantity, 1)} onChange={setQuantity} label={<span>Remove {quantity}</span>} />
      <div className="caption">This does not count as a sale. Use it when a lot was added by mistake or you no longer want to track the copies.</div>
      <div className="row spread">
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn danger" onClick={() => {
          const message = library.removeCopies(lot.id, quantity)
          if (message) {
            session.update((s) => { if (!library.lots.some((l) => l.id === lot.id)) s.selectedLotID = undefined; s.removeLotID = undefined })
            session.showBanner(message, false, 'whoosh')
          }
        }}>Remove without selling</button>
      </div>
    </Modal>
  )
}

// MARK: Sell as bundle

export function SellBundleSheet({ lotIDs, onClose, onDone }: { lotIDs: string[]; onClose: () => void; onDone: () => void }) {
  useStores(library, session, settings)
  const lots = lotIDs.map((id) => library.lots.find((l) => l.id === id)).filter((l): l is NonNullable<typeof l> => !!l)
  const [drafts, setDrafts] = useState(() => Object.fromEntries(lots.map((l) => [l.id, { quantity: l.quantity, market: undefined as number | undefined }])))
  const [salePrice, setSalePrice] = useState(0)
  const [soldAt, setSoldAt] = useState(isoDate())
  const [notes, setNotes] = useState('')
  const marketOf = (id: string) => {
    const lot = lots.find((l) => l.id === id)!
    return drafts[id].market ?? PortfolioMath.unitMarket(lot, session.price(lot))
  }
  const shares: Share[] | undefined = lots.every((l) => (marketOf(l.id) ?? 0) > 0) ? lots.map((l) => ({ id: l.id, quantity: drafts[l.id].quantity, marketEach: marketOf(l.id)! })) : undefined
  const allocation = shares ? allocate(shares, salePrice) : undefined
  const marketTotal = lots.reduce((s, l) => s + (marketOf(l.id) ?? 0) * drafts[l.id].quantity, 0)
  return (
    <Modal onClose={onClose} wide>
      <h2>Sell as a bundle</h2>
      <div className="caption">Each card’s sale price is its market value divided by the bundle’s market value, then multiplied by what you sold the bundle for. Change a card’s market and its share follows.</div>
      <div className="form-row"><label>Bundle sold for</label><MoneyField usd={salePrice} onChange={setSalePrice} /></div>
      <div className="stat"><span>Market value</span><span className="num">{Money.usd(marketTotal)}</span></div>
      <div className="col" style={{ gap: 8 }}>
        {lots.map((lot) => {
          const share = allocation?.find((a) => a.id === lot.id)
          return (
            <div key={lot.id} className="card row" style={{ padding: 10 }}>
              <CardThumb src={lot.imageSmall} width={32} grade={lot.grade} />
              <div className="grow">
                <div className="ellipsis" style={{ fontWeight: 600 }}>{lot.name}</div>
                <div className="tiny faint">{lot.setName} · {lotNumberLabel(lot)} · paid {Money.usd(lot.averageCost)} each</div>
              </div>
              <Stepper value={drafts[lot.id].quantity} max={lot.quantity} onChange={(q) => setDrafts({ ...drafts, [lot.id]: { ...drafts[lot.id], quantity: q } })} label={<span className="small">Qty {drafts[lot.id].quantity}</span>} />
              <MoneyField usd={marketOf(lot.id) ?? 0} onChange={(v) => setDrafts({ ...drafts, [lot.id]: { ...drafts[lot.id], market: v > 0 ? v : undefined } })} />
              <span className="num gold" style={{ width: 80, textAlign: 'right', fontWeight: 600 }}>{share ? Money.usd(share.lineCost) : '—'}</span>
            </div>
          )
        })}
      </div>
      {!shares && <div className="small premium">Type a market value for every card. A number you type replaces the TCGPlayer price for this split.</div>}
      <div className="form-row"><label>Sold</label><DateField value={soldAt} onChange={setSoldAt} /></div>
      <div className="field"><input placeholder="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      {library.activeShow && <div className="small gold">These sales count toward {library.activeShow.name}.</div>}
      <div className="row spread">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn gold" disabled={!allocation} onClick={() => {
          if (!allocation) return
          const lines = allocation.map((a) => ({ id: a.id, quantity: drafts[a.id].quantity, unitPrice: a.unitCost }))
          const message = library.sellBundle(lines, soldAt, notes)
          if (message) { session.showBanner(message, false, 'sale'); onDone() }
        }}>Record bundle sale</button>
      </div>
    </Modal>
  )
}

// MARK: Settings

export function SettingsSheet() {
  useStores(settings, sync, claude, updates)
  const close = () => session.set('settingsOpen', false)
  const [folder, setFolder] = useState('')
  const [info, setInfo] = useState<{ version: string; build: number }>()
  useEffect(() => { bridge.dataFolder().then(setFolder); bridge.appInfo().then(setInfo) }, [])
  return (
    <Modal onClose={close} wide>
      <div className="row spread"><h2>Settings</h2><button className="btn small" onClick={close}>Done</button></div>
      <div className="caption">Search asks TCGplayer for live prices and price history. Search results aren’t saved; your collection is.</div>

      <Section title="Currency">
        <Select value={settings.currency} onChange={(c) => settings.set('currency', c)} options={CURRENCIES.map((c) => ({ id: c.code, title: `${c.code} · ${c.name}` }))} />
        <div className="caption">Amounts are stored in US dollars and shown in the currency you pick. A price you type is converted back to US dollars when it is saved.{settings.rateDate ? ` Rate date ${settings.rateDate}.` : ''}</div>
        {settings.currencyWarning && <div className="small premium">{settings.currencyWarning}</div>}
      </Section>

      <Section title="Listing">
        <Stepper value={settings.listMarkup} min={0} max={100} step={5} onChange={(v) => settings.setPercent('listMarkup', v)} label={<span style={{ fontWeight: 600 }}>List price: market +{Math.round(settings.listMarkup)}%</span>} />
      </Section>

      <SyncSection />
      <PhotoIDSection />

      <Section title="Sounds">
        <div className="form-row"><label>Play interface sounds</label><Toggle on={settings.soundOn} onChange={(on) => settings.set('soundOn', on)} /></div>
        <input type="range" min={0} max={1} step={0.05} value={settings.volume} disabled={!settings.soundOn} onChange={(e) => settings.set('volume', parseFloat(e.target.value))} onMouseUp={() => sound.preview('coin')} style={{ accentColor: '#6beda3' }} />
        <div className="row wrap">{EFFECTS.map((e) => <button key={e} className="btn small" disabled={!settings.soundOn} onClick={() => sound.preview(e)}>{e[0].toUpperCase() + e.slice(1)}</button>)}</div>
        <div className="caption">Short, quiet sounds for adding cards, sales, refreshes and navigation. Ctrl+Shift+M turns them on or off.</div>
      </Section>

      <Section title="eBay">
        <div className="caption">Sold listings come from eBay in a hidden window. If eBay asks you to sign in, a window opens from the card’s Last solds section.</div>
        <button className="btn small" style={{ alignSelf: 'flex-start' }} onClick={async () => { await bridge.ebaySignOut(); session.showBanner('Signed out of eBay in this app.', false, 'success') }}>Sign out of eBay</button>
      </Section>

      <Section title="Updates">
        <div className="row">
          <span className="small muted grow">Build {info?.build ?? updates.status.current} · {updates.status.state === 'upToDate' ? 'Up to date' : updates.status.state === 'ready' ? `Build ${updates.status.build} is ready` : updates.status.state === 'downloading' ? `Downloading build ${updates.status.build}…` : updates.status.state === 'checking' ? 'Checking…' : updates.status.state === 'failed' ? updates.status.message : updates.status.state === 'disabled' ? 'Updates work in the installed app.' : 'Checks every few hours'}</span>
          {updates.status.state === 'ready' ? <button className="btn small gold" onClick={() => updates.install()}>Restart now</button> : <button className="btn small" disabled={['checking', 'downloading', 'disabled'].includes(updates.status.state)} onClick={() => updates.check()}>Check for updates</button>}
        </div>
      </Section>

      <Section title="Library">
        <div className="caption selectable">This PC keeps the collection in {folder}\library.json. Turn on Sync to share it with your Mac and iPhone.</div>
        <div className="row wrap">
          <button className="btn small" onClick={() => bridge.showInFolder(`${folder}\\library.json`)}>Show in Explorer</button>
          <button className="btn small" onClick={async () => { if (await bridge.saveText('library.json', JSON.stringify(library.document(), null, 2))) session.showBanner('Saved a copy of the library.', false, 'success') }}>Back up library</button>
          <button className="btn small" onClick={async () => {
            const text = await bridge.openText()
            if (!text) return
            if (!confirm('Replace this PC’s library with the one in that file? With sync on, the change is sent to your other devices.')) return
            const message = library.importDocument(text)
            session.showBanner(message ?? 'That file isn’t a library.json.', !message, message ? 'success' : 'error')
          }}>Import library.json</button>
        </div>
      </Section>
    </Modal>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="col" style={{ gap: 8, paddingTop: 12, borderTop: '1px solid var(--line)' }}><Eyebrow>{title}</Eyebrow>{children}</div>
}

function SyncSection() {
  useStores(sync)
  const [address, setAddress] = useState(sync.address)
  const [key, setKey] = useState('')
  const [note, setNote] = useState<string>()
  const [testing, setTesting] = useState(false)
  const [editing, setEditing] = useState(false)
  const status = !sync.isConfigured ? 'Not set up' : sync.phase === 'syncing' ? 'Syncing…' : sync.lastSynced ? `Synced ${sync.lastSynced.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : 'Connecting…'
  return (
    <Section title="Sync">
      <div className="row">
        <span style={{ width: 8, height: 8, borderRadius: 4, background: !sync.isConfigured ? 'var(--faint)' : sync.lastError ? 'orange' : 'var(--up)' }} />
        <span style={{ fontWeight: 600 }}>{status}</span>
      </div>
      {sync.lastError && <div className="small" style={{ color: 'orange' }}>{sync.lastError}</div>}
      {sync.isConfigured ? (
        <div className="row wrap">
          <button className="btn small" disabled={sync.phase === 'syncing'} onClick={() => sync.syncNow()}>{sync.phase === 'syncing' ? 'Syncing…' : 'Sync now'}</button>
          <button className="btn small" onClick={() => { if (sync.setupCode) { navigator.clipboard.writeText(sync.setupCode); setNote('Copied. Paste it into Settings → Sync on your other device.'); sound.play('success') } }}>Copy setup code</button>
          <button className="link" onClick={() => setEditing(!editing)}>Edit</button>
        </div>
      ) : (
        <button className="btn small gold" style={{ alignSelf: 'flex-start' }} onClick={async () => {
          const text = await navigator.clipboard.readText().catch(() => '')
          if (await sync.applySetupCode(text)) { setAddress(sync.address); setNote('Connected. Your library will sync in a moment.'); sound.play('success') }
          else { setNote('The clipboard doesn’t hold a setup code. Copy it from Settings → Sync on the device that’s already set up.'); sound.play('error') }
        }}>Paste setup code</button>
      )}
      {sync.pendingMassDelete !== undefined && (
        <div className="col" style={{ gap: 6 }}>
          <div className="small premium">This device no longer has {sync.pendingMassDelete} records the other devices still have. That usually means its library was replaced or reset.</div>
          <div className="row"><button className="btn small gold" onClick={() => sync.restoreFromCloud()}>Restore from cloud</button><button className="btn small" onClick={() => sync.confirmMassDelete()}>Delete them everywhere</button></div>
        </div>
      )}
      {(editing || !sync.isConfigured) && (
        <div className="col" style={{ gap: 8 }}>
          <div className="field"><input placeholder="Server address (https://emeralda-sync.….workers.dev)" value={address} onChange={(e) => setAddress(e.target.value)} /></div>
          <div className="row">
            <div className="field grow"><input type="password" placeholder={sync.hasKey ? 'Key saved — type a new one to replace it' : 'Sync key'} value={key} onChange={(e) => setKey(e.target.value)} /></div>
            <button className="btn small" onClick={() => { const k = SyncEngine.makeKey(); setKey(k); navigator.clipboard.writeText(k); setNote('A new key is copied. Save it as the SYNC_TOKEN secret on GitHub, then press Save here.') }}>New key</button>
          </div>
          <div className="row">
            <button className="btn small gold" disabled={!address.trim()} onClick={async () => { await sync.configure(address, key || undefined); setKey(''); setEditing(false); setNote(sync.isConfigured ? 'Saved. Syncing…' : 'Add both the address and the key.') }}>Save</button>
            <button className="btn small" disabled={testing || (!sync.hasKey && !key)} onClick={async () => {
              setTesting(true)
              if (address && (address !== sync.address || key)) { await sync.configure(address, key || undefined); setKey('') }
              const problem = await sync.testConnection()
              setNote(problem ?? 'The server answered and the key works.')
              sound.play(problem ? 'error' : 'success')
              setTesting(false)
            }}>{testing ? 'Testing…' : 'Test'}</button>
            {sync.isConfigured && <button className="link" onClick={async () => { await sync.turnOff(); setAddress(''); setNote('Sync is off on this device. Nothing was deleted.') }}>Turn off</button>}
          </div>
        </div>
      )}
      {note && <div className="caption">{note}</div>}
      <div className="caption">Keeps this PC, your Mac and your iPhone in step through your own free Cloudflare server. Each card, sale and collection syncs on its own, so editing on two devices doesn’t overwrite anything, and every change is kept on the server so a mistake can be undone. The key is stored with Windows’ own encryption.</div>
    </Section>
  )
}

function PhotoIDSection() {
  useStores(claude, settings, cardIndex)
  const [key, setKey] = useState('')
  const [status, setStatus] = useState<string>()
  const [testing, setTesting] = useState(false)
  return (
    <Section title="Photo ID">
      <div className="form-row"><label>Offline card index</label>
        <div className="row">
          <span className="small muted">{cardIndex.state === 'ready' ? `${cardIndex.count.toLocaleString()} cards${cardIndex.built ? ` · built ${cardIndex.built}` : ''}` : cardIndex.state === 'loading' ? cardIndex.message : cardIndex.state === 'failed' ? cardIndex.message : 'Not loaded yet'}</span>
          <button className="btn small" disabled={cardIndex.state === 'loading'} onClick={() => cardIndex.load(true)}>Update now</button>
        </div>
      </div>
      <div className="caption">Cards are recognised on this PC first, using fingerprints of every English and Japanese card on TCGplayer (rebuilt weekly, about 12 MB). Claude is only asked when the recognizer isn’t sure, or when you press Ask Claude.</div>
      <div className="row">
        <div className="field grow"><input type="password" placeholder={claude.hasKey ? 'Key saved — paste a new one to replace it' : 'Claude API key (sk-ant-…)'} value={key} onChange={(e) => setKey(e.target.value)} /></div>
        <button className="btn small gold" disabled={!key.trim()} onClick={async () => { await claude.saveKey(key); setKey(''); setStatus('Saved, encrypted by Windows.'); sound.play('success') }}>Save</button>
      </div>
      <div className="form-row"><label>Model</label><Select value={settings.photoModel} onChange={(m) => settings.set('photoModel', m)} options={MODELS} /></div>
      <div className="row">
        <button className="btn small" disabled={!claude.hasKey || testing} onClick={async () => { setTesting(true); const problem = await claude.testKey(); setStatus(problem ?? 'The key works.'); sound.play(problem ? 'error' : 'success'); setTesting(false) }}>{testing ? 'Testing…' : 'Test key'}</button>
        {claude.hasKey && <button className="link" onClick={async () => { await claude.saveKey(''); setStatus('Key removed.') }}>Remove key</button>}
        {testing && <Spinner size={12} />}
        {status && <span className="small muted">{status}</span>}
      </div>
      <div className="caption">Photos sent to Claude go with the card identifier skill and are billed to this key by Anthropic, usually a cent or two per photo with Sonnet. Get a key at console.anthropic.com.</div>
    </Section>
  )
}

export { resolveGrade }
