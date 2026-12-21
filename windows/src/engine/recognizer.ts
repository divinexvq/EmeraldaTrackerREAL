// Offline card recognizer, ported from the Card Identifier (cardvision.py + carddb.Matcher):
// find the card in a photo or scan, fingerprint it, look it up in the shared card index, then check the
// closest few against their TCGplayer pictures with ORB feature matching.
import { bridge } from './bridge'
import { fingerprint, FP_BYTES, RGBImage, rotate180, score } from './fingerprint'
import { Observable } from './util'

export const CARD_W = 250
export const CARD_H = 349

// MARK: Card index

export interface IndexCard {
  id: string
  name: string
  set: string
  number: string
  rarity: string
  year: string
  jp: boolean
  abbr: string
}

export const cardImageURL = (id: string, size: '200w' | 'in_1000x1000' = '200w') => `https://tcgplayer-cdn.tcgplayer.com/product/${id}_${size}.jpg`

class CardIndex extends Observable {
  state: 'idle' | 'loading' | 'ready' | 'failed' = 'idle'
  message = ''
  built = ''
  ids = new Uint32Array(0)
  table = new Uint8Array(0)
  cards = new Map<string, IndexCard>()
  private loading?: Promise<void>

  get count() { return this.ids.length }

  load(force = false): Promise<void> {
    if (this.state === 'ready' && !force) return Promise.resolve()
    if (this.loading && !force) return this.loading
    this.state = 'loading'
    this.message = 'Loading the card index…'
    this.changed()
    bridge.onCardIndexStatus((text) => { this.message = text; this.changed() })
    this.loading = (async () => {
      try {
        const { index, catalog, info } = await bridge.loadCardIndex(force)
        this.parse(index, catalog)
        this.built = info.built ?? ''
        this.state = 'ready'
        this.message = `${this.count.toLocaleString()} cards`
      } catch (error: any) {
        this.state = 'failed'
        this.message = error?.message ?? String(error)
      } finally {
        this.loading = undefined
        this.changed()
      }
    })()
    return this.loading
  }

  parse(index: Uint8Array, catalog: string) {
    const view = new DataView(index.buffer, index.byteOffset, index.byteLength)
    if (String.fromCharCode(...index.subarray(0, 4)) !== 'EMCI') throw new Error('The card index file is damaged.')
    const count = view.getUint32(8, true)
    const record = 4 + FP_BYTES
    const ids = new Uint32Array(count)
    const table = new Uint8Array(count * FP_BYTES)
    for (let i = 0; i < count; i++) {
      const at = 12 + i * record
      ids[i] = view.getUint32(at, true)
      table.set(index.subarray(at + 4, at + record), i * FP_BYTES)
    }
    this.ids = ids
    this.table = table
    const json = JSON.parse(catalog) as { cards: [number, string, string, string, string, string, number | boolean, string][] }
    this.cards = new Map(json.cards.map(([id, name, set, number, rarity, year, jp, abbr]) => [String(id), { id: String(id), name, set, number, rarity, year, jp: !!jp, abbr }]))
  }

  /** Closest cards by fingerprint (both ways up), best first. */
  shortlist(fps: Uint8Array[], n: number, filter?: (i: number) => boolean): { id: string; hash: number }[] {
    const best = new Map<number, number>()
    for (const fp of fps) {
      const scores = new Float32Array(this.count)
      for (let i = 0; i < this.count; i++) scores[i] = filter && !filter(i) ? Infinity : score(fp, this.table, i * FP_BYTES)
      const order = Array.from(scores.keys()).sort((a, b) => scores[a] - scores[b]).slice(0, n)
      for (const i of order) if (Number.isFinite(scores[i])) best.set(i, Math.min(best.get(i) ?? Infinity, scores[i]))
    }
    return [...best.entries()].sort((a, b) => a[1] - b[1]).slice(0, n).map(([i, hash]) => ({ id: String(this.ids[i]), hash }))
  }
}

export const cardIndex = new CardIndex()

// MARK: OpenCV

