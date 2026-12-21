import { useEffect, useRef, useState } from 'react'
import { Camera, FolderOpen, RefreshCw, ScanLine, Square } from 'lucide-react'
import { bridge } from '../engine/bridge'
import { PhotoCrop, photoCrop, scans } from '../engine/photoid'
import { findCards, Quad } from '../engine/recognizer'
import { scanner, ScanSides } from '../engine/scanner'
import { session } from '../engine/session'
import { sound } from '../engine/sound'
import { Eyebrow, Modal, Select, Spinner, Toggle, useStores } from './common'

// Live camera (webcam or a phone used as a webcam) with the card outline drawn as it's found,
// and the ScanJet scanner panel.

export function CameraSheet({ onClose }: { onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [device, setDevice] = useState(localStorage.getItem('Emeralda.camera') ?? '')
  const [error, setError] = useState('')
  const [auto, setAuto] = useState(localStorage.getItem('Emeralda.cameraAuto') === '1')
  const [count, setCount] = useState(0)
  const [flash, setFlash] = useState(false)
  const state = useRef({ last: null as Quad | null, steady: 0, armed: true })

  useEffect(() => {
    let stream: MediaStream | undefined
    let stop = false
    ;(async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: device ? { deviceId: { exact: device }, width: { ideal: 1920 }, height: { ideal: 1080 } } : { width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
        if (stop) return
        if (video.current) { video.current.srcObject = stream; await video.current.play() }
        setDevices((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'))
        setError('')
      } catch (e: any) {
        setError(e?.name === 'NotAllowedError' ? 'Windows blocked the camera. Allow camera access for desktop apps in Windows Settings → Privacy & security → Camera.' : e?.name === 'NotFoundError' ? 'No camera found.' : e?.message ?? String(e))
      }
    })()
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()) }
  }, [device])

  const capture = () => {
    const v = video.current
    if (!v || !v.videoWidth) return
    const canvas = document.createElement('canvas')
    canvas.width = v.videoWidth
    canvas.height = v.videoHeight
    canvas.getContext('2d')!.drawImage(v, 0, 0)
    scans.addFiles([{ name: `Camera ${new Date().toLocaleTimeString()}`, dataURL: canvas.toDataURL('image/jpeg', 0.92) }])
    setCount((c) => c + 1)
    setFlash(true)
    setTimeout(() => setFlash(false), 180)
    sound.play('pop')
  }

  // Look for the card a few times a second and draw its outline.
  useEffect(() => {
    let alive = true
    let busy = false
    const small = document.createElement('canvas')
    const timer = setInterval(async () => {
      const v = video.current
      const o = overlay.current
      if (!alive || busy || !v || !o || !v.videoWidth) return
      busy = true
      try {
        const k = 640 / Math.max(v.videoWidth, v.videoHeight)
        small.width = Math.round(v.videoWidth * k)
        small.height = Math.round(v.videoHeight * k)
        const g = small.getContext('2d', { willReadFrequently: true })!
        g.drawImage(v, 0, 0, small.width, small.height)
        const found = await findCards(g.getImageData(0, 0, small.width, small.height), 1, 0.08)
        o.width = o.clientWidth
        o.height = o.clientHeight
        const og = o.getContext('2d')!
        og.clearRect(0, 0, o.width, o.height)
        const quad = found[0]?.quality > 0.15 ? found[0].corners : null
        const s = state.current
        if (quad) {
          const sx = o.width / small.width
          const sy = o.height / small.height
          const moved = s.last ? Math.max(...quad.map((p, i) => Math.hypot(p[0] - s.last![i][0], p[1] - s.last![i][1]))) / small.width : 1
          s.steady = moved < 0.015 ? s.steady + 1 : 0
          s.last = quad
          og.strokeStyle = s.steady >= 3 ? '#3ddc97' : '#f7cc5c'
          og.lineWidth = 3
          og.beginPath()
          quad.forEach(([x, y], i) => (i ? og.lineTo(x * sx, y * sy) : og.moveTo(x * sx, y * sy)))
          og.closePath()
          og.stroke()
          if (auto && s.armed && s.steady >= 3) { s.armed = false; capture() }
        } else {
          s.last = null
          s.steady = 0
          s.armed = true // the card has gone: ready for the next one
        }
      } catch {} finally { busy = false }
    }, 300)
    return () => { alive = false; clearInterval(timer) }
  }, [auto])

  return (
    <Modal onClose={onClose} wide>
      <div className="row spread">
        <h2>Camera</h2>
        <div className="row">
          {devices.length > 1 && <Select value={device || devices[0]?.deviceId} onChange={(v) => { setDevice(v); localStorage.setItem('Emeralda.camera', v) }} options={devices.map((d, i) => ({ id: d.deviceId, title: d.label || `Camera ${i + 1}` }))} />}
        </div>
      </div>
      {error ? <div className="small down">{error}</div> : (
        <div style={{ position: 'relative', borderRadius: 12, overflow: 'hidden', background: '#000', aspectRatio: '16 / 9' }}>
          <video ref={video} muted playsInline style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
          <canvas ref={overlay} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
          {flash && <div style={{ position: 'absolute', inset: 0, background: 'rgba(255,255,255,0.5)' }} />}
        </div>
      )}
      <div className="caption">Hold one card flat on a plain, darker surface. The outline turns green when the card is steady. With auto capture on, each new card is taken as soon as it’s steady — swap cards and keep going.</div>
      <div className="row spread">
        <div className="row"><Toggle on={auto} onChange={(v) => { setAuto(v); localStorage.setItem('Emeralda.cameraAuto', v ? '1' : '0') }} /><span className="small">Auto capture</span>{count > 0 && <span className="small faint">· {count} taken</span>}</div>
        <div className="row">
          <button className="btn" onClick={onClose}>Done</button>
          <button className="btn gold" disabled={!!error} onClick={capture}><Camera size={14} /> Capture</button>
        </div>
      </div>
    </Modal>
  )
}

