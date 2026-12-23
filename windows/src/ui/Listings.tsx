import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Settings2, ShoppingBag, Trash2, Upload, X } from 'lucide-react'
import { bridge } from '../engine/bridge'
import { EBAY_CONDITIONS, listingTitle } from '../engine/ebaycsv'
import { ListingDraft, listings } from '../engine/listings'
import { session } from '../engine/session'
import { sound } from '../engine/sound'
import { CardThumb, EmptyState, Eyebrow, Select, Spinner, Toggle, useStores } from './common'
import { Counter } from './Labels'

const CONDITION_OPTIONS = Object.keys(EBAY_CONDITIONS).map((c) => ({ id: c, title: c }))

function PriceInput({ value, onChange }: { value?: number; onChange: (v?: number) => void }) {
  const [text, setText] = useState(value === undefined ? '' : String(value))
  useEffect(() => setText(value === undefined ? '' : String(value)), [value])
  return (
    <div className="field" style={{ width: 92 }}>
      <span className="faint small">A$</span>
      <input value={text} inputMode="decimal" onChange={(e) => setText(e.target.value)} onBlur={() => { const v = parseFloat(text); onChange(Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : undefined) }} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
    </div>
  )
}

function Row({ draft }: { draft: ListingDraft }) {
  const file = useRef<HTMLInputElement>(null)
  const photos = draft.photoURLs.length + draft.photoPaths.length
  const title = listingTitle({ ...draft, price: draft.price ?? 0, photos: [] })
  return (
    <div className="lot-row" style={{ gridTemplateColumns: 'auto 1fr auto auto auto auto auto', display: 'grid', gap: 12, alignItems: 'center', padding: '8px 12px' }}>
      <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => {
        const paths = [...(e.target.files ?? [])].map((f) => bridge.pathForFile(f)).filter(Boolean)
        if (paths.length) listings.update(draft.id, { photoPaths: [...draft.photoPaths, ...paths] })
        e.target.value = ''
      }} />
      <CardThumb src={draft.image} width={34} />
      <div style={{ minWidth: 0 }}>
        <div className="small ellipsis" style={{ fontWeight: 600 }} title={title}>{title}</div>
        <div className="tiny faint ellipsis">{!photos && <span className="down">No photos · </span>}{draft.set} · {draft.number}{draft.japanese ? ' · Japanese' : ''}</div>
      </div>
      <Select value={draft.condition} onChange={(v) => listings.update(draft.id, { condition: v })} options={CONDITION_OPTIONS} />
      <Counter value={draft.quantity} min={1} max={99} onChange={(v) => listings.update(draft.id, { quantity: v })} suffix="×" />
      <PriceInput value={draft.price} onChange={(v) => listings.update(draft.id, { price: v })} />
      <button className="btn small no-drag" title={photos ? [...draft.photoURLs, ...draft.photoPaths].join('\n') : 'Add photos of this card'} onClick={() => file.current?.click()}>
        <ImagePlus size={13} /> {photos ? `${photos} ${photos === 1 ? 'photo' : 'photos'}` : 'Photos'}
      </button>
      <div className="row" style={{ gap: 2 }}>
        {photos > 0 && <button className="icon-btn no-drag" title="Remove the photos" onClick={() => listings.update(draft.id, { photoPaths: [], photoURLs: [] })}><X size={13} /></button>}
        <button className="icon-btn no-drag" title="Take off the list" onClick={() => listings.remove(draft.id)}><Trash2 size={13} /></button>
      </div>
    </div>
  )
}