let cvPromise: Promise<any> | undefined
let cvLoader: () => Promise<any> = loadCVScript

/** Tests (Node) swap in their own way of loading OpenCV. */
export function setCVLoader(loader: () => Promise<any>) {
  cvLoader = loader
  cvPromise = undefined
}

/** opencv.js hands back either a promise of the runtime or the runtime object itself, which is "thenable"
 *  until it's ready. Awaiting that object directly can hang, so wait for cv.Mat and drop its then(). */
export function waitForRuntime(cv: any): Promise<any> {
  return new Promise((resolve, reject) => {
    const ready = (m: any) => {
      if (m && typeof m.then === 'function' && !(m instanceof Promise)) delete m.then
      if (typeof window !== 'undefined') (window as any).cv = m
      resolve(m)
    }
    if (cv instanceof Promise) return void cv.then((m: any) => waitForRuntime(m).then(resolve, reject), reject)
    const started = Date.now()
    const poll = () => {
      if (cv.Mat) return ready(cv)
      if (Date.now() - started > 60000) return reject(new Error('OpenCV took too long to start.'))
      setTimeout(poll, 50)
    }
    poll()
  })
}

/** opencv.js (about 10 MB) is copied next to index.html and loaded only when the recognizer is first used. */
function loadCVScript(): Promise<any> {
  return new Promise((resolve, reject) => {
    const existing = (window as any).cv
    if (existing) return void waitForRuntime(existing).then(resolve, reject)
    const script = document.createElement('script')
    script.src = './opencv.js'
    script.async = true
    script.onload = () => {
      const cv = (window as any).cv
      if (!cv) return reject(new Error('OpenCV didn’t load.'))
      waitForRuntime(cv).then(resolve, reject)
    }
    script.onerror = () => reject(new Error('OpenCV couldn’t be loaded.'))
    document.head.appendChild(script)
  })
}

export function loadCV(): Promise<any> {
  if (!cvPromise) cvPromise = cvLoader()
  return cvPromise
}

type Point = [number, number]
export type Quad = [Point, Point, Point, Point]

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])

/** Corners as top-left, top-right, bottom-right, bottom-left, turned so the card stands portrait. */
export function orderCorners(pts: Point[]): Quad {
  const sum = pts.map((p) => p[0] + p[1])
  const diff = pts.map((p) => p[1] - p[0])
  const at = (arr: number[], pick: 'min' | 'max') => arr.indexOf(pick === 'min' ? Math.min(...arr) : Math.max(...arr))
  let out: Quad = [pts[at(sum, 'min')], pts[at(diff, 'min')], pts[at(sum, 'max')], pts[at(diff, 'max')]]
  if (dist(out[1], out[0]) > dist(out[3], out[0])) out = [out[3], out[0], out[1], out[2]]
  return out
}

function matPoints(cv: any, mat: any): Point[] {
  const pts: Point[] = []
  for (let i = 0; i < mat.rows; i++) pts.push([mat.data32S[i * 2], mat.data32S[i * 2 + 1]])
  return pts
}

function polyArea(pts: Point[]) {
  let a = 0
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]
    const [x2, y2] = pts[(i + 1) % pts.length]
    a += x1 * y2 - x2 * y1
  }
  return Math.abs(a) / 2
}

function median(data: Uint8Array) {
  const hist = new Uint32Array(256)
  for (const v of data) hist[v]++
  let half = data.length / 2
  for (let i = 0; i < 256; i++) { half -= hist[i]; if (half <= 0) return i }
  return 255
}

