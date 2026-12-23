import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, Camera, Crop, ClipboardPaste, Download, ExternalLink, ImagePlus, KeyRound, Layers, Plus, Printer, RotateCcw, ScanLine, Search, ShoppingBag, Smartphone, Sparkles, Trash2, Video } from 'lucide-react'
import { bridge } from '../engine/bridge'
import { cardSubtitle, conditionShort, priceMap, VariantName } from '../engine/models'
import { Edition } from '../engine/editions'
import { chosenCard, claude, readCondition, readIsJapanese, readSlab, ScanCard, scanEdition, scanPrice, scanVariant, scans, statusBusy, statusLabel } from '../engine/photoid'
import { session } from '../engine/session'
import { Money, settings } from '../engine/settings'
import { sound } from '../engine/sound'
import { CardThumb, EmptyState, Eyebrow, Modal, RemoteImage, Spinner, Tag, useStores } from './common'
import { cardFields } from '../engine/labelstore'
import { listings } from '../engine/listings'
import { cardIndex } from '../engine/recognizer'
import { CameraSheet, CropSheet, ScannerSheet } from './Capture'
import { PriceLabelSheet } from './Labels'

function readFile(file: File): Promise<{ name: string; dataURL: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ name: file.name, dataURL: String(reader.result) })
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

async function addFiles(files: FileList | File[]) {
  const images = [...files].filter((f) => f.type.startsWith('image/'))
  if (images.length) await scans.addFiles(await Promise.all(images.map(readFile)))
}

const confidenceColor = (c?: string) => (c === 'high' ? 'var(--up)' : c === 'low' ? 'var(--down)' : 'var(--premium)')

