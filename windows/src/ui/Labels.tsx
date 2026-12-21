import { useEffect, useMemo, useRef, useState } from 'react'
import { Barcode, Bluetooth, BluetoothOff, Copy, Download, FileUp, Image as ImageIcon, Plus, Printer, QrCode, Save, Square, Trash2, Type, Unplug } from 'lucide-react'
import { bridge } from '../engine/bridge'
import { labels } from '../engine/labelstore'
import { defaultDesign, defaultPriceTemplate, defaultSkuTemplate, LabelDesign, LabelItem, lengthPx, newItem, PLACEHOLDERS, previewDataURL, renderLabel, Rendered, SAMPLE_FIELDS } from '../engine/labels'
import { session } from '../engine/session'
import { sound } from '../engine/sound'
import { Eyebrow, Modal, Select, SlidingPills, Spinner, Stepper, Toggle, useStores } from './common'

const SCALE = 3
const FONTS = [
  { id: 'sans-serif', title: 'Sans' }, { id: 'serif', title: 'Serif' }, { id: 'monospace', title: 'Mono' },
  { id: 'Arial Black', title: 'Heavy' }, { id: 'Comic Sans MS', title: 'Fun' }
]
const FORMATS = ['CODE128', 'CODE39', 'EAN13', 'UPC', 'ITF'].map((id) => ({ id, title: id }))

type Mode = 'label' | 'price' | 'sku'