function* candidateQuads(cv: any, gray: any): Generator<[Point[], number]> {
  const blur = new cv.Mat()
  cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0)
  const v = median(blur.data)
  const masks: any[] = []
  const k5 = cv.Mat.ones(5, 5, cv.CV_8U)
  const k3 = cv.Mat.ones(3, 3, cv.CV_8U)
  const k7 = cv.Mat.ones(7, 7, cv.CV_8U)
  const anchor = new cv.Point(-1, -1)
  const e1 = new cv.Mat()
  cv.Canny(blur, e1, Math.floor(Math.max(0, 0.66 * v)), Math.floor(Math.min(255, 1.33 * v)))
  cv.dilate(e1, e1, k5, anchor, 2)
  masks.push(e1)
  const e2 = new cv.Mat()
  cv.Canny(blur, e2, 40, 120)
  cv.dilate(e2, e2, k3, anchor, 2)
  cv.morphologyEx(e2, e2, cv.MORPH_CLOSE, k7)
  masks.push(e2)
  const otsu = new cv.Mat()
  cv.threshold(blur, otsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU)
  masks.push(otsu)
  const inv = new cv.Mat()
  cv.bitwise_not(otsu, inv)
  masks.push(inv)
  try {
    for (const m of masks) {
      const contours = new cv.MatVector()
      const hierarchy = new cv.Mat()
      cv.findContours(m, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
      const list: { c: any; area: number }[] = []
      for (let i = 0; i < contours.size(); i++) { const c = contours.get(i); list.push({ c, area: cv.contourArea(c) }) }
      list.sort((a, b) => b.area - a.area)
      for (const { c } of list.slice(0, 5)) {
        const peri = cv.arcLength(c, true)
        const approx = new cv.Mat()
        cv.approxPolyDP(c, approx, 0.02 * peri, true)
        if (approx.rows === 4 && cv.isContourConvex(approx)) {
          yield [matPoints(cv, approx), cv.contourArea(approx)]
        } else {
          const rect = cv.minAreaRect(c)
          const box = cv.RotatedRect.points(rect).map((p: any) => [p.x, p.y] as Point)
          const hull = new cv.Mat()
          cv.convexHull(c, hull, false, true)
          const hullArea = cv.contourArea(hull)
          hull.delete()
          const boxArea = polyArea(box)
          if (hullArea > 0 && boxArea / hullArea < 1.15) yield [box, boxArea]
        }
        approx.delete()
      }
      for (const { c } of list) c.delete()
      contours.delete()
      hierarchy.delete()
    }
  } finally {
    for (const m of [blur, k5, k3, k7, ...masks]) m.delete()
  }
}

function edgeSupport(edges: any, quad: Quad, n = 240) {
  const pts = [...quad, quad[0]]
  let total = 0
  for (let i = 0; i < 4; i++) total += dist(pts[i], pts[i + 1])
  if (!total) return 0
  let hits = 0
  let count = 0
  for (let i = 0; i < 4; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const k = Math.max(2, Math.floor((n * dist(a, b)) / total))
    for (let s = 0; s < k; s++) {
      const t = s / k
      const x = Math.trunc(a[0] + (b[0] - a[0]) * t)
      const y = Math.trunc(a[1] + (b[1] - a[1]) * t)
      if (x >= 0 && x < edges.cols && y >= 0 && y < edges.rows) {
        count++
        if (edges.data[y * edges.cols + x] > 0) hits++
      }
    }
  }
  return count ? hits / count : 0
}

export interface FoundCard { corners: Quad; quality: number }