export function Listings() {
  useStores(listings)
  const [options, setOptions] = useState(false)
  useEffect(() => { listings.refresh() }, [])
  const { waiting, exported } = listings
  const missing = waiting.filter((d) => d.price === undefined).length
  const noPhotos = waiting.filter((d) => !d.photoPaths.length && !d.photoURLs.length).length
  return (
    <div className="screen" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div className="row base spread wrap" style={{ padding: '44px 28px 14px', gap: 10 }}>
        <div>
          <h1 className="h1">eBay</h1>
          <div className="sub">Cards waiting to be listed. Export makes an eBay File Exchange CSV (eBay AU, Trading Card Singles) ready for Seller Hub → Reports → Uploads.</div>
        </div>
        <div className="row wrap">
          <button className="btn no-drag" onClick={() => setOptions(true)}><Settings2 size={14} /> Listing settings</button>
          {listings.drafts.length > 0 && <button className="btn no-drag" onClick={() => listings.clear()}><Trash2 size={14} /> Clear</button>}
          <button className="btn gold no-drag" disabled={!waiting.length || listings.exporting} onClick={async () => {
            try {
              const result = await listings.export()
              if (result) { sound.play('success'); session.showBanner(result, result.includes(':') && !result.startsWith('Saved')) }
            } catch (error: any) { session.showBanner(error?.message ?? String(error), true) }
          }}>{listings.exporting ? <Spinner size={13} /> : <Upload size={14} />} {listings.exporting ? listings.progress || 'Exporting…' : waiting.length ? `Export ${waiting.length}` : 'Export CSV'}</button>
        </div>
      </div>
      {!listings.drafts.length ? (
        <EmptyState icon={<ShoppingBag size={28} />} title="Nothing to list yet" message="In Inventory, select cards and choose “List on eBay”, or add cards from Photo ID. Scanned cards bring their scans along as listing photos." button="Go to Inventory" onClick={() => session.go('inventory')} />
      ) : (
        <div style={{ flex: 1, overflow: 'auto', padding: '0 20px 20px' }}>
          <div className="row spread small faint" style={{ padding: '4px 12px 8px' }}>
            <span>{waiting.length} {waiting.length === 1 ? 'card' : 'cards'} waiting · next SKU {listings.options.skuPrefix}{String(listings.options.skuStart).padStart(4, '0')}</span>
            <span>{missing ? `${missing} without a price (left out) · ` : ''}{!waiting.length ? '' : noPhotos ? `${noPhotos} without photos` : 'All have photos'}</span>
          </div>
          <div className="col" style={{ gap: 4 }}>
            {waiting.map((d) => <Row key={d.id} draft={d} />)}
          </div>
          {!waiting.length && <div className="small faint" style={{ padding: '10px 12px' }}>Nothing waiting. In Inventory press Select, then Select unlisted.</div>}
          {exported.length > 0 && (
            <>
              {listings.withoutPhotos.length > 0 && (
                <div className="card row wrap" style={{ gap: 10, padding: '10px 14px', marginTop: 18 }}>
                  <span className="small grow">{listings.withoutPhotos.length} exported {listings.withoutPhotos.length === 1 ? 'card' : 'cards'} went out without photos, because the upload stopped partway. eBay needs a photo, so export them again.</span>
                  <button className="btn small gold no-drag" onClick={() => { listings.putBack(listings.withoutPhotos.map((d) => d.id)); sound.play('success') }}>Put {listings.withoutPhotos.length} back</button>
                </div>
              )}
              <div className="row spread small" style={{ padding: '22px 12px 8px' }}>
                <span className="faint">{exported.length} already exported and marked Listed. They won’t go in the next CSV. If eBay didn’t accept one, export it again.</span>
                <button className="btn small no-drag" onClick={() => listings.clearExported()}>Clear exported</button>
              </div>
              <div className="col" style={{ gap: 2 }}>
                {exported.map((d) => (
                  <div key={d.id} className="row spread" style={{ padding: '6px 12px', gap: 12 }}>
                    <CardThumb src={d.image} width={26} />
                    <div className="grow" style={{ minWidth: 0 }}><div className="small ellipsis">{d.name}</div><div className="tiny faint ellipsis">{d.set} · exported {new Date(d.exportedAt!).toLocaleDateString()}</div></div>
                    <button className="btn small no-drag" title="Not on eBay after all: put it back to wait for the next CSV, and mark it Unlisted" onClick={() => listings.exportAgain(d.id)}>Export again</button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {options && <OptionsSheet onClose={() => setOptions(false)} />}
    </div>
  )
}

function OptionsSheet({ onClose }: { onClose: () => void }) {
  useStores(listings)
  const o = listings.options
  const [hash, setHash] = useState('')
  useEffect(() => { listings.userhash().then(setHash) }, [])
  const text = (label: string, key: keyof typeof o, width = 200, hint?: string) => (
    <div className="form-row" title={hint}><span>{label}</span><div className="field" style={{ width }}><input value={String(o[key])} onChange={(e) => listings.setOptions({ [key]: key === 'skuStart' ? Math.max(1, parseInt(e.target.value, 10) || 1) : e.target.value } as any)} /></div></div>
  )
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal wide" style={{ maxHeight: '86vh', overflow: 'auto' }}>
        <h2>Listing settings</h2>
        <div className="caption">The same settings as the Card Identifier’s eBay export. Prices are your list prices in AUD (list price, or market + your markup).</div>
        <Eyebrow>Listing</Eyebrow>
        {text('SKU prefix', 'skuPrefix', 120, 'e.g. B11-  →  B11-0001, B11-0002 …')}
        {text('Next SKU number', 'skuStart', 120)}
        {text('Item location', 'location')}
        {text('Store category ID', 'storeCategory', 160)}
        <div className="form-row"><span>Default condition</span><Select value={o.defaultCondition} onChange={(v) => listings.setOptions({ defaultCondition: v })} options={CONDITION_OPTIONS} /></div>
        <div className="form-row"><span>Best offer</span><Toggle on={o.bestOffer} onChange={(v) => listings.setOptions({ bestOffer: v })} /></div>
        <Eyebrow>Postage</Eyebrow>
        {text('Service 1', 'ship1', 300)}
        {text('Service 1 cost (A$)', 'ship1Cost', 90)}
        {text('Service 2', 'ship2', 300, 'Leave blank for only one service')}
        {text('Service 2 cost (A$)', 'ship2Cost', 90)}
        {text('Dispatch (days)', 'dispatch', 90)}
        <Eyebrow>Description</Eyebrow>
        <textarea className="field" rows={4} style={{ padding: 8, resize: 'vertical' }} value={o.intro} onChange={(e) => listings.setOptions({ intro: e.target.value })} />
        <div className="tiny faint">The condition line is added after this. &lt;br&gt; starts a new line.</div>
        <Eyebrow>Photos</Eyebrow>
        <div className="form-row"><span>Upload photos to catbox.moe</span><Toggle on={o.uploadPhotos} onChange={(v) => listings.setOptions({ uploadPhotos: v })} /></div>
        <div className="form-row" title="Optional. With your catbox userhash the photos are kept in your catbox account."><span>catbox userhash</span><div className="field" style={{ width: 220 }}><input type="password" value={hash} placeholder="optional" onChange={(e) => setHash(e.target.value)} onBlur={() => listings.setUserhash(hash)} /></div></div>
        <div className="tiny faint">eBay copies each photo from its link when it creates the listing. Each photo is uploaded once; the link is remembered.</div>
        <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn gold" onClick={async () => { await listings.setUserhash(hash); onClose() }}>Done</button></div>
      </div>
    </div>
  )
}