export function Labels() {
  useStores(labels)
  const [mode, setMode] = useState<Mode>('price')
  const [selected, setSelected] = useState<string | null>(null)
  const [rendered, setRendered] = useState<Rendered>()
  const [copies, setCopies] = useState(1)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState('')
  const drag = useRef<{ id: string; x: number; y: number; ox: number; oy: number } | null>(null)
  const design = mode === 'price' ? labels.settings.priceTemplate : mode === 'sku' ? labels.settings.skuTemplate : labels.settings.current

  const setDesign = (change: (d: LabelDesign) => void) => labels.update((s) => change(mode === 'price' ? s.priceTemplate : mode === 'sku' ? s.skuTemplate : s.current))
  const setItem = (id: string, change: Partial<LabelItem>) => setDesign((d) => { d.items = d.items.map((it) => (it.id === id ? ({ ...it, ...change } as LabelItem) : it)) })

  const designKey = JSON.stringify(design)
  useEffect(() => {
    let alive = true
    renderLabel(design, mode !== 'label' ? SAMPLE_FIELDS : null).then((r) => alive && setRendered(r))
    return () => { alive = false }
  }, [designKey, mode])

  const preview = useMemo(() => (rendered ? previewDataURL(rendered, SCALE, selected) : ''), [rendered, selected])
  const item = design.items.find((it) => it.id === selected)

  const run = async (label: string, job: () => Promise<unknown>) => {
    setBusy(label)
    try { await job() } catch (error: any) { session.showBanner(error?.message ?? String(error), true) } finally { setBusy('') }
  }

  const hit = (event: React.MouseEvent) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const x = ((event.clientX - rect.left) / rect.width) * (rendered?.W ?? 1)
    const y = ((event.clientY - rect.top) / rect.height) * 96
    return { x, y }
  }

  return (
    <div className="screen" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div className="row base spread wrap" style={{ padding: '44px 28px 14px', gap: 10 }}>
        <div>
          <h1 className="h1">Labels</h1>
          <div className="sub">Design labels and price tags for the Anko / AumiLabel printer. Price labels fill in each card’s name, set and your list price.</div>
        </div>
        <div className="row wrap">
          <PrinterPill />
        </div>
      </div>

      <div className="row top" style={{ flex: 1, minHeight: 0, gap: 0, borderTop: '1px solid var(--line)' }}>
        <div className="col" style={{ flex: 1, overflow: 'auto', padding: 20, gap: 16, height: '100%' }}>
          <div className="row spread wrap">
            <SlidingPills<Mode> items={[{ id: 'price', title: 'Price label' }, { id: 'sku', title: 'SKU label' }, { id: 'label', title: 'Free label' }]} value={mode} onChange={(m) => { setMode(m); setSelected(null) }} />
            <div className="row wrap">
              {(['text', 'qr', 'barcode', 'image', 'box'] as const).map((kind) => {
                const Icon = { text: Type, qr: QrCode, barcode: Barcode, image: ImageIcon, box: Square }[kind]
                return <button key={kind} className="btn small no-drag" title={`Add ${kind}`} onClick={() => { const it = newItem(kind, design); setDesign((d) => { d.items = [...d.items, it] }); setSelected(it.id); sound.play('tap') }}><Icon size={13} /> {kind === 'qr' ? 'QR' : kind[0].toUpperCase() + kind.slice(1)}</button>
              })}
            </div>
          </div>

          <div className="card" style={{ alignSelf: 'flex-start', padding: 14, background: '#1b2420' }}>
            {preview ? (
              <img
                src={preview}
                draggable={false}
                style={{ width: (rendered?.W ?? 0) * SCALE, height: 96 * SCALE, display: 'block', cursor: drag.current ? 'grabbing' : 'pointer', borderRadius: 6, imageRendering: 'pixelated' }}
                onMouseDown={(e) => {
                  const p = hit(e)
                  const found = [...design.items].reverse().find((it) => { const b = rendered?.boxes[it.id]; return b && p.x >= b[0] && p.x <= b[0] + b[2] && p.y >= b[1] && p.y <= b[1] + b[3] })
                  setSelected(found?.id ?? null)
                  if (found) drag.current = { id: found.id, x: p.x, y: p.y, ox: found.x, oy: found.y }
                }}
                onMouseMove={(e) => {
                  if (!drag.current) return
                  const p = hit(e)
                  setItem(drag.current.id, { x: Math.round(drag.current.ox + p.x - drag.current.x), y: Math.round(drag.current.oy + p.y - drag.current.y) })
                }}
                onMouseUp={() => { drag.current = null }}
                onMouseLeave={() => { drag.current = null }}
                alt="Label preview"
              />
            ) : <Spinner />}
            <div className="tiny faint" style={{ marginTop: 8 }}>{design.lenMm} mm × 12 mm · {lengthPx(design)} × 96 dots · drag items to move them</div>
          </div>

          {mode !== 'label' && <div className="caption">{mode === 'sku' ? 'Each card in your collection has its own 10-digit SKU. The barcode is Code 128, which any barcode scanner reads; scanning it into Inventory’s search finds the card. ' : ''}Placeholders: <span className="selectable">{PLACEHOLDERS}</span>. The preview uses a sample card; printing fills in each card. Turn on “Shrink to fit” so long names stay on the label.</div>}

          <div className="row wrap">
            <Counter value={copies} min={1} max={50} onChange={setCopies} label="Copies" />
            <button className="btn gold no-drag" disabled={!!busy || labels.printing} onClick={() => run('print', async () => { await labels.print(design, [mode !== 'label' ? SAMPLE_FIELDS : null], copies); sound.play('success') })}>
              {busy === 'print' || labels.printing ? <Spinner size={13} /> : <Printer size={14} />} {mode !== 'label' ? 'Print a sample' : 'Print'}
            </button>
            <button className="btn no-drag" disabled={!!busy} onClick={() => run('feed', () => labels.feed())}>Feed</button>
            <button className="btn no-drag" disabled={!!busy} title="Finds the gap between labels so printing starts at the edge of the next label" onClick={() => run('cal', () => labels.calibrate(design.paper))}>Find label edge</button>
          </div>
          {mode !== 'label' && <div className="small muted">To print labels for your cards, select them in Inventory and choose “Labels”, or use “Label” on a card.</div>}

          <div className="card col" style={{ gap: 10 }}>
            <Eyebrow>Saved designs</Eyebrow>
            <div className="row wrap">
              <div className="field" style={{ width: 200 }}><input placeholder="Design name" value={name} onChange={(e) => setName(e.target.value)} /></div>
              <button className="btn small no-drag" disabled={!name.trim()} onClick={() => { labels.update((s) => { s.designs[name.trim()] = JSON.parse(JSON.stringify(design)) }); session.showBanner(`Saved “${name.trim()}”.`, false, 'success') }}><Save size={13} /> Save</button>
              <button className="btn small no-drag" onClick={() => run('import', async () => { const msg = await labels.importFile(); if (msg) session.showBanner(msg, false, 'success') })}><FileUp size={13} /> Import from Card Identifier…</button>
              <button className="btn small no-drag" onClick={async () => { if (await bridge.saveText(`${name.trim() || 'label'}.json`, JSON.stringify(design, null, 1))) session.showBanner('Saved the design file.', false, 'success') }}><Download size={13} /> Export</button>
              <button className="btn small no-drag" onClick={() => { setDesign((d) => Object.assign(d, mode === 'price' ? defaultPriceTemplate() : mode === 'sku' ? defaultSkuTemplate() : { ...defaultDesign(), items: [] })); setSelected(null) }}>{mode !== 'label' ? 'Reset template' : 'New blank'}</button>
            </div>
            {Object.keys(labels.settings.designs).length > 0 && (
              <div className="row wrap" style={{ gap: 6 }}>
                {Object.keys(labels.settings.designs).sort().map((n) => (
                  <span key={n} className="chip" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                    <button className="plain-button no-drag" title={`Use “${n}” ${mode === 'price' ? 'as the price label template' : mode === 'sku' ? 'as the SKU label template' : ''}`} onClick={() => { setDesign((d) => Object.assign(d, JSON.parse(JSON.stringify(labels.settings.designs[n])))); setName(n); setSelected(null); sound.play('select') }}>{n}</button>
                    <button className="plain-button no-drag faint" title="Delete" onClick={() => labels.update((s) => { delete s.designs[n] })}><Trash2 size={11} /></button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {labels.log.length > 0 && (
            <div className="card col" style={{ gap: 4 }}>
              <Eyebrow>Printer</Eyebrow>
              <div className="tiny faint selectable" style={{ whiteSpace: 'pre-wrap', maxHeight: 120, overflow: 'auto', fontFamily: 'Consolas, monospace' }}>{labels.log.slice(-12).join('\n')}</div>
            </div>
          )}
        </div>

        <div style={{ width: 320, flex: 'none', overflow: 'auto', padding: 16, borderLeft: '1px solid var(--line)', height: '100%' }} className="col">
          <Eyebrow>Label</Eyebrow>
          <div className="form-row"><span>Length (mm)</span><Counter value={design.lenMm} min={10} max={120} onChange={(v) => setDesign((d) => { d.lenMm = v })} /></div>
          <div className="form-row"><span>Paper</span><Select value={design.paper === '00' ? 'gap' : 'roll'} onChange={(v) => setDesign((d) => { d.paper = v === 'gap' ? '00' : '01' })} options={[{ id: 'gap', title: 'Labels with gaps' }, { id: 'roll', title: 'Continuous tape' }]} /></div>
          <div className="form-row"><span>Darkness</span><Counter value={design.density} min={1} max={15} onChange={(v) => setDesign((d) => { d.density = v })} /></div>
          {([['border', 'Border'], ['invert', 'White on black'], ['dither', 'Smooth photos'], ['flip', 'Flip 180°']] as const).map(([k, t]) => (
            <div key={k} className="form-row"><span>{t}</span><Toggle on={!!design[k]} onChange={(v) => setDesign((d) => { (d as any)[k] = v })} /></div>
          ))}

          <div style={{ height: 14 }} />
          <Eyebrow>Items</Eyebrow>
          <div className="col" style={{ gap: 4, marginTop: 6 }}>
            {design.items.map((it) => (
              <button key={it.id} className={`card-row no-drag ${selected === it.id ? 'on' : ''}`} onClick={() => setSelected(it.id)}>
                <span className="small grow ellipsis">{it.type === 'text' ? `“${it.text}”` : it.type === 'qr' ? `QR · ${it.data}` : it.type === 'barcode' ? `${it.format} · ${it.data}` : it.type === 'image' ? 'Picture' : 'Box'}</span>
              </button>
            ))}
            {!design.items.length && <div className="small faint">Add text, a QR code, a barcode, a picture or a box.</div>}
          </div>

          {item && <ItemEditor key={item.id} item={item} onChange={(c) => setItem(item.id, c)} onDelete={() => { setDesign((d) => { d.items = d.items.filter((x) => x.id !== item.id) }); setSelected(null) }} onDuplicate={() => { const copy = { ...item, id: Math.random().toString(16).slice(2, 9), x: item.x + 8, y: item.y + 4 }; setDesign((d) => { d.items = [...d.items, copy] }); setSelected(copy.id) }} />}

          <div style={{ height: 14 }} />
          <Eyebrow>Printing</Eyebrow>
          <div className="form-row"><span title="Adds (+) or removes (−) paper after each label">Feed adjust (mm)</span><Counter value={labels.settings.feedAdjMm} min={-10} max={10} step={0.5} onChange={(v) => labels.update((s) => { s.feedAdjMm = v })} /></div>
          <div className="form-row"><span title="On labels with gaps, finds the next label's edge after each one so small errors can't add up">Line up each label</span><Toggle on={labels.settings.realign} onChange={(v) => labels.update((s) => { s.realign = v })} /></div>
          <div className="form-row"><span>Feed before the first</span><Toggle on={labels.settings.prefeed} onChange={(v) => labels.update((s) => { s.prefeed = v })} /></div>
        </div>
      </div>
    </div>
  )
}

/** A number with − / + buttons and the value between them. */
export function Counter({ value, min, max, step = 1, onChange, label, suffix = '' }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; label?: string; suffix?: string }) {
  return <Stepper value={value} min={min} max={max} step={step} onChange={(v) => onChange(Math.round(v * 100) / 100)} label={<span className="num small" style={{ minWidth: 34, textAlign: 'right', display: 'inline-block' }}>{label ? `${label} ` : ''}{value}{suffix}</span>} />
}

function Num({ label, value, onChange, min = -500, max = 2000, step = 1 }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number }) {
  return (
    <div className="form-row"><span>{label}</span>
      <div className="field" style={{ width: 90 }}><input type="number" value={Number.isFinite(value) ? value : 0} min={min} max={max} step={step} onChange={(e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v))) }} /></div>
    </div>
  )
}