export function PhotoID() {
  useStores(scans, claude, session, settings, cardIndex)
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [phone, setPhone] = useState(false)
  const [camera, setCamera] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [cropping, setCropping] = useState(false)
  useEffect(() => { cardIndex.load() }, [])

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if ((event.target as HTMLElement)?.tagName === 'INPUT' || (event.target as HTMLElement)?.tagName === 'TEXTAREA') return
      const files = [...(event.clipboardData?.files ?? [])]
      if (files.length) addFiles(files)
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  }, [])

  const photo = scans.selectedPhoto
  const card = scans.selectedCard
  const total = scans.allCards.reduce((s, c) => s + (scanPrice(c) ?? 0), 0)

  const matched = scans.allCards.filter((c) => chosenCard(c))
  return (
    <div
      className="screen"
      style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files) }}
    >
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = '' }} />
      <div className="row base spread wrap" style={{ padding: '44px 28px 14px', gap: 10 }}>
        <div>
          <h1 className="h1">Photo ID</h1>
          <div className="sub">Photos, camera or scanner. Cards are recognised on this PC against {cardIndex.count ? `${cardIndex.count.toLocaleString()} cards` : 'every card'} on TCGplayer; Claude helps with the hard ones.</div>
        </div>
        <div className="row wrap">
          {scans.photos.length > 0 && <button className="btn no-drag" onClick={async () => { if (await bridge.saveText('Photo ID.csv', scans.spreadsheet())) session.showBanner('Saved the spreadsheet.', false, 'success') }}><Download size={14} /> Export CSV</button>}
          {scans.photos.length > 0 && <button className="btn no-drag" disabled={scans.photos.every((p) => statusBusy(p.status))} onClick={() => scans.clear()}><Trash2 size={14} /> Clear</button>}
          {scans.allCards.some((c) => chosenCard(c)) && (
            <button className="btn no-drag" disabled={!scans.allCards.some((c) => chosenCard(c) && !c.actions.has('bundle'))} title="Every recognised card from every photo and scan (cards already in the bundle are skipped)" onClick={() => addAllToBundle(scans.allCards.filter((c) => chosenCard(c)))}>
              <Layers size={14} /> {scans.allCards.some((c) => chosenCard(c) && !c.actions.has('bundle')) ? `Add all ${scans.allCards.filter((c) => chosenCard(c) && !c.actions.has('bundle')).length} to bundle` : 'All in bundle'}
            </button>
          )}
          {scans.photos.length > 0 && <button className="btn no-drag" onClick={() => setCropping(true)}><Crop size={14} /> Crop</button>}
          <button className="btn no-drag" onClick={() => setScanning(true)}><ScanLine size={14} /> Scanner</button>
          <button className="btn no-drag" onClick={() => setCamera(true)}><Video size={14} /> Camera</button>
          <button className="btn no-drag" onClick={() => setPhone(true)}><Smartphone size={14} /> From phone</button>
          <button className="btn no-drag" onClick={async () => {
            try {
              const items = await navigator.clipboard.read()
              const files: File[] = []
              for (const item of items) for (const type of item.types) if (type.startsWith('image/')) files.push(new File([await item.getType(type)], `Pasted ${new Date().toLocaleTimeString()}.png`, { type }))
              if (files.length) addFiles(files)
              else session.showBanner('The clipboard has no image. Copy a photo first, or press Ctrl+V here.', true)
            } catch { session.showBanner('Press Ctrl+V here to paste a photo.', true) }
          }}><ClipboardPaste size={14} /> Paste</button>
          <button className="btn gold no-drag" onClick={() => input.current?.click()}><ImagePlus size={14} /> Choose photos</button>
        </div>
      </div>

      {cardIndex.state === 'loading' && <div className="row small faint" style={{ margin: '0 28px 10px' }}><Spinner size={12} /> {cardIndex.message}</div>}
      {cardIndex.state === 'failed' && (
        <div className="card row" style={{ margin: '0 28px 14px', gap: 12, borderColor: 'rgba(255,107,107,0.35)' }}>
          <div className="grow small">The offline card index couldn’t load: {cardIndex.message}{claude.hasKey ? ' Photos go to Claude for now.' : ''}</div>
          <button className="btn small" onClick={() => cardIndex.load(true)}>Try again</button>
        </div>
      )}
      {!claude.hasKey && cardIndex.state !== 'failed' && (
        <div className="row small faint" style={{ margin: '0 28px 12px', gap: 8 }}>
          <KeyRound size={14} className="premium" />
          <span className="grow">Optional: add a Claude API key in Settings → Photo ID so Claude can read the cards the offline recognizer isn’t sure about.</span>
          <button className="btn small" onClick={() => session.set('settingsOpen', true)}>Add key</button>
        </div>
      )}

      {!scans.photos.length ? (
        <div style={{ padding: '0 28px' }}>
          <div className={`drop-zone ${over ? 'over' : ''}`} style={{ padding: 50 }}>
            <div className="empty" style={{ padding: 0 }}>
              <div className="glyph"><Camera size={28} /></div>
              <h3>Drop card photos here</h3>
              <p>A single card, a few cards laid out with a little space between them, or a scanner page. Each card is recognised and matched, then you can add it to your collection, print a price label or list it on eBay.</p>
              <div className="row"><button className="btn gold" onClick={() => input.current?.click()}>Choose photos</button><button className="btn" onClick={() => setCamera(true)}>Use the camera</button><button className="btn" onClick={() => setScanning(true)}>Scan</button></div>
            </div>
          </div>
        </div>
      ) : (
        <div className="row top" style={{ flex: 1, minHeight: 0, gap: 0, borderTop: '1px solid var(--line)' }}>
          <div style={{ width: 300, flex: 'none', overflow: 'auto', padding: 12, borderRight: '1px solid var(--line)', height: '100%' }}>
            <div className={`drop-zone ${over ? 'over' : ''}`} style={{ padding: 12, marginBottom: 10 }}>
              <span className="small muted">Drop more photos here</span>
            </div>
            {scans.allCards.length > 0 && <div className="row spread small" style={{ padding: '0 8px 8px' }}><span className="faint">{scans.allCards.length} cards</span><span className="num gold" style={{ fontWeight: 700 }}>{Money.usd(total)}</span></div>}
            {matched.length > 0 && (
              <div className="row spread small" style={{ padding: '0 8px 10px', gap: 6 }}>
                <span className="faint">All cards</span>
                <EditionButtons value={matched.every((c) => scanEdition(c) === '1st') ? '1st' : matched.every((c) => scanEdition(c) === 'unlimited') ? 'unlimited' : undefined} onPick={(e) => scans.setEdition(matched.map((c) => c.id), e)} />
              </div>
            )}
            {scans.photos.filter((p) => !isPairedBack(p)).map((p) => (
              <div key={p.id}>
                <button className={`photo-row no-drag ${scans.selection && 'photo' in scans.selection && scans.selection.photo === p.id ? 'on' : ''}`} onClick={() => { sound.play('select'); scans.select({ photo: p.id }) }}>
                  <img src={p.preview} alt="" />
                  <div className="grow">
                    <div className="ellipsis" style={{ fontWeight: 600 }}>{p.name}</div>
                    {p.pairedWith && p.cardIDs.length > 0 && <div className="tiny faint">Fronts and backs</div>}
                    <div className="tiny row" style={{ color: p.status.kind === 'failed' ? 'var(--down)' : p.status.kind === 'done' ? 'var(--up)' : 'var(--muted)', gap: 5 }}>
                      {statusBusy(p.status) && <Spinner size={10} />}<span className="clamp2">{statusLabel(p.status)}</span>
                    </div>
                  </div>
                </button>
                {p.cardIDs.map((id, index) => {
                  const c = scans.cards.get(id)
                  if (!c) return null
                  const chosen = chosenCard(c)
                  const price = scanPrice(c)
                  return (
                    <button key={id} className={`card-row no-drag ${scans.selection && 'card' in scans.selection && scans.selection.card === id ? 'on' : ''}`} onClick={() => { sound.play('select'); scans.select({ card: id }) }}>
                      <span className="tiny faint num" style={{ width: 14 }}>{index + 1}</span>
                      <CardThumb src={chosen?.images?.small ?? c.crop} width={26} />
                      <div className="grow">
                        <div className="small ellipsis" style={{ fontWeight: 600 }}>{chosen?.name ?? c.read.name}</div>
                        <div className="tiny faint ellipsis">{scanEdition(c) === '1st' && <span className="gold" style={{ fontWeight: 700 }}>1st Ed · </span>}{c.matching ? 'Matching…' : chosen ? `${chosen.set.name}` : 'No match yet'}</div>
                      </div>
                      <span style={{ width: 6, height: 6, borderRadius: 3, background: confidenceColor(c.read.confidence), flex: 'none' }} title={`Confidence: ${c.read.confidence ?? 'unknown'}`} />
                      {price !== undefined && <span className="num tiny" style={{ fontWeight: 700 }}>{Money.usd(price)}</span>}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
          <div style={{ flex: 1, overflow: 'auto', padding: 20, height: '100%' }}>
            {card ? <ScanCardDetail card={card} /> : photo ? <PhotoDetail photoID={photo.id} /> : <div className="small faint">Select a photo or a card.</div>}
          </div>
        </div>
      )}
      {phone && <PhoneSheet onClose={() => setPhone(false)} />}
      {camera && <CameraSheet onClose={() => setCamera(false)} />}
      {scanning && <ScannerSheet onClose={() => setScanning(false)} />}
      {cropping && <CropSheet photoID={scans.selection && 'photo' in scans.selection ? scans.selection.photo : undefined} onClose={() => setCropping(false)} />}
    </div>
  )
}

function EditionButtons({ value, onPick }: { value?: Edition; onPick: (edition: Edition) => void }) {
  return (
    <div className="pills no-drag">
      {([['unlimited', 'Not 1st Ed'], ['1st', '1st Edition']] as [Edition, string][]).map(([id, title]) => (
        <button key={id} className="pill" style={value === id ? { background: 'var(--gold)', color: 'var(--ink)' } : undefined} onClick={() => onPick(id)}>{title}</button>
      ))}
    </div>
  )
}

function PhotoDetail({ photoID }: { photoID: string }) {
  useStores(scans)
  const [cropping, setCropping] = useState(false)
  const photo = scans.photos.find((p) => p.id === photoID)
  if (!photo) return null
  const cards = photo.cardIDs.map((id) => scans.cards.get(id)).filter((c): c is ScanCard => !!c)
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row spread">
        <div>
          <div style={{ font: '600 18px var(--display)' }}>{photo.name}</div>
          <div className="small faint">{statusLabel(photo.status)}{photo.method === 'offline' ? ' · recognised on this PC' : photo.method === 'claude' ? ' · read by Claude' : ''}{photo.tokens ? ` · ${photo.tokens.toLocaleString()} tokens` : ''}</div>
        </div>
        <div className="row">
          {photo.method === 'offline' && claude.hasKey && <button className="btn small" disabled={statusBusy(photo.status)} title="Send this photo to Claude instead" onClick={() => scans.askClaude(photo.id)}><Sparkles size={13} /> Ask Claude</button>}
          <button className="btn small" disabled={statusBusy(photo.status)} onClick={() => setCropping(true)}><Crop size={13} /> Crop{photo.crop ? 'ped' : ''}</button>
          <button className="btn small" disabled={statusBusy(photo.status)} onClick={() => scans.retry(photo.id)}><RotateCcw size={13} /> Read again</button>
          <button className="btn small danger" onClick={() => scans.remove(photo.id)}><Trash2 size={13} /> Remove</button>
        </div>
      </div>
      <div style={{ position: 'relative', alignSelf: 'flex-start', maxWidth: '100%' }}>
        <img src={photo.source} style={{ maxWidth: '100%', maxHeight: 'calc(100vh - 300px)', borderRadius: 12, display: 'block' }} alt="" />
        {cards.map((c, i) => c.read.bounding_box && (
          <div key={c.id} className="box-overlay" style={{ left: `${c.read.bounding_box.x * 100}%`, top: `${c.read.bounding_box.y * 100}%`, width: `${c.read.bounding_box.width * 100}%`, height: `${c.read.bounding_box.height * 100}%` }} onClick={() => scans.select({ card: c.id })} title={c.read.name}>
            <span>{i + 1}</span>
          </div>
        ))}
      </div>
      {photo.notes && <div className="caption">{photo.notes}</div>}
      {cards.length > 0 && (
        <div className="row wrap">
          <button className="btn gold small" onClick={() => addAllToBundle(cards)}><Layers size={13} /> Add all to bundle</button>
          <BulkActions cards={cards} />
        </div>
      )}
      {cropping && <CropSheet photoID={photo.id} onClose={() => setCropping(false)} />}
    </div>
  )
}

function ScanCardDetail({ card }: { card: ScanCard }) {
  useStores(scans, session, settings)
  const [query, setQuery] = useState('')
  const [label, setLabel] = useState(false)
  const chosen = chosenCard(card)
  const read = card.read
  const slab = readSlab(read)
  const condition = readCondition(read)
  const variant = scanVariant(card)
  const edition = scanEdition(card)
  const price = scanPrice(card)
  return (
    <div className="row top" style={{ gap: 20 }}>
      <div className="col" style={{ width: 220, flex: 'none', gap: 10 }}>
        {card.crop && <div><Eyebrow>In the photo</Eyebrow><img src={card.crop} style={{ width: '100%', borderRadius: 10, marginTop: 6 }} alt="" /></div>}
        {card.backCrop && <div><Eyebrow>Back</Eyebrow><img src={card.backCrop} style={{ width: '100%', borderRadius: 10, marginTop: 6 }} alt="" /></div>}
        {!card.photoPaths[0] && !card.matching && <div className="small down">This card’s photo isn’t saved. <button className="btn small no-drag" onClick={() => scans.savePhotosAgain(card.photoID)}>Save it now</button></div>}
        {card.photoPaths[0] && <button className="btn small no-drag" onClick={() => bridge.showInFolder(card.photoPaths[0])}>Show scan in folder</button>}
        {chosen && <div><Eyebrow>TCGplayer</Eyebrow><div style={{ marginTop: 6, borderRadius: 10, overflow: 'hidden' }}><RemoteImage key={chosen.id} src={chosen.images?.large} className="whole" /></div></div>}
      </div>
      <div className="col grow" style={{ gap: 14 }}>
        <div>
          <div className="row"><div style={{ font: '700 21px var(--display)' }}>{chosen?.name ?? read.name}</div>{readIsJapanese(read) && <Tag color="premium">JP</Tag>}</div>
          <div className="small muted">{chosen ? cardSubtitle(chosen) : 'Not matched yet'}</div>
          {price !== undefined && <div className="num gold" style={{ fontSize: 22, fontWeight: 700, marginTop: 6 }}>{Money.usd(price)}</div>}
        </div>
        {chosen && (
          <div className="col" style={{ gap: 6 }}>
            <div className="row" style={{ gap: 8 }}>
              <EditionButtons value={edition} onPick={(e) => scans.setEdition([card.id], e)} />
              {card.pricing ? <span className="row small faint" style={{ gap: 6 }}><Spinner size={12} /> Getting its price…</span> : <span className="small faint">{VariantName.display(variant!)}</span>}
            </div>
            {edition === '1st' && !card.pricing && price === undefined && <div className="caption">No 1st Edition price was found on TCGplayer. Type one in the bundle or on the eBay list, and check the match is the right set.</div>}
          </div>
        )}
        {chosen && (
          <div className="row wrap">
            <button className="btn gold" onClick={() => { session.beginAdd(chosen, variant, slab === 'Raw' ? condition : 'Near Mint', slab, { key: scans.keyOf(card), photoPaths: card.photoPaths }); scans.mark(card.id, 'add') }}><Plus size={14} /> {card.actions.has('add') ? 'Add again' : 'Add to collection'}</button>
            <button className="btn" onClick={() => { session.addToBundle(chosen, variant, slab !== 'Raw' ? undefined : undefined, { condition: slab === 'Raw' && condition !== 'Near Mint' ? condition : undefined, grade: slab === 'Raw' ? undefined : slab, photoPaths: card.photoPaths, scanKey: scans.keyOf(card) }); scans.mark(card.id, 'bundle'); sound.play('coin') }}><Layers size={14} /> {card.actions.has('bundle') ? 'In bundle' : 'Add to bundle'}</button>
            <button className="btn" onClick={() => { session.addToTrade(chosen); scans.mark(card.id, 'trade') }}><ArrowLeftRight size={14} /> Take in trade</button>
            <button className="btn" onClick={() => setLabel(true)}><Printer size={14} /> Price label</button>
            <button className="btn" onClick={() => { listings.addCard(chosen, { variant, condition: slab === 'Raw' ? condition : undefined, photoPaths: card.photoPaths, scanKey: scans.keyOf(card) }); scans.mark(card.id, 'ebay'); sound.play('coin'); session.showBanner('Added to the eBay list.', false, 'coin') }}><ShoppingBag size={14} /> {card.actions.has('ebay') ? 'On eBay list' : 'List on eBay'}</button>
            <button className="btn" onClick={() => { session.search(chosen.name); session.selectCard(chosen); session.go('research') }}><Search size={14} /> Research</button>
            {chosen.tcgplayer?.url && <button className="btn" onClick={() => bridge.openExternal(chosen.tcgplayer!.url!)}><ExternalLink size={14} /></button>}
          </div>
        )}
        <div className="col" style={{ gap: 8 }}>
          <div className="row spread"><Eyebrow>Other matches</Eyebrow>{card.matching && <Spinner size={12} />}</div>
          {card.candidates.length > 0 ? (
            <div className="candidate-strip">
              {card.candidates.map((c) => (
                <button key={c.id} className={`candidate no-drag ${c.id === card.chosenID ? 'on' : ''}`} onClick={() => scans.choose(c, card.id)} title={`${c.name} · ${cardSubtitle(c)}`}>
                  <img src={c.images?.small} alt="" loading="lazy" />
                  <div className="tiny ellipsis" style={{ marginTop: 3 }}>{c.set.name}</div>
                </button>
              ))}
            </div>
          ) : !card.matching && <div className="small faint">TCGplayer found nothing for what Claude read. Search below.</div>}
          <div className="field"><Search size={14} className="faint" /><input placeholder="Search TCGplayer for the right card" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && query.trim() && scans.match(card.id, query)} /></div>
        </div>
        <div className="card col" style={{ gap: 6 }}>
          <div className="row spread">
            <Eyebrow>{card.matches ? 'Recognised on this PC' : 'What Claude read'}</Eyebrow>
            <button className="btn small no-drag" disabled={card.asking || card.matching} title={claude.hasKey ? 'Send just this card’s picture to Claude and match its answer on TCGplayer' : 'Needs a Claude API key (Settings → Photo ID)'} onClick={() => scans.askClaudeForCard(card.id)}>
              {card.asking ? <Spinner size={12} /> : <Sparkles size={13} />} {card.asking ? 'Asking Claude…' : card.matches ? 'Ask Claude instead' : 'Ask Claude again'}
            </button>
          </div>
          {[
            ['Name', read.name + (read.name_printed ? ` (${read.name_printed})` : '')],
            ['Number', read.number],
            ['Set', [read.set_name, read.set_code].filter(Boolean).join(' · ')],
            ['Rarity', read.rarity],
            ['Finish', read.variant],
            ['Language', read.language],
            ['Condition', slab === 'Raw' ? `${conditionShort(condition)}${read.condition?.notes ? ` — ${read.condition.notes}` : ''}` : undefined],
            ['Graded', read.graded ? [read.graded.company, read.graded.grade, read.graded.cert_number && `#${read.graded.cert_number}`].filter(Boolean).join(' ') : undefined],
            ['Confidence', read.confidence],
            ['Notes', read.notes]
          ].filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="stat small"><span>{k}</span><span className="selectable" style={{ textAlign: 'right', color: k === 'Confidence' ? confidenceColor(read.confidence) : undefined }}>{v}</span></div>
          ))}
        </div>
      </div>
      {label && chosen && <PriceLabelSheet items={[{ title: `${chosen.name} · ${chosen.set.name}`, fields: cardFields(chosen, variant) }]} onClose={() => setLabel(false)} />}
    </div>
  )
}

/** A page of card backs that has been matched to its fronts: its pictures live on the front cards. */
function isPairedBack(p: { pairedWith?: string; scan?: { side: string }; status: { kind: string } }) {
  return p.scan?.side === 'back' && !!p.pairedWith && p.status.kind !== 'failed'
}

/** Adds recognised cards to the bundle with their printing, condition and grade. Cards already added are skipped. */
function addAllToBundle(cards: ScanCard[]) {
  let added = 0
  for (const c of cards) {
    const chosen = chosenCard(c)
    if (!chosen || c.actions.has('bundle')) continue
    session.addToBundle(chosen, scanVariant(c), undefined, { condition: readSlab(c.read) === 'Raw' && readCondition(c.read) !== 'Near Mint' ? readCondition(c.read) : undefined, grade: readSlab(c.read) === 'Raw' ? undefined : readSlab(c.read), photoPaths: c.photoPaths, scanKey: scans.keyOf(c) })
    scans.mark(c.id, 'bundle')
    added++
  }
  sound.play(added ? 'coin' : 'tap')
  session.showBanner(added ? `Added ${added} ${added === 1 ? 'card' : 'cards'} to the bundle.` : 'Those cards are already in the bundle.', false, added ? 'coin' : undefined)
}

function BulkActions({ cards }: { cards: ScanCard[] }) {
  const [label, setLabel] = useState(false)
  const chosen = cards.map((c) => ({ c, card: chosenCard(c) })).filter((x) => !!x.card)
  if (!chosen.length) return null
  return (
    <>
      <button className="btn small" onClick={() => setLabel(true)}><Printer size={13} /> Price labels</button>
      <button className="btn small" onClick={() => {
        for (const { c, card } of chosen) {
          listings.addCard(card!, { variant: scanVariant(c), condition: readSlab(c.read) === 'Raw' ? readCondition(c.read) : undefined, photoPaths: c.photoPaths, scanKey: scans.keyOf(c) })
          scans.mark(c.id, 'ebay')
        }
        sound.play('coin')
        session.showBanner(`Added ${chosen.length} ${chosen.length === 1 ? 'card' : 'cards'} to the eBay list.`, false, 'coin')
      }}><ShoppingBag size={13} /> List all on eBay</button>
      {label && <PriceLabelSheet items={chosen.map(({ c, card }) => ({ title: `${card!.name} · ${card!.set.name}`, fields: cardFields(card!, scanVariant(c)) }))} onClose={() => setLabel(false)} />}
    </>
  )
}

function PhoneSheet({ onClose }: { onClose: () => void }) {
  const [link, setLink] = useState<{ url: string; qr: string }>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    bridge.phoneStart().then(setLink).catch((e) => setError(e?.message ?? String(e)))
  }, [])
  return (
    <Modal onClose={onClose}>
      <h2>Send photos from your phone</h2>
      <div className="caption">Scan this with your phone’s camera while it’s on the same Wi-Fi as this PC. Photos you take there go straight into Photo ID.</div>
      {error ? <div className="small down">{error}</div> : link ? (
        <div className="col" style={{ alignItems: 'center', gap: 10 }}>
          <img className="qr" src={link.qr} alt="QR code" />
          <div className="tiny faint selectable">{link.url}</div>
          <div className="tiny faint">If Windows asks whether Emeralda Tracker can use private networks, allow it so your phone can reach this page.</div>
        </div>
      ) : <div className="row small faint"><Spinner size={12} /> Opening a page for your phone…</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Done</button></div>
    </Modal>
  )
}

export function listenForPhonePhotos() {
  bridge.onPhonePhoto((photo) => {
    scans.addFiles([photo])
    session.go('photo')
  })
}

export { EmptyState }
