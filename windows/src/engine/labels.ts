// Label maker for the Anko / AumiLabel AL-xxxx label printer (Kmart 43559312), ported from the Card Identifier's
// labels.py. Same design JSON (label-maker.html), same layout rules and same printer commands.
import QRCode from 'qrcode'
import { encodeBarcode } from './barcodes'

export const HEAD_PX = 96
export const DOTS_PER_MM = 176 / 25.4
export const TAIL_ROWS = 17

export interface LabelItemBase { id: string; x: number; y: number }
export interface TextItem extends LabelItemBase { type: 'text'; text: string; size: number; bold: boolean; font: string; align: 'left' | 'center' | 'right'; fit?: boolean }
export interface QRItem extends LabelItemBase { type: 'qr'; data: string; size: number }
export interface BarcodeItem extends LabelItemBase { type: 'barcode'; data: string; format: string; height: number; module: number; showText: boolean }
export interface ImageItem extends LabelItemBase { type: 'image'; src: string; w: number }
export interface BoxItem extends LabelItemBase { type: 'box'; w: number; h: number; thick: number; fill: boolean }
export type LabelItem = TextItem | QRItem | BarcodeItem | ImageItem | BoxItem

export interface LabelDesign {
  lenMm: number
  paper: string // "00" labels with gaps, anything else continuous tape
  density: number
  border: boolean
  invert: boolean
  dither: boolean
  flip: boolean
  items: LabelItem[]
}

export type LabelFields = Record<string, string>

export interface LabelSettings {
  skuTemplate: LabelDesign
  priceTemplate: LabelDesign
  current: LabelDesign
  designs: Record<string, LabelDesign>
  feedAdjMm: number
  realign: boolean
  prefeed: boolean
  port: string
}

export const PLACEHOLDERS = '{sku} {price} {final} {aud} {usd} {name} {set} {number} {rarity} {printing} {lang} {id} {url}'

export const uid = () => Math.random().toString(16).slice(2, 9)

export function defaultDesign(): LabelDesign {
  return { lenMm: 40, paper: '00', density: 15, border: false, invert: false, dither: true, flip: false,
    items: [{ id: uid(), type: 'text', text: 'Hello!', size: 40, bold: true, font: 'sans-serif', align: 'center', x: 138, y: 48 }] }
}

export function defaultPriceTemplate(): LabelDesign {
  return { lenMm: 30, paper: '00', density: 15, border: false, invert: false, dither: false, flip: false, items: [
    { id: uid(), type: 'text', text: '{price}', size: 52, bold: true, font: 'sans-serif', align: 'center', x: 104, y: 36, fit: true },
    { id: uid(), type: 'text', text: '{name}', size: 16, bold: true, font: 'sans-serif', align: 'center', x: 104, y: 74, fit: true },
    { id: uid(), type: 'text', text: '{set} {number}', size: 12, bold: false, font: 'sans-serif', align: 'center', x: 104, y: 89, fit: true }
  ] }
}

/** SKU label: a scannable Code 128 barcode of the card's SKU, with its price and name. */
export function defaultSkuTemplate(): LabelDesign {
  return { lenMm: 30, paper: '00', density: 15, border: false, invert: false, dither: false, flip: false, items: [
    { id: uid(), type: 'barcode', data: '{sku}', format: 'CODE128', height: 36, module: 2, showText: true, x: 14, y: 2 },
    { id: uid(), type: 'text', text: '{price}  {name}', size: 14, bold: true, font: 'sans-serif', align: 'center', x: 104, y: 67, fit: true },
    { id: uid(), type: 'text', text: '{set} {number}', size: 11, bold: false, font: 'sans-serif', align: 'center', x: 104, y: 84, fit: true }
  ] }
}

export function defaultLabelSettings(): LabelSettings {
  return { skuTemplate: defaultSkuTemplate(), priceTemplate: defaultPriceTemplate(), current: defaultDesign(), designs: {}, feedAdjMm: 0, realign: false, prefeed: false, port: '' }
}

export const SAMPLE_FIELDS: LabelFields = { sku: '4073581296', price: '$12', final: '12', aud: '10.03', usd: '6.59', name: 'Charizard ex', set: 'Obsidian Flames',
  number: '125/197', rarity: 'Double Rare', printing: 'Normal', lang: 'English', id: '509981', url: 'https://www.tcgplayer.com/product/509981' }