function ItemEditor({ item, onChange, onDelete, onDuplicate }: { item: LabelItem; onChange: (c: Partial<LabelItem>) => void; onDelete: () => void; onDuplicate: () => void }) {
  const file = useRef<HTMLInputElement>(null)
  return (
    <div className="card col" style={{ gap: 6, marginTop: 10 }}>
      <div className="row spread"><Eyebrow>{item.type === 'qr' ? 'QR code' : item.type[0].toUpperCase() + item.type.slice(1)}</Eyebrow>
        <div className="row" style={{ gap: 4 }}>
          <button className="icon-btn no-drag" title="Duplicate" onClick={onDuplicate}><Copy size={13} /></button>
          <button className="icon-btn no-drag" title="Delete" onClick={onDelete}><Trash2 size={13} /></button>
        </div>
      </div>
      {item.type === 'text' && <>
        <textarea className="field" rows={2} value={item.text} onChange={(e) => onChange({ text: e.target.value })} style={{ resize: 'vertical', padding: 8 }} />
        <Num label="Size" value={item.size} min={4} max={96} onChange={(v) => onChange({ size: v })} />
        <div className="form-row"><span>Font</span><Select value={item.font} onChange={(v) => onChange({ font: v })} options={FONTS.some((f) => f.id === item.font) ? FONTS : [...FONTS, { id: item.font, title: item.font }]} /></div>
        <div className="form-row"><span>Align</span><Select value={item.align ?? 'center'} onChange={(v) => onChange({ align: v })} options={[{ id: 'left', title: 'Left' }, { id: 'center', title: 'Centre' }, { id: 'right', title: 'Right' }]} /></div>
        <div className="form-row"><span>Bold</span><Toggle on={!!item.bold} onChange={(v) => onChange({ bold: v })} /></div>
        <div className="form-row"><span>Shrink to fit</span><Toggle on={!!item.fit} onChange={(v) => onChange({ fit: v })} /></div>
      </>}
      {item.type === 'qr' && <>
        <div className="field"><input value={item.data} onChange={(e) => onChange({ data: e.target.value })} placeholder="Text or link, e.g. {url}" /></div>
        <Num label="Size" value={item.size} min={21} max={96} onChange={(v) => onChange({ size: v })} />
      </>}
      {item.type === 'barcode' && <>
        <div className="field"><input value={item.data} onChange={(e) => onChange({ data: e.target.value })} placeholder="Digits or text, e.g. {id}" /></div>
        <div className="form-row"><span>Type</span><Select value={item.format} onChange={(v) => onChange({ format: v })} options={FORMATS} /></div>
        <Num label="Height" value={item.height} min={10} max={96} onChange={(v) => onChange({ height: v })} />
        <Num label="Bar width" value={item.module} min={1} max={4} onChange={(v) => onChange({ module: v })} />
        <div className="form-row"><span>Show digits</span><Toggle on={item.showText !== false} onChange={(v) => onChange({ showText: v })} /></div>
      </>}
      {item.type === 'image' && <>
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; const r = new FileReader(); r.onload = () => onChange({ src: String(r.result) }); r.readAsDataURL(f); e.target.value = '' }} />
        <button className="btn small no-drag" onClick={() => file.current?.click()}><ImageIcon size={13} /> {item.src ? 'Change picture' : 'Choose picture'}</button>
        <Num label="Width" value={item.w} min={8} max={600} onChange={(v) => onChange({ w: v })} />
      </>}
      {item.type === 'box' && <>
        <Num label="Width" value={item.w} min={2} max={900} onChange={(v) => onChange({ w: v })} />
        <Num label="Height" value={item.h} min={2} max={96} onChange={(v) => onChange({ h: v })} />
        <Num label="Line" value={item.thick} min={1} max={20} onChange={(v) => onChange({ thick: v })} />
        <div className="form-row"><span>Filled</span><Toggle on={!!item.fill} onChange={(v) => onChange({ fill: v })} /></div>
      </>}
      <Num label="X" value={item.x} onChange={(v) => onChange({ x: v })} />
      <Num label="Y" value={item.y} min={-96} max={192} onChange={(v) => onChange({ y: v })} />
    </div>
  )
}