/** Card-shaped outlines in a picture, most plausible first (corners in the picture's own pixels). */
export async function findCards(image: ImageData, maxResults = 3, minAreaFrac = 0.06): Promise<FoundCard[]> {
  const cv = await loadCV()
  const src = cv.matFromImageData(image)
  const scale = Math.max(image.width, image.height) > 800 ? 800 / Math.max(image.width, image.height) : 1
  const small = new cv.Mat()
  if (scale !== 1) cv.resize(src, small, new cv.Size(Math.floor(image.width * scale), Math.floor(image.height * scale)), 0, 0, cv.INTER_AREA)
  else src.copyTo(small)
  src.delete()
  const gray = new cv.Mat()
  cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY)
  small.delete()
  const edges = new cv.Mat()
  cv.GaussianBlur(gray, edges, new cv.Size(3, 3), 0)
  cv.Canny(edges, edges, 40, 120)
  const k5 = cv.Mat.ones(5, 5, cv.CV_8U)
  cv.dilate(edges, edges, k5)
  k5.delete()
  const areaTotal = gray.rows * gray.cols
  const longest = Math.max(gray.rows, gray.cols)
  const found: FoundCard[] = []
  try {
    for (const [quad, area] of candidateQuads(cv, gray)) {
      if (area < minAreaFrac * areaTotal || area > 0.985 * areaTotal) continue
      const o = orderCorners(quad)
      const w = (dist(o[1], o[0]) + dist(o[2], o[3])) / 2
      const h = (dist(o[3], o[0]) + dist(o[2], o[1])) / 2
      if (!h) continue
      const ratio = w / h
      if (!(ratio > 0.55 && ratio < 0.9)) continue
      const support = edgeSupport(edges, o)
      const shapeFit = 1 - Math.min(1, Math.abs(ratio - 0.716) / 0.2)
      const quality = support * (0.6 + 0.4 * shapeFit) * Math.sqrt(area / areaTotal)
      if (found.some((f) => f.corners.every((p, i) => Math.abs(p[0] - o[i][0]) < 0.03 * longest && Math.abs(p[1] - o[i][1]) < 0.03 * longest))) continue
      found.push({ corners: o, quality })
    }
  } finally {
    gray.delete()
    edges.delete()
  }
  return found
    .sort((a, b) => b.quality - a.quality)
    .slice(0, maxResults)
    .map((f) => ({ quality: f.quality, corners: f.corners.map(([x, y]) => [x / scale, y / scale]) as Quad }))
}

function matToRGB(mat: any): RGBImage {
  const rgba = mat.data as Uint8Array
  const n = mat.rows * mat.cols
  const out = new Uint8Array(n * 3)
  for (let i = 0; i < n; i++) { out[i * 3] = rgba[i * 4]; out[i * 3 + 1] = rgba[i * 4 + 1]; out[i * 3 + 2] = rgba[i * 4 + 2] }
  return { width: mat.cols, height: mat.rows, data: out }
}

/** The card straightened to 250 x 349. */
export async function warpCard(image: ImageData, corners: Quad): Promise<RGBImage> {
  const cv = await loadCV()
  const src = cv.matFromImageData(image)
  const from = cv.matFromArray(4, 1, cv.CV_32FC2, corners.flat())
  const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, CARD_W - 1, 0, CARD_W - 1, CARD_H - 1, 0, CARD_H - 1])
  const m = cv.getPerspectiveTransform(from, to)
  const out = new cv.Mat()
  cv.warpPerspective(src, out, m, new cv.Size(CARD_W, CARD_H), cv.INTER_LINEAR)
  const rgb = matToRGB(out)
  for (const x of [src, from, to, m, out]) x.delete()
  return rgb
}

/** A region (or the whole picture) scaled to 250 x 349 without straightening; turned upright if it lies sideways. */
export async function plainView(image: ImageData, box?: { x0: number; y0: number; x1: number; y1: number }): Promise<RGBImage> {
  const cv = await loadCV()
  const src = cv.matFromImageData(image)
  let region = src
  if (box) region = src.roi(new cv.Rect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0))
  const upright = new cv.Mat()
  if (region.cols > region.rows * 1.15) cv.rotate(region, upright, cv.ROTATE_90_CLOCKWISE)
  else region.copyTo(upright)
  const out = new cv.Mat()
  cv.resize(upright, out, new cv.Size(CARD_W, CARD_H), 0, 0, cv.INTER_AREA)
  const rgb = matToRGB(out)
  for (const x of new Set([src, region, upright, out])) x.delete()
  return rgb
}

export function boundingBox(corners: Quad, width: number, height: number) {
  const xs = corners.map((p) => p[0])
  const ys = corners.map((p) => p[1])
  const x0 = Math.max(0, Math.floor(Math.min(...xs)))
  const y0 = Math.max(0, Math.floor(Math.min(...ys)))
  const x1 = Math.min(width, Math.ceil(Math.max(...xs)))
  const y1 = Math.min(height, Math.ceil(Math.max(...ys)))
  return x1 - x0 > 10 && y1 - y0 > 10 ? { x0, y0, x1, y1 } : undefined
}

