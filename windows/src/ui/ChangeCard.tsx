import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { cleanName } from '../engine/labelstore'
import { library } from '../engine/library'
import { listings } from '../engine/listings'
import { cardSubtitle, Lot, lotNumberLabel, NEAR_MINT, priceMap, RemoteCard, resolveCondition, resolveGrade, VariantName } from '../engine/models'
import { BundleLine, session } from '../engine/session'
import { Money } from '../engine/settings'
import { sound } from '../engine/sound'
import { search, standardOptions } from '../engine/tcgplayer'
import { CardThumb, Modal, Select, Spinner } from './common'

/** Finds the right card on TCGplayer and hands it back with its printing. */
function ChangeCardSheet({ name, detail, image, note, variant: wanted, onPick, onClose }: { name: string; detail: string; image?: string; note: string; variant: string; onPick: (card: RemoteCard, variant: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState(cleanName(name))
  const [asked, setAsked] = useState(cleanName(name))
  const [found, setFound] = useState<RemoteCard[]>([])
  const [state, setState] = useState<'searching' | 'done' | 'failed'>('searching')
  const [picked, setPicked] = useState<RemoteCard>()
  const [variant, setVariant] = useState(wanted)
  useEffect(() => {
    let current = true
    if (!asked.trim()) { setFound([]); setState('done'); return }
    setState('searching')
    search(asked, { limit: 48, options: standardOptions() })
      .then(([, page]) => { if (current) { setFound(page.data); setState('done') } })
      .catch(() => { if (current) { setFound([]); setState('failed') } })
    return () => { current = false }
  }, [asked])
  useEffect(() => {
    if (query === asked) return
    const timer = setTimeout(() => setAsked(query), 450)
    return () => clearTimeout(timer)
  }, [query])
  const keys = picked ? VariantName.sorted(Object.keys(priceMap(picked))) : []
  const choices = keys.length ? keys : ['normal']
  const price = picked ? priceMap(picked)[variant]?.market : undefined
  return (
    <Modal wide onClose={onClose}>
      <h2>Change card</h2>
      <div className="row" style={{ gap: 12 }}>
        <CardThumb src={image} width={44} />
        <div style={{ minWidth: 0 }}><div className="tiny faint">Now</div><div className="ellipsis" style={{ fontWeight: 600 }}>{name}</div><div className="tiny faint ellipsis">{detail}</div></div>
      </div>
      <div className="caption">{note}</div>
      <div className="field"><Search size={14} className="faint" /><input autoFocus placeholder="Name, set or number, e.g. Dewgong 097/094" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setAsked(query)} />{state === 'searching' && <Spinner size={13} />}</div>
      <div className="change-grid">
        {found.map((c) => (
          <button key={c.id} className={`candidate no-drag ${picked?.id === c.id ? 'on' : ''}`} style={{ width: 'auto' }} title={`${c.name} · ${cardSubtitle(c)}`} onClick={() => {
            sound.play('select')
            setPicked(c)
            setVariant(priceMap(c)[wanted] ? wanted : VariantName.defaultFor(c))
          }}>
            <img src={c.images?.small} alt="" loading="lazy" />
            <div className="tiny ellipsis" style={{ marginTop: 3, fontWeight: 600 }}>{c.name}</div>
            <div className="tiny faint ellipsis">{cardSubtitle(c)}</div>
          </button>
        ))}
      </div>
      {!found.length && state !== 'searching' && <div className="small faint">{state === 'failed' ? 'TCGplayer couldn’t be reached. Check the internet and try again.' : 'Nothing found. Try fewer words, or the card number.'}</div>}
      <div className="row spread wrap">
        <div className="row small" style={{ minWidth: 0 }}>
          {picked && choices.length > 1 && <Select value={variant} onChange={setVariant} options={choices.map((k) => ({ id: k, title: VariantName.display(k) }))} />}
          {picked && <span className="muted">{price !== undefined ? `Market ${Money.usd(price)}` : 'No market price'}</span>}
        </div>
        <div className="row">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn gold" disabled={!picked} onClick={() => { if (picked) { session.detailCache.set(picked.id, picked); onPick(picked, variant); onClose() } }}>Change to this card</button>
        </div>
      </div>
    </Modal>
  )
}

/** A card already in inventory: same lot and SKU, different card. */
export function ChangeLotCard({ lot, onClose }: { lot: Lot; onClose: () => void }) {
  return <ChangeCardSheet name={lot.name} detail={`${lot.setName} · ${lotNumberLabel(lot)}`} image={lot.imageSmall} variant={lot.variant} onClose={onClose}
    note="The SKU, photos, cost, quantity and condition stay. The market price updates to the new card, and a listing price you typed for the old one is cleared."
    onPick={(card, variant) => {
      const message = library.changeCard(lot.id, card, variant)
      if (!message) return
      const changed = library.lots.find((l) => l.id === lot.id)!
      listings.changeCard(changed, session.price(changed))
      if (resolveGrade(changed.grade) === 'Raw' && resolveCondition(changed.condition) !== NEAR_MINT) {
        session.ensureConditions(card.id, session.listingLanguage(card.id), variant).then(() => {
          const now = library.lots.find((l) => l.id === lot.id)
          if (now?.cardID === card.id) listings.changeCard(now, session.price(now))
        }).catch(() => undefined)
      }
      sound.play('success')
      session.showBanner(message, false, 'success')
    }} />
}

/** A card in the open bundle. Slabs keep their typed market. */
export function ChangeLineCard({ line, onClose }: { line: BundleLine; onClose: () => void }) {
  return <ChangeCardSheet name={line.card.name} detail={cardSubtitle(line.card)} image={line.card.images?.small} variant={line.variant} onClose={onClose}
    note="Photos, quantity, grade and condition stay. The market price updates to the new card."
    onPick={(card, variant) => {
      session.updateBundleLine(line.id, (l) => ({ ...l, card, variant, estimate: resolveGrade(l.grade) === 'Raw' ? undefined : l.estimate }))
      sound.play('success')
    }} />
}