export function lengthPx(design: LabelDesign) {
  return Math.max(16, Math.round((Number(design.lenMm) || 40) * DOTS_PER_MM))
}

export function newItem(kind: LabelItem['type'], design: LabelDesign): LabelItem {
  const cx = Math.floor(lengthPx(design) / 2)
  switch (kind) {
    case 'text': return { id: uid(), type: 'text', text: 'Text', size: 32, bold: true, font: 'sans-serif', align: 'center', x: cx, y: 48, fit: false }
    case 'qr': return { id: uid(), type: 'qr', data: 'https://example.com', size: 88, x: cx - 44, y: 4 }
    case 'barcode': return { id: uid(), type: 'barcode', data: '123456789', format: 'CODE128', height: 60, module: 1, showText: true, x: 10, y: 8 }
    case 'image': return { id: uid(), type: 'image', src: '', w: 88, x: cx - 44, y: 4 }
    default: return { id: uid(), type: 'box', x: 4, y: 4, w: 120, h: 40, thick: 2, fill: false }
  }
}

export function fillPlaceholders(text: string, fields?: LabelFields | null): string {
  const s = String(text ?? '')
  if (!fields || !s.includes('{')) return s
  return s.replace(/\{(\w+)\}/g, (whole, key) => (key in fields ? String(fields[key]) : whole))
}

/** Cleans up a design read from JSON (the Card Identifier's settings.json, label-maker.html exports, sync). */
export function normaliseDesign(raw: any): LabelDesign | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return null
  const num = (v: any, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d)
  return {
    lenMm: num(raw.lenMm, 40), paper: typeof raw.paper === 'string' ? raw.paper : '00', density: Math.max(1, Math.min(15, num(raw.density, 15))),
    border: !!raw.border, invert: !!raw.invert, dither: raw.dither === undefined ? true : !!raw.dither, flip: !!raw.flip,
    items: raw.items.filter((it: any) => it && ['text', 'qr', 'barcode', 'image', 'box'].includes(it.type)).map((it: any) => ({ ...it, id: String(it.id ?? uid()), x: num(it.x, 0), y: num(it.y, 0) }))
  }
}

/** Reads the label designs out of the Card Identifier's data/settings.json (or one exported design). */
export function importDesigns(text: string): { priceTemplate?: LabelDesign; current?: LabelDesign; designs: Record<string, LabelDesign>; feedAdjMm?: number; realign?: boolean } {
  const json = JSON.parse(text)
  const single = normaliseDesign(json)
  if (single) return { designs: { Imported: single } }
  const designs: Record<string, LabelDesign> = {}
  for (const [name, d] of Object.entries(json.label_designs ?? {})) {
    const n = normaliseDesign(d)
    if (n) designs[name] = n
  }
  return {
    priceTemplate: normaliseDesign(json.price_template) ?? undefined,
    current: normaliseDesign(json.label_current) ?? undefined,
    designs,
    feedAdjMm: typeof json.label_feed_adj === 'number' ? json.label_feed_adj : undefined,
    realign: typeof json.label_realign === 'boolean' ? json.label_realign : undefined
  }
}

// MARK: Rendering

export interface Rendered {
  W: number
  H: number
  bits: Uint8Array // H x W, 1 = black dot
  boxes: Record<string, [number, number, number, number]>
}

function fontFamily(name: string) {
  const n = (name || '').toLowerCase()
  if (n.includes('black') || n.includes('heavy')) return '"Arial Black", "Segoe UI Black", sans-serif'
  if (n.includes('comic') || n.includes('cursive') || n.includes('fun')) return '"Comic Sans MS", "Segoe Print", cursive'
  if (n.includes('mono')) return '"Courier New", Consolas, monospace'
  if (n.startsWith('serif')) return '"Times New Roman", Georgia, serif'
  return 'Arial, "Segoe UI", sans-serif'
}

function cssFont(it: { font: string; bold?: boolean }, size: number) {
  return `${it.bold ? 'bold ' : ''}${Math.max(4, Math.round(size))}px ${fontFamily(it.font)}`
}

const imageCache = new Map<string, Promise<ImageBitmap | null>>()