/** True for the standard Pokémon card back (mostly saturated blue). */
export function isCardBack(card: RGBImage): boolean {
  let blue = 0
  const n = card.width * card.height
  for (let i = 0; i < n; i++) {
    const r = card.data[i * 3] / 255
    const g = card.data[i * 3 + 1] / 255
    const b = card.data[i * 3 + 2] / 255
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const s = max ? (max - min) / max : 0
    if (max === min || max * 255 < 60 || s * 255 < 90) continue
    let h = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min)
    h = ((h * 60 + 360) % 360) / 2 // OpenCV hue 0..180
    if (h >= 95 && h <= 125) blue++
  }
  return blue / n > 0.45
}

// MARK: ORB check against TCGplayer's pictures

const refFeatures = new Map<string, Promise<{ kps: any; des: any } | null>>()

let imageDataFromURL = browserDecode

/** Tests (Node) decode pictures their own way. */
export function setImageDecoder(decode: (dataURL: string) => Promise<ImageData>) { imageDataFromURL = decode }

async function browserDecode(dataURL: string): Promise<ImageData> {
  const bitmap = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('This picture couldn’t be opened.'))
    image.src = dataURL
  })
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.naturalWidth
  canvas.height = bitmap.naturalHeight
  const g = canvas.getContext('2d', { willReadFrequently: true })!
  g.drawImage(bitmap, 0, 0)
  return g.getImageData(0, 0, canvas.width, canvas.height)
}

function rgbToMat(cv: any, img: RGBImage) {
  const rgba = new Uint8ClampedArray(img.width * img.height * 4)
  for (let i = 0; i < img.width * img.height; i++) {
    rgba[i * 4] = img.data[i * 3]; rgba[i * 4 + 1] = img.data[i * 3 + 1]; rgba[i * 4 + 2] = img.data[i * 3 + 2]; rgba[i * 4 + 3] = 255
  }
  return cv.matFromImageData(new ImageData(rgba, img.width, img.height))
}

let orb: any
let bf: any

function orbFeatures(cv: any, rgba: any) {
  if (!orb) {
    orb = new cv.ORB(700, 1.2, 6, 12, 0, 2, cv.ORB_HARRIS_SCORE, 21, 20)
    bf = new cv.BFMatcher(cv.NORM_HAMMING, false)
  }
  const big = new cv.Mat()
  cv.resize(rgba, big, new cv.Size(CARD_W * 2, CARD_H * 2), 0, 0, cv.INTER_LINEAR)
  const gray = new cv.Mat()
  cv.cvtColor(big, gray, cv.COLOR_RGBA2GRAY)
  cv.equalizeHist(gray, gray)
  const kps = new cv.KeyPointVector()
  const des = new cv.Mat()
  const none = new cv.Mat()
  orb.detectAndCompute(gray, none, kps, des)
  big.delete(); gray.delete(); none.delete()
  return { kps, des }
}

function referenceFeatures(cv: any, id: string) {
  let hit = refFeatures.get(id)
  if (!hit) {
    hit = (async () => {
      let dataURL: string
      try { dataURL = await bridge.fetchImage(cardImageURL(id, 'in_1000x1000')) } catch { dataURL = await bridge.fetchImage(cardImageURL(id)) }
      const data = await imageDataFromURL(dataURL)
      const mat = cv.matFromImageData(data)
      const f = orbFeatures(cv, mat)
      mat.delete()
      return f
    })().catch(() => null)
    refFeatures.set(id, hit)
    if (refFeatures.size > 120) {
      const oldest = refFeatures.keys().next().value!
      refFeatures.get(oldest)?.then((f) => { f?.kps.delete(); f?.des.delete() })
      refFeatures.delete(oldest)
    }
  }
  return hit
}