export function PrinterPill() {
  useStores(labels)
  useEffect(() => { labels.refreshPorts() }, [])
  const options = labels.ports.map((p) => ({ id: p.path, title: `${p.path} – ${p.description}` }))
  if (labels.settings.port && !labels.ports.some((p) => p.path === labels.settings.port)) options.unshift({ id: labels.settings.port, title: `${labels.settings.port} (not found)` })
  return (
    <div className="row" style={{ gap: 6 }}>
      {labels.connected ? (
        <>
          <span className="chip" title={labels.info || 'Connected'}><Bluetooth size={12} className="gold" /> {labels.settings.port}{labels.info ? ` · ${labels.info.split(' · ')[0]}` : ' · connected'}</span>
          <button className="btn small no-drag" onClick={() => labels.disconnect()}><Unplug size={13} /> Disconnect</button>
        </>
      ) : (
        <>
          {options.length
            ? <Select value={labels.settings.port} onChange={(v) => labels.update((s) => { s.port = v })} options={options} style={{ maxWidth: 260 }} />
            : <span className="small faint" title="Pair the printer in Windows Settings → Bluetooth & devices, then press ↻">No COM ports found</span>}
          <button className="icon-btn no-drag" title="Look for COM ports again" onClick={() => labels.refreshPorts()}>↻</button>
          <button className="btn small gold no-drag" disabled={labels.connecting || !labels.settings.port} onClick={async () => {
            try { await labels.connect(); sound.play('success') } catch (error: any) { session.showBanner(error?.message ?? String(error), true) }
          }}>{labels.connecting ? <Spinner size={12} /> : <BluetoothOff size={13} />} Connect printer</button>
        </>
      )}
    </div>
  )
}