function loadImage(src: string): Promise<ImageBitmap | null> {
  if (!src) return Promise.resolve(null)
  let hit = imageCache.get(src)
  if (!hit) {
    const url = src.startsWith('data:') ? src : `data:image/png;base64,${src}`
    hit = new Promise<HTMLImageElement>((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url })
      .then((i) => createImageBitmap(i)).catch(() => null)
    imageCache.set(src, hit)
    if (imageCache.size > 40) imageCache.delete(imageCache.keys().next().value!)
  }
  return hit
}

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/** Floyd–Steinberg to 1 bit, like PIL's convert("1"). */
export function toBits(grey: Uint8ClampedArray | Float32Array, W: number, H: number, dither: boolean): Uint8Array {
  const bits = new Uint8Array(W * H)
  if (!dither) {
    for (let i = 0; i < W * H; i++) bits[i] = grey[i] >= 128 ? 0 : 1
    return bits
  }
  const e = new Float32Array(grey)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x
    const old = e[i]
    const val = old >= 128 ? 255 : 0
    bits[i] = val ? 0 : 1
    const err = old - val
    if (x + 1 < W) e[i + 1] += (err * 7) / 16
    if (y + 1 < H) {
      if (x > 0) e[i + W - 1] += (err * 3) / 16
      e[i + W] += (err * 5) / 16
      if (x + 1 < W) e[i + W + 1] += err / 16
    }
  }
  return bits
}

export async function renderLabel(design: LabelDesign, fields?: LabelFields | null): Promise<Rendered> {
  const W = lengthPx(design)
  const H = HEAD_PX
  const canvas = makeCanvas(W, H)
  const g = canvas.getContext('2d') as CanvasRenderingContext2D
  g.fillStyle = '#fff'
  g.fillRect(0, 0, W, H)
  g.fillStyle = '#000'
  g.strokeStyle = '#000'
  const boxes: Rendered['boxes'] = {}
  for (const it of design.items) {
    const x = Number(it.x) || 0
    const y = Number(it.y) || 0
    try {
      if (it.type === 'text') {
        const lines = fillPlaceholders(it.text, fields).split('\n')
        let size = Number(it.size) || 32
        let lh = 0
        let widest = 0
        for (;;) {
          g.font = cssFont(it, size)
          lh = size * 1.05
          widest = Math.max(0, ...lines.map((l) => g.measureText(l).width))
          if (!it.fit || size <= 6) break
          if (widest <= W - 8 && lh * lines.length <= HEAD_PX - 2) break
          size -= 1
        }
        const total = lh * lines.length
        g.textAlign = it.align === 'left' ? 'left' : it.align === 'right' ? 'right' : 'center'
        g.textBaseline = 'middle'
        lines.forEach((line, i) => g.fillText(line, x, y - total / 2 + lh * (i + 0.5)))
        const left = g.textAlign === 'center' ? x - widest / 2 : g.textAlign === 'right' ? x - widest : x
        boxes[it.id] = [left, y - total / 2, Math.max(widest, 6), total]
      } else if (it.type === 'qr') {
        const qr = QRCode.create(fillPlaceholders(it.data || ' ', fields), { errorCorrectionLevel: 'M' })
        const n = qr.modules.size
        const m = Math.max(1, Math.floor((Number(it.size) || 88) / n))
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.modules.data[r * n + c]) g.fillRect(x + c * m, y + r * m, m, m)
        boxes[it.id] = [x, y, n * m, n * m]
      } else if (it.type === 'barcode') {
        const code = encodeBarcode(it.format, fillPlaceholders(it.data || '0', fields))
        if (!code) {
          g.font = cssFont({ font: 'sans-serif' }, 12)
          g.textAlign = 'left'
          g.textBaseline = 'top'
          g.fillText('Invalid barcode data', x, y + 8)
          boxes[it.id] = [x, y, 120, 20]
          continue
        }
        const mw = Math.max(1, Math.floor(Number(it.module) || 1))
        const bh = Math.floor(Number(it.height) || 60)
        for (let i = 0; i < code.modules.length; i++) if (code.modules[i] === '1') g.fillRect(x + i * mw, y, mw, bh)
        const w = code.modules.length * mw
        let h = bh
        if (it.showText !== false) {
          g.font = cssFont({ font: 'monospace' }, 14)
          g.textAlign = 'center'
          g.textBaseline = 'top'
          g.fillText(code.text, x + w / 2, y + bh + 1)
          h += 16
        }
        boxes[it.id] = [x, y, w, h]
      } else if (it.type === 'image') {
        const w = Math.floor(Number(it.w) || 88)
        const pic = await loadImage(it.src)
        if (!pic) {
          g.lineWidth = 1
          g.strokeRect(x + 0.5, y + 0.5, w, w)
          boxes[it.id] = [x, y, w, w]
          continue
        }
        const h = Math.max(1, Math.round((w * pic.height) / pic.width))
        g.imageSmoothingQuality = 'high'
        g.drawImage(pic, Math.floor(x), Math.floor(y), Math.max(1, w), h)
        boxes[it.id] = [x, y, w, h]
      } else if (it.type === 'box') {
        const w = Number(it.w) || 40
        const h = Number(it.h) || 20
        const th = Math.max(1, Math.floor(Number(it.thick) || 2))
        if (it.fill) g.fillRect(x, y, w, h)
        else {
          g.fillRect(x, y, w, th)
          g.fillRect(x, y + h - th, w, th)
          g.fillRect(x, y, th, h)
          g.fillRect(x + w - th, y, th, h)
        }
        boxes[it.id] = [x, y, w, h]
      }
    } catch {
      boxes[(it as LabelItem).id ?? '?'] = [x, y, 20, 20]
    }
  }
  if (design.border) {
    g.fillRect(0, 0, W, 3)
    g.fillRect(0, H - 3, W, 3)
    g.fillRect(0, 0, 3, H)
    g.fillRect(W - 3, 0, 3, H)
  }
  const rgba = g.getImageData(0, 0, W, H).data
  const grey = new Float32Array(W * H)
  for (let i = 0; i < W * H; i++) grey[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000
  const bits = toBits(grey, W, H, design.dither !== false)
  if (design.invert) for (let i = 0; i < bits.length; i++) bits[i] ^= 1
  return { W, H, bits, boxes }
}