function matchStrength(cv: any, q: { kps: any; des: any }, r: { kps: any; des: any }) {
  if (q.des.rows < 8 || r.des.rows < 8) return 0
  const matches = new cv.DMatchVectorVector()
  bf.knnMatch(q.des, r.des, matches, 2)
  const good: { q: number; t: number }[] = []
  for (let i = 0; i < matches.size(); i++) {
    const pair = matches.get(i)
    if (pair.size() === 2 && pair.get(0).distance < 0.78 * pair.get(1).distance) good.push({ q: pair.get(0).queryIdx, t: pair.get(0).trainIdx })
  }
  matches.delete()
  if (good.length < 8) return Math.floor(good.length / 2)
  const src = cv.matFromArray(good.length, 1, cv.CV_32FC2, good.flatMap((g) => { const p = q.kps.get(g.q).pt; return [p.x, p.y] }))
  const dst = cv.matFromArray(good.length, 1, cv.CV_32FC2, good.flatMap((g) => { const p = r.kps.get(g.t).pt; return [p.x, p.y] }))
  const mask = new cv.Mat()
  const h = cv.findHomography(src, dst, cv.RANSAC, 6.0, mask)
  const inliers = mask.rows ? cv.countNonZero(mask) : 0
  for (const x of [src, dst, mask, h]) x.delete()
  return inliers
}

// MARK: Matching

export type Confidence = 'high' | 'medium' | 'low' | 'alternative'

export interface CardMatch {
  card: IndexCard
  inliers: number
  hash: number
  score: number
  confidence: Confidence
}

function combine(ranked: { id: string; inliers: number; hash: number }[]) {
  if (!ranked.length) return []
  const hs = ranked.map((r) => r.hash).sort((a, b) => a - b)
  const lo = hs[0]
  const mid = hs.length % 2 ? hs[(hs.length - 1) / 2] : (hs[hs.length / 2 - 1] + hs[hs.length / 2]) / 2
  const clip = (v: number) => Math.max(0, Math.min(1, v))
  return ranked
    .map((r) => {
      const relative = ranked.length > 2 ? clip((mid - r.hash) / (mid - lo + 1)) : 0
      const absolute = clip((440 - r.hash) / 140)
      return { ...r, score: r.inliers + 35 * relative * absolute }
    })
    .sort((a, b) => b.score - a.score || a.hash - b.hash)
}

const strength = (ranked: { score: number }[]) => (ranked.length ? ranked[0].score - 0.6 * (ranked[1]?.score ?? 0) : -1)

export interface IdentifyOptions {
  language?: 'EN' | 'JP'
  shortlist?: number
  onProgress?: (text: string) => void
}

/** Identifies one card from candidate views of it (straightened, cropped, whole picture). */
export async function identifyViews(views: RGBImage[], options: IdentifyOptions = {}): Promise<CardMatch[]> {
  await cardIndex.load()
  if (cardIndex.state !== 'ready') throw new Error(cardIndex.message || 'The card index isn’t ready.')
  const cv = await loadCV()
  const filter = options.language
    ? (i: number) => (cardIndex.cards.get(String(cardIndex.ids[i]))?.jp ?? false) === (options.language === 'JP')
    : undefined
  let best: ReturnType<typeof combine> = []
  let bestView = 0
  for (let v = 0; v < views.length; v++) {
    const view = views[v]
    const short = cardIndex.shortlist([fingerprint(view), fingerprint(rotate180(view))], options.shortlist ?? 12, filter)
    options.onProgress?.(`Checking ${short.length} look-alike cards…`)
    const qMat = rgbToMat(cv, view)
    const q = orbFeatures(cv, qMat)
    const rot = new cv.Mat()
    cv.rotate(qMat, rot, cv.ROTATE_180)
    const qr = orbFeatures(cv, rot)
    qMat.delete(); rot.delete()
    const refs = await Promise.all(short.map((c) => referenceFeatures(cv, c.id)))
    const ranked = short.map((c, i) => {
      const ref = refs[i]
      return { id: c.id, hash: c.hash, inliers: ref ? Math.max(matchStrength(cv, q, ref), matchStrength(cv, qr, ref)) : 0 }
    })
    for (const f of [q, qr]) { f.kps.delete(); f.des.delete() }
    const combined = combine(ranked)
    if (combined.length && (!best.length || strength(combined) > strength(best))) { best = combined; bestView = v }
    if (best.length && best[0].inliers >= 120 && strength(best) >= 80) break
  }
  void bestView
  const lead = strength(best)
  return best.slice(0, 8).flatMap((r, i) => {
    const card = cardIndex.cards.get(r.id)
    if (!card) return []
    const confidence: Confidence = i > 0 ? 'alternative' : r.score >= 45 && lead >= 30 ? 'high' : r.score >= 25 && lead >= 10 ? 'medium' : 'low'
    return [{ card, inliers: r.inliers, hash: r.hash, score: r.score, confidence }]
  })
}