/** Sheet for printing price labels for a set of cards (from Inventory or Photo ID). */
type LabelKind = 'price' | 'sku' | 'both'

export function PriceLabelSheet({ items, onClose }: { items: { title: string; fields: Record<string, string>; copies?: number }[]; onClose: () => void; allowSku?: boolean }) {
  useStores(labels)
  // SKUs exist once cards are in the collection.
  const hasSku = items.length > 0 && items.every((i) => !!i.fields.sku)
  const saved = localStorage.getItem('Emeralda.labelKind') as LabelKind | null
  const [copies, setCopies] = useState<number[]>(items.map((i) => i.copies ?? 1))
  const [previews, setPreviews] = useState<string[]>([])
  const [kind, setKind] = useState<LabelKind>(hasSku && (saved === 'sku' || saved === 'both') ? saved : 'price')
  useEffect(() => {
    const designs = kind === 'both' ? [labels.settings.priceTemplate, labels.settings.skuTemplate] : [kind === 'sku' ? labels.settings.skuTemplate : labels.settings.priceTemplate]
    if (items[0]) Promise.all(designs.map((d) => renderLabel(d, items[0].fields))).then((r) => setPreviews(r.map((x) => previewDataURL(x, kind === 'both' ? 1.6 : 2))))
    try { localStorage.setItem('Emeralda.labelKind', kind) } catch {}
  }, [kind])
  const cards = copies.reduce((a, b) => a + b, 0)
  const total = cards * (kind === 'both' ? 2 : 1)
  const noun = kind === 'sku' ? 'SKU labels' : kind === 'both' ? 'Price and SKU labels' : 'Price labels'
  return (
    <Modal onClose={onClose}>
      <h2>{noun}</h2>
      <div className="row wrap" style={{ gap: 10 }}>
        <SlidingPills<LabelKind> items={[{ id: 'price', title: 'Price' }, { id: 'sku', title: 'SKU barcode' }, { id: 'both', title: 'Both' }]} value={kind} onChange={(k) => { if (k === 'price' || hasSku) setKind(k) }} />
        {!hasSku && <span className="tiny faint" style={{ maxWidth: 260 }}>SKU labels need the cards in your collection. Add them (or save the bundle) first.</span>}
      </div>
      <div className="row wrap" style={{ gap: 10 }}>
        {previews.map((p, i) => <img key={i} src={p} alt="" style={{ borderRadius: 6, imageRendering: 'pixelated', maxWidth: '100%' }} />)}
      </div>
      <div className="col" style={{ gap: 4, maxHeight: 260, overflow: 'auto' }}>
        {items.map((it, i) => (
          <div key={i} className="row spread small" style={{ gap: 8 }}>
            <span className="ellipsis grow">{it.title}</span>
            {kind !== 'price' && <span className="num faint small">{it.fields.sku}</span>}
            <span className="num gold" style={{ width: 48, textAlign: 'right' }}>{it.fields.price || '—'}</span>
            <Counter value={copies[i]} min={0} max={50} onChange={(v) => setCopies(copies.map((c, j) => (j === i ? v : c)))} suffix="×" />
          </div>
        ))}
      </div>
      <PrinterPill />
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>Close</button>
        <button className="btn gold" disabled={!total || labels.printing} onClick={async () => {
          try {
            const printed = await labels.printPriceLabels(items.map((it, i) => ({ fields: it.fields, copies: copies[i] })).filter((it) => it.copies > 0), kind)
            sound.play('success')
            session.showBanner(`Printed ${printed} ${printed === 1 ? 'label' : 'labels'}.`, false, 'success')
            onClose()
          } catch (error: any) { session.showBanner(error?.message ?? String(error), true) }
        }}>{labels.printing ? <Spinner size={13} /> : <Printer size={14} />} Print {total}</button>
      </div>
    </Modal>
  )
}

export { Plus }