/** GS v 0 raster: rows run along the tape, 96 dots across. Same bytes as labels.py build_raster. */
export function buildRaster(r: { W: number; H: number; bits: Uint8Array }, flip = false, tailRows = TAIL_ROWS): Uint8Array {
  const W = r.W
  const bpr = HEAD_PX / 8
  const rows = W + Math.max(0, Math.floor(tailRows))
  const out = new Uint8Array(8 + rows * bpr)
  out.set([0x1d, 0x76, 0x30, 0x00, bpr, 0x00, rows & 255, rows >> 8])
  for (let row = 0; row < W; row++) {
    for (let c = 0; c < HEAD_PX; c++) {
      // printed row = design column; printed dot c = design row 95 - c (flip: rotated 180°)
      const x = flip ? W - 1 - row : row
      const y = flip ? c : HEAD_PX - 1 - c
      if (r.bits[y * W + x]) out[8 + row * bpr + (c >> 3)] |= 0x80 >> (c & 7)
    }
  }
  return out
}

/** Picture for the screen: black dots on white, scaled up. */
export function previewDataURL(r: Rendered, scale = 3, selected?: string | null): string {
  const canvas = document.createElement('canvas')
  canvas.width = r.W * scale
  canvas.height = r.H * scale
  const g = canvas.getContext('2d')!
  const small = new ImageData(r.W, r.H)
  for (let i = 0; i < r.W * r.H; i++) {
    const v = r.bits[i] ? 25 : 255
    small.data[i * 4] = small.data[i * 4 + 1] = small.data[i * 4 + 2] = v
    small.data[i * 4 + 3] = 255
  }
  const tmp = document.createElement('canvas')
  tmp.width = r.W
  tmp.height = r.H
  tmp.getContext('2d')!.putImageData(small, 0, 0)
  g.imageSmoothingEnabled = false
  g.drawImage(tmp, 0, 0, canvas.width, canvas.height)
  if (selected && r.boxes[selected]) {
    const [x, y, w, h] = r.boxes[selected]
    g.strokeStyle = '#ff8a00'
    g.lineWidth = 2
    g.strokeRect(x * scale - 2, y * scale - 2, w * scale + 4, h * scale + 4)
  }
  return canvas.toDataURL('image/png')
}

// MARK: Printer protocol (transport is Web Serial on Windows, Bluetooth LE on the Apple apps)

export interface PrinterTransport {
  write(data: Uint8Array): Promise<void>
  close(): Promise<void>
  onData(callback: (text: string) => void): void
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const hex = (s: string) => new Uint8Array(s.match(/../g)!.map((b) => parseInt(b, 16)))
const ascii = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)))