export interface PhotoCard {
  corners?: Quad
  view: RGBImage
  matches: CardMatch[]
  back: boolean
}

function inside(quad: Quad, p: Point) {
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = quad[i]
    const b = quad[(i + 1) % 4]
    const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    if (cross === 0) continue
    if (!sign) sign = Math.sign(cross)
    else if (Math.sign(cross) !== sign) return false
  }
  return true
}

const centre = (q: Quad): Point => [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4]

/** Groups outlines that belong to the same card (a card's art window sits inside the card) and drops
 *  outlines that surround several cards (the mat or table edge). */
export function groupOutlines(found: FoundCard[]): Quad[][] {
  const quads = found.map((f) => f.corners)
  const keep = quads.filter((q) => {
    const within = quads.filter((o) => o !== q && inside(q, centre(o)))
    const separate = within.filter((a) => !within.some((b) => b !== a && (inside(b, centre(a)) || inside(a, centre(b)))))
    return separate.length < 2
  })
  keep.sort((a, b) => polyArea(b) - polyArea(a))
  const groups: Quad[][] = []
  for (const q of keep) {
    const home = groups.find((g) => inside(g[0], centre(q)))
    if (home) home.push(q)
    else groups.push([q])
  }
  // Reading order: rows top to bottom, left to right within a row.
  const tall = groups.length ? groups.reduce((sum, g) => sum + dist(g[0][0], g[0][3]), 0) / groups.length : 1
  return groups.sort((a, b) => {
    const [ax, ay] = centre(a[0])
    const [bx, by] = centre(b[0])
    return Math.abs(ay - by) > tall * 0.5 ? ay - by : ax - bx
  })
}

/** Finds and identifies every card in a photo or scan (up to maxCards). */
export async function identifyPhoto(image: ImageData, options: IdentifyOptions & { maxCards?: number } = {}): Promise<PhotoCard[]> {
  const found = await findCards(image, Math.max(4, (options.maxCards ?? 6) * 2))
  const outlines = groupOutlines(found).slice(0, options.maxCards ?? 6)
  const groups: { corners?: Quad; views: RGBImage[] }[] = []
  for (const quads of outlines) {
    const views: RGBImage[] = []
    for (const q of quads) views.push(await warpCard(image, q))
    groups.push({ corners: quads[0], views })
  }
  // One card (or none found): the whole picture as it is is also worth a try (a scan or a tight crop).
  if (groups.length <= 1) {
    const whole = await plainView(image)
    if (groups.length) groups[0].views.push(whole)
    else groups.push({ views: [whole] })
  }
  const out: PhotoCard[] = []
  for (const group of groups) {
    const view = group.views[0]
    if (isCardBack(view)) { out.push({ corners: group.corners, view, matches: [], back: true }); continue }
    const matches = await identifyViews(group.views, options)
    out.push({ corners: group.corners, view, matches, back: false })
  }
  return out
}

export function rgbToDataURL(img: RGBImage, quality = 0.88): string {
  const canvas = document.createElement('canvas')
  canvas.width = img.width
  canvas.height = img.height
  const g = canvas.getContext('2d')!
  const data = g.createImageData(img.width, img.height)
  for (let i = 0; i < img.width * img.height; i++) {
    data.data[i * 4] = img.data[i * 3]; data.data[i * 4 + 1] = img.data[i * 3 + 1]; data.data[i * 4 + 2] = img.data[i * 3 + 2]; data.data[i * 4 + 3] = 255
  }
  g.putImageData(data, 0, 0)
  return canvas.toDataURL('image/jpeg', quality)
}