const SIDES: { id: ScanSides; title: string }[] = [
  { id: 'fronts', title: 'Fronts only' },
  { id: 'alternate', title: 'Fronts and backs (front page, then back page)' },
  { id: 'detect', title: 'Fronts and backs (work out which pages are backs)' }
]

export function ScannerSheet({ onClose }: { onClose: () => void }) {
  useStores(scanner)
  const [autoCrop, setAutoCrop] = useState(photoCrop.auto)
  useEffect(() => { if (!scanner.devices.length) scanner.refresh() }, [])
  const s = scanner.settings
  return (
    <Modal onClose={onClose}>
      <h2>Scanner</h2>
      <div className="caption">Scans every sheet in the feeder (or the glass) through Windows. Each card on a page is recognised, cut out with a {s.borderMm} mm border and saved under its name, ready for eBay listing photos.</div>
      <div className="form-row"><span>Scanner</span>
        <div className="row">
          {scanner.listing ? <Spinner size={13} /> : scanner.devices.length ? <Select value={s.device} onChange={(v) => scanner.set({ device: v })} options={scanner.devices.map((d) => ({ id: d.id, title: d.name }))} /> : <span className="small faint">None found</span>}
          <button className="icon-btn no-drag" title="Look again" onClick={() => scanner.refresh()}><RefreshCw size={13} /></button>
        </div>
      </div>
      <div className="form-row"><span>Resolution</span><Select value={String(s.dpi)} onChange={(v) => scanner.set({ dpi: Number(v) })} options={[{ id: '200', title: '200 dpi' }, { id: '300', title: '300 dpi' }, { id: '600', title: '600 dpi' }]} /></div>
      <div className="form-row"><span>Sides</span><Select value={s.sides} onChange={(v) => scanner.set({ sides: v })} options={SIDES} style={{ maxWidth: 300 }} /></div>
      <div className="form-row"><span>Both sides in one pass (duplex feeder)</span><Toggle on={s.duplex} onChange={(v) => scanner.set({ duplex: v, sides: v ? 'alternate' : s.sides })} /></div>
      <div className="form-row"><span>Border around each card</span>
        <Select value={String(s.borderMm)} onChange={(v) => scanner.set({ borderMm: Number(v) })} options={['0', '1', '2', '3', '5', '8'].map((v) => ({ id: v, title: `${v} mm` }))} />
      </div>
      <div className="form-row"><span>Save scans in</span>
        <div className="row" style={{ minWidth: 0 }}>
          <span className="small faint ellipsis" style={{ maxWidth: 240 }} title={s.dir}>{s.dir || '—'}</span>
          <button className="btn small no-drag" onClick={async () => { const dir = await bridge.chooseFolder(s.dir); if (dir) scanner.set({ dir }) }}><FolderOpen size={13} /> Change</button>
          {s.dir && <button className="btn small no-drag" onClick={() => bridge.openPath(s.dir)}>Open</button>}
        </div>
      </div>
      {scanner.message && <div className={`small ${/error|fail|no scanner|couldn|isn/i.test(scanner.message) ? 'down' : 'muted'}`}>{scanner.message}</div>}
      <div className="form-row"><span title="Set the crop with Crop in Photo ID">Crop each new scan like the last crop{photoCrop.saved() ? '' : ' (none set yet)'}</span><Toggle on={autoCrop} onChange={(v) => { setAutoCrop(v); photoCrop.auto = v }} /></div>
      <Eyebrow>Next card number: {String(scanner.nextSeq).padStart(3, '0')}</Eyebrow>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>Close</button>
        {scanner.scanning
          ? <button className="btn danger" onClick={() => scanner.stop()}><Square size={13} /> Stop</button>
          : <button className="btn gold" disabled={!s.device || !s.dir} onClick={() => { scanner.scan(); session.go('photo') }}><ScanLine size={14} /> Scan</button>}
      </div>
    </Modal>
  )
}

