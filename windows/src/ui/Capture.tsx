import { useEffect, useRef, useState } from 'react'
import { Camera, FolderOpen, RefreshCw, ScanLine, Square } from 'lucide-react'
import { bridge } from '../engine/bridge'
import { scans } from '../engine/photoid'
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