export async function imageDataFromSource(source: string): Promise<ImageData> {
  return imageDataFromURL(source)
}

/** Scan crop: the card plus an even border of the scanner's backing, never reshaped (cardvision.crop_with_border). */
export function cropWithBorder(image: ImageData, corners: Quad | undefined, borderPx: number): ImageData {
  if (!corners) return image
  const xs = corners.map((p) => p[0])
  const ys = corners.map((p) => p[1])
  const x0 = Math.floor(Math.min(...xs)) - borderPx
  const y0 = Math.floor(Math.min(...ys)) - borderPx
  const x1 = Math.ceil(Math.max(...xs)) + borderPx
  const y1 = Math.ceil(Math.max(...ys)) + borderPx
  const W = image.width
  const H = image.height
  const m = Math.max(2, Math.floor(Math.min(W, H) / 100))
  const ring: number[][] = [[], [], []]
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (y >= m && y < H - m && x >= m && x < W - m) { x = W - m - 1; continue }
    const i = (y * W + x) * 4
    for (let c = 0; c < 3; c++) ring[c].push(image.data[i + c])
  }
  const bg = ring.map((r) => { r.sort((a, b) => a - b); return r[Math.floor(r.length / 2)] ?? 255 })
  const out = new ImageData(x1 - x0, y1 - y0)
  for (let y = 0; y < out.height; y++) for (let x = 0; x < out.width; x++) {
    const sx = x + x0
    const sy = y + y0
    const o = (y * out.width + x) * 4
    if (sx >= 0 && sx < W && sy >= 0 && sy < H) {
      const i = (sy * W + sx) * 4
      out.data[o] = image.data[i]; out.data[o + 1] = image.data[i + 1]; out.data[o + 2] = image.data[i + 2]
    } else { out.data[o] = bg[0]; out.data[o + 1] = bg[1]; out.data[o + 2] = bg[2] }
    out.data[o + 3] = 255
  }
  return out
}

export function imageDataToJPEG(image: ImageData, quality = 0.92): string {
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  canvas.getContext('2d')!.putImageData(image, 0, 0)
  return canvas.toDataURL('image/jpeg', quality)
}

/** On a scan the size of a card is known (63 × 88 mm). When the outline found is clearly smaller, it is an inner
 *  frame (the blue panel on a back, a border inside the front) because the card's own edge didn't show against
 *  the scanner lid. Grow it about its centre to a full card. Bigger outlines (sleeves, toploaders) are left alone. */
export function fitToCardSize(quad: Quad, pxPerMm: number): Quad {
  const W = 63 * pxPerMm
  const H = 88 * pxPerMm
  const [a, b, c, d] = quad
  const w = (Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - d[0], c[1] - d[1])) / 2
  const h = (Math.hypot(d[0] - a[0], d[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1])) / 2
  if (!w || !h || (w >= W * 0.94 && h >= H * 0.94)) return quad
  const cx = (a[0] + b[0] + c[0] + d[0]) / 4
  const cy = (a[1] + b[1] + c[1] + d[1]) / 4
  // The card's own directions: along the top/bottom edges, and down the sides.
  let ux = (b[0] - a[0] + c[0] - d[0]) / 2, uy = (b[1] - a[1] + c[1] - d[1]) / 2
  const ul = Math.hypot(ux, uy); ux /= ul; uy /= ul
  const vx = -uy, vy = ux
  const nw = Math.max(w, W) / 2, nh = Math.max(h, H) / 2
  const p = (s: number, t: number): [number, number] => [cx + ux * s * nw + vx * t * nh, cy + uy * s * nw + vy * t * nh]
  return [p(-1, -1), p(1, -1), p(1, 1), p(-1, 1)]
}