type Crop = PhotoCrop
const NO_CROP: Crop = { left: 0, top: 0, right: 0, bottom: 0 }

/** Crop the photos in Photo ID (scanned pages included): set it on one, apply to it or to all of them.
 *  Each photo keeps its uncropped original, so the crop can be changed or removed later. */
export function CropSheet({ photoID, onClose }: { photoID?: string; onClose: () => void }) {
  useStores(scans)
  const start0 = scans.photos.find((p) => p.id === photoID) ?? scans.photos.find((p) => p.scan) ?? scans.photos[0]
  const [id, setID] = useState(start0?.id)
  const photo = scans.photos.find((p) => p.id === id)
  const group = scans.photos.filter((p) => (photo?.scan ? !!p.scan : !p.scan)).reverse() // oldest first
  const index = group.findIndex((p) => p.id === id)
  const [crop, setCrop] = useState<Crop>(start0?.crop ?? photoCrop.saved() ?? NO_CROP)
  const [auto, setAuto] = useState(photoCrop.auto)
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<{ edge: keyof Crop | 'move'; x: number; y: number; start: Crop } | null>(null)
  const image = id ? scans.originalOf(id) : undefined

  // Each side can cut most of the picture (a card sitting in a corner of a scanned A4 page), keeping at least 5%.
  const clamp = (v: number) => Math.max(0, Math.min(0.9, v))
  const onMove = (e: React.MouseEvent) => {
    const d = drag.current
    const r = box.current?.getBoundingClientRect()
    if (!d || !r) return
    const dx = (e.clientX - d.x) / r.width
    const dy = (e.clientY - d.y) / r.height
    const s = d.start
    if (d.edge === 'left') setCrop({ ...s, left: Math.min(clamp(s.left + dx), 0.95 - s.right) })
    else if (d.edge === 'right') setCrop({ ...s, right: Math.min(clamp(s.right - dx), 0.95 - s.left) })
    else if (d.edge === 'top') setCrop({ ...s, top: Math.min(clamp(s.top + dy), 0.95 - s.bottom) })
    else if (d.edge === 'bottom') setCrop({ ...s, bottom: Math.min(clamp(s.bottom - dy), 0.95 - s.top) })
    else {
      const mx = Math.max(-s.left, Math.min(s.right, dx))
      const my = Math.max(-s.top, Math.min(s.bottom, dy))
      setCrop({ left: s.left + mx, right: s.right - mx, top: s.top + my, bottom: s.bottom - my })
    }
  }
  const begin = (edge: keyof Crop | 'move') => (e: React.MouseEvent) => { e.stopPropagation(); e.preventDefault(); drag.current = { edge, x: e.clientX, y: e.clientY, start: crop } }

  const apply = async (ids: string[], value: Crop | null) => {
    await scans.cropPhotos(ids, value)
    sound.play('success')
    session.showBanner(value ? `Cropped ${ids.length} ${ids.length === 1 ? 'photo' : 'photos'}; reading ${ids.length === 1 ? 'it' : 'them'} again.` : `Removed the crop from ${ids.length} ${ids.length === 1 ? 'photo' : 'photos'}.`)
    onClose()
  }

  const pct = (v: number) => `${(v * 100).toFixed(1)}%`
  const edgeStyle = (edge: keyof Crop): React.CSSProperties => {
    const base: React.CSSProperties = { position: 'absolute', background: 'var(--gold)', borderRadius: 3 }
    if (edge === 'left') return { ...base, left: -5, top: '50%', width: 10, height: 44, marginTop: -22, cursor: 'ew-resize' }
    if (edge === 'right') return { ...base, right: -5, top: '50%', width: 10, height: 44, marginTop: -22, cursor: 'ew-resize' }
    if (edge === 'top') return { ...base, top: -5, left: '50%', height: 10, width: 44, marginLeft: -22, cursor: 'ns-resize' }
    return { ...base, bottom: -5, left: '50%', height: 10, width: 44, marginLeft: -22, cursor: 'ns-resize' }
  }
  const noun = photo?.scan ? 'scans' : 'photos'

  return (
    <Modal onClose={onClose} wide>
      <h2>Crop {noun}</h2>
      {!photo || !image ? (
        <div className="caption">There are no photos to crop yet.</div>
      ) : (
        <>
          <div className="caption">Drag the gold edges (or the middle to move the box) around the part to keep, then apply it to this one or to all {group.length} {noun}. The same amount is cut from each side of every {noun === 'scans' ? 'scan' : 'photo'}, and the cards are read again afterwards.</div>
          <div className="row" style={{ justifyContent: 'center', userSelect: 'none' }} onMouseMove={onMove} onMouseUp={() => { drag.current = null }} onMouseLeave={() => { drag.current = null }}>
            <div ref={box} style={{ position: 'relative', display: 'inline-block' }}>
              <img src={image} draggable={false} style={{ display: 'block', maxHeight: '56vh', maxWidth: '100%', borderRadius: 6 }} alt="" />
              <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: 'rgba(0,0,0,0.55)', clipPath: `polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${pct(crop.left)} ${pct(crop.top)}, ${pct(crop.left)} ${pct(1 - crop.bottom)}, ${pct(1 - crop.right)} ${pct(1 - crop.bottom)}, ${pct(1 - crop.right)} ${pct(crop.top)}, ${pct(crop.left)} ${pct(crop.top)})` }} />
              <div onMouseDown={begin('move')} style={{ position: 'absolute', left: pct(crop.left), top: pct(crop.top), right: pct(crop.right), bottom: pct(crop.bottom), border: '2px solid var(--gold)', cursor: 'move' }}>
                {(['left', 'right', 'top', 'bottom'] as const).map((edge) => <div key={edge} onMouseDown={begin(edge)} style={edgeStyle(edge)} />)}
              </div>
            </div>
          </div>
          <div className="row spread wrap">
            <div className="row">
              <button className="btn small no-drag" disabled={index <= 0} onClick={() => setID(group[index - 1].id)}>‹ Previous</button>
              <span className="small faint">{index + 1} of {group.length} · {photo.name}</span>
              <button className="btn small no-drag" disabled={index >= group.length - 1} onClick={() => setID(group[index + 1].id)}>Next ›</button>
            </div>
            <div className="row small">
              {(['left', 'top', 'right', 'bottom'] as const).map((k) => (
                <label key={k} className="row" style={{ gap: 4 }}>{k[0].toUpperCase() + k.slice(1)}
                  <input className="money-input" style={{ width: 52 }} value={(crop[k] * 100).toFixed(1)} onChange={(e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) { const other = k === 'left' ? crop.right : k === 'right' ? crop.left : k === 'top' ? crop.bottom : crop.top; setCrop({ ...crop, [k]: Math.min(clamp(v / 100), 0.95 - other) }) } }} />%
                </label>
              ))}
            </div>
          </div>
          {photo.scan && (
            <div className="row small"><Toggle on={auto} onChange={(v) => { setAuto(v); photoCrop.auto = v; photoCrop.save(crop) }} /><span>Crop new scans the same way as they arrive</span></div>
          )}
          <div className="row spread">
            <div className="row">
              <button className="btn small no-drag" onClick={() => setCrop(NO_CROP)}>Reset box</button>
              {group.some((p) => p.crop) && <button className="btn small no-drag" onClick={() => apply(group.filter((p) => p.crop).map((p) => p.id), null)}>Remove crop from all</button>}
            </div>
            <div className="row">
              <button className="btn no-drag" onClick={onClose}>Cancel</button>
              <button className="btn no-drag" onClick={() => apply([photo.id], crop)}>Apply to this one</button>
              <button className="btn gold no-drag" onClick={() => apply(group.map((p) => p.id), crop)}>Apply to all {group.length} {noun}</button>
            </div>
          </div>
        </>
      )}
    </Modal>
  )
}