export class LabelPrinter {
  private rx = ''
  constructor(private transport: PrinterTransport, private log: (text: string) => void = () => undefined, private info: (text: string) => void = () => undefined) {
    transport.onData((text) => {
      this.rx += text
      if (this.rx.length > 20000) this.rx = this.rx.slice(-5000)
      const clean = text.replace(/[\x00-\x1f]/g, '')
      if (clean) this.log('Printer: ' + clean)
      const m = /HV=([^,]+),SV=([^,]+),VOLT=(\d+)mv,DPI=(\d+)/.exec(this.rx)
      if (m) this.info(`Battery ${(Number(m[3]) / 1000).toFixed(2)} V · firmware ${m[2]}`)
      if (text.includes('err:\x02')) this.log('⚠ Printer says: out of paper / labels')
      if (text.includes('err:\x04')) this.log('⚠ Printer says: low battery')
      if (text.includes('err:\x10')) this.log('⚠ Printer says: overheated')
    })
  }

  async hello() { await this.send(hex('1e4703')) }

  async send(data: Uint8Array) {
    for (let i = 0; i < data.length; i += 500) {
      await this.transport.write(data.subarray(i, i + 500))
      await sleep(8)
    }
  }

  private async waitFor(pattern: RegExp, seconds: number) {
    const start = this.rx.length
    const until = Date.now() + seconds * 1000
    while (Date.now() < until) {
      if (pattern.test(this.rx.slice(start))) return true
      await sleep(100)
    }
    return false
  }

  async printLabel(r: Rendered, design: LabelDesign, options: { first?: boolean; prefeed?: boolean; realign?: boolean; feedAdjMm?: number } = {}) {
    const first = options.first ?? true
    const paper = parseInt(design.paper || '00', 16) || 0
    const dens = Math.max(1, Math.min(15, Math.floor(design.density || 15)))
    const tail = TAIL_ROWS + Math.round((options.feedAdjMm || 0) * DOTS_PER_MM)
    const gapMode = (options.realign ?? false) && paper === 0
    await this.send(hex('1b40')); await sleep(150)
    if (first && options.prefeed) { await this.send(hex('0a0a0a0a')); await sleep(150) }
    await this.send(new Uint8Array([0x1d, 0x49, 0xf0, dens])); await sleep(150)
    await this.send(new Uint8Array([0xe7, 0xba, 0xb8, 0xe5, 0x9e, paper])); await sleep(150)
    const est = 2 + (design.lenMm || 40) * 0.05 + (first ? 0.8 : 0)
    const raster = buildRaster(r, design.flip, tail)
    if (gapMode) {
      await this.send(raster)
      await this.waitFor(/LABELOK|OK/, est)
      await this.send(new Uint8Array([0xe7, 0xba, 0xb8, 0xe5, 0x9e, paper])); await sleep(100)
      await this.send(ascii('LABELV1'))
      await this.waitFor(/LABELOK|OK/, 2.5)
    } else {
      const all = new Uint8Array(raster.length + 4)
      all.set(raster)
      all.set([10, 10, 10, 10], raster.length)
      await this.send(all)
      await this.waitFor(/LABELOK|OK/, est)
    }
  }

  async feed() { await this.send(hex('1b400a0a0a0a')) }

  async calibrate(paper = '00') {
    await this.send(new Uint8Array([0xe7, 0xba, 0xb8, 0xe5, 0x9e, parseInt(paper, 16) || 0])); await sleep(100)
    await this.send(ascii('LABELV1'))
  }

  close() { return this.transport.close() }
}

/** Web Serial transport (the printer's Bluetooth "Standard Serial over Bluetooth link" COM port). */
export async function openSerialPrinter(): Promise<PrinterTransport> {
  const serial = (navigator as any).serial
  if (!serial) throw new Error('This window has no serial port access.')
  const port = await serial.requestPort()
  await port.open({ baudRate: 115200 })
  const writer = port.writable.getWriter()
  const listeners: ((text: string) => void)[] = []
  let reader: any = null
  let open = true
  ;(async () => {
    while (open && port.readable) {
      reader = port.readable.getReader()
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          const text = String.fromCharCode(...value)
          listeners.forEach((l) => l(text))
        }
      } catch {
        break
      } finally {
        reader.releaseLock()
      }
    }
  })()
  return {
    write: (data) => writer.write(data),
    onData: (cb) => { listeners.push(cb) },
    async close() {
      open = false
      try { await reader?.cancel() } catch {}
      try { writer.releaseLock() } catch {}
      try { await port.close() } catch {}
    }
  }
}
